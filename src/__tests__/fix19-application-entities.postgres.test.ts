import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: auth.getCurrentUser }));
let fixture: PostgresFixture;
const owner = "fix19-" + randomUUID();
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX19','active')", [owner]);
  auth.getCurrentUser.mockResolvedValue({ userId: owner });
}, 40_000);
afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await fixture?.close(); });
async function call(method: "GET" | "POST" | "PATCH", body?: Record<string, unknown>, query = "") {
  const route = await import("@/app/api/data/applications/route");
  const response = await route[method](new Request("http://localhost/api/data/applications" + query, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) }));
  return { status: response.status, ...await response.json() };
}
describe("FIX-19 application entities", () => {
  it("fixes the application ownership of a previously unbound Offer when joining comparison", async () => {
    const a = await call("POST", { company: "Unbound comparison A", role: "PM", status: "offer" });
    const b = await call("POST", { company: "Unbound comparison B", role: "PM", status: "offer" });
    const offer = (await fixture.database.query("INSERT INTO offers(user_id,company,role,monthly_salary) VALUES($1,'Unbound comparison A','PM',30) RETURNING id", [owner])).rows[0];
    const joined = await call("PATCH", { action: "add_comparison", id: a.data.id });
    expect(joined.entity.offer_id).toBe(offer.id);
    const bound = (await fixture.database.query("SELECT * FROM offers WHERE id=$1", [offer.id])).rows[0];
    const member = (await fixture.database.query("SELECT * FROM offer_comparison_members WHERE application_id=$1 AND user_id=$2", [a.data.id, owner])).rows[0];
    const editRoute = await import("@/app/api/offers/[id]/route");
    for (const body of [{ company: "Unbound comparison B", role: "PM", application_id: b.data.id, monthly_salary: 5 }, { company: "Renamed comparison target", role: "PM" }]) {
      const response = await editRoute.PUT(new Request("http://localhost/api/offers/" + offer.id, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(offer.id) }) });
      expect(response.status).toBe(409);
      expect((await fixture.database.query("SELECT * FROM offers WHERE id=$1", [offer.id])).rows[0]).toEqual(bound);
      expect((await fixture.database.query("SELECT * FROM offer_comparison_members WHERE id=$1", [member.id])).rows[0]).toEqual(member);
    }
    expect(bound.application_id).toBe(a.data.id);
    expect((await call("GET", undefined, `?id=${b.data.id}`)).data[0]).toMatchObject({ status: "offer" });
  });
  it("executes an approved application write with a single PostgreSQL connection and replays without duplicate writes", async () => {
    const postgres = await import("@/lib/postgres");
    const previousMax = process.env.POSTGRES_MAX_CONNECTIONS;
    await postgres.closePostgresPool();
    process.env.POSTGRES_MAX_CONNECTIONS = "1";
    try {
      const { getDataRepositories } = await import("@/lib/data-repositories");
      const { createAgentTaskContract } = await import("@/lib/agent/task-contract");
      const { DurableAgentRunService } = await import("@/lib/agent/runtime/durable-agent-run");
      const { PostgresAgentRunStore } = await import("@/lib/agent/runtime/postgres-agent-run-store");
      const { PostgresToolAttemptStore } = await import("@/lib/agent/runtime/postgres-tool-attempt-store");
      const { GovernedToolAttemptExecutor } = await import("@/lib/agent/runtime/governed-tool-attempt");
      const { ToolRegistry } = await import("@/lib/agent/tools/registry");
      const { trackApplicationTool } = await import("@/lib/agent/tools/action/track-application");
      const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
      const principal = { userId: owner };
      const conversationId = await getDataRepositories().sessions.create({ title: "FIX19 single connection approval", messages: [] }, owner);
      const contract = createAgentTaskContract({ taskType: "general_chat", target: "加入追踪前先审批", operationPlan: { operation: "execute", phase: "execute", writeScope: ["application"] }, routing: { intentConstraints: { writePolicy: "allowed", noProfileWrite: false, noResumeWrite: false, noReferenceResumeWrite: false, approvalWriteDomains: ["application"] } } });
      const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId, input: { content: contract.target }, taskType: "general_chat", agentId: "general", contract });
      const workerId = "fix19-single-pool";
      const claim = async () => {
        for (let retry = 0; retry < 30; retry += 1) {
          const claimed = await runtime.claimNextRun({ workerId });
          if (claimed) { expect(claimed.id).toBe(run.id); return claimed; }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("Expected exact FIX19 run to become claimable");
      };
      const registry = new ToolRegistry(undefined, runtime);
      registry.register(trackApplicationTool);
      const executor = new GovernedToolAttemptExecutor(registry, new PostgresToolAttemptStore(), undefined, runtime);
      const input = { principal, runId: run.id, conversationId, workerId, fencingToken: (await claim()).fencingToken, toolName: "track_application", args: { company: "Approved single pool", role: "PM" }, allowlist: ["track_application"], taskContract: contract, idempotencyKey: randomUUID() };
      const pending = await executor.execute(input);
      expect(pending.runDirective).toBe("wait_user");
      expect((await fixture.database.query("SELECT id FROM applications WHERE user_id=$1 AND company='Approved single pool'", [owner])).rows).toEqual([]);
      await runtime.respondGate(principal, String(pending.attempt.result?.uiPayload?.gateId), randomUUID(), "approved");
      input.fencingToken = (await claim()).fencingToken;
      const completed = await executor.execute(input);
      expect(completed.attempt.result?.success, JSON.stringify(completed.attempt.result)).toBe(true);
      expect((await executor.execute(input)).attempt.result?.success).toBe(true);
      const applications = (await fixture.database.query("SELECT id,num,status FROM applications WHERE user_id=$1 AND company='Approved single pool'", [owner])).rows;
      expect(applications).toHaveLength(1);
      expect(applications[0]).toMatchObject({ status: "evaluated" });
      expect((await fixture.database.query("SELECT event_type FROM application_events WHERE application_id=$1 AND user_id=$2", [applications[0].id, owner])).rows).toEqual([{ event_type: "tracked" }]);
    } finally {
      await postgres.closePostgresPool();
      if (previousMax === undefined) delete process.env.POSTGRES_MAX_CONNECTIONS;
      else process.env.POSTGRES_MAX_CONNECTIONS = previousMax;
    }
  }, 30_000);
  it("retains the existing application binding when updating Offer terms without an application id", async () => {
    const app = await call("POST", { company: "Preserved binding", role: "PM", status: "offer" });
    const other = (await fixture.database.query("INSERT INTO offers(user_id,company,role,monthly_salary) VALUES($1,'Untouched Offer','Engineer',40) RETURNING *", [owner])).rows[0];
    const route = await import("@/app/api/offers/route");
    const save = (body: Record<string, unknown>) => route.POST(new Request("http://localhost/api/offers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    const first = await save({ company: "Preserved binding", role: "PM", application_id: app.data.id, monthly_salary: 25, months_per_year: 13 });
    expect(first.status).toBe(201);
    const id = (await first.json()).data.id;
    const updated = await save({ company: "Preserved binding", role: "PM", monthly_salary: 28, months_per_year: 13 });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ success: true, data: { id, readBackVerified: true } });
    expect((await fixture.database.query("SELECT application_id,monthly_salary,months_per_year,has_social_insurance,housing_fund_rate,annual_bonus FROM offers WHERE id=$1", [id])).rows[0]).toEqual({ application_id: app.data.id, monthly_salary: 28, months_per_year: 13, has_social_insurance: null, housing_fund_rate: null, annual_bonus: null });
    expect((await fixture.database.query("SELECT * FROM offers WHERE id=$1", [other.id])).rows[0]).toEqual(other);
  });
  it("rejects attempts to overwrite another application's Offer with 409 and no changed terms or bindings", async () => {
    const a = await call("POST",{company:"Offer binding A",role:"PM",status:"offer"});
    const b = await call("POST",{company:"Offer binding B",role:"PM",status:"offer"});
    const row = (await fixture.database.query("INSERT INTO offers(user_id,company,role,application_id,monthly_salary) VALUES($1,'Offer binding B','PM',$2,35) RETURNING *",[owner,b.data.id])).rows[0];
    const route = await import("@/app/api/offers/route");
    const response = await route.POST(new Request("http://localhost/api/offers",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({company:"Offer binding B",role:"PM",application_id:a.data.id,monthly_salary:10})}));
    expect(response.status).toBe(409);
    const after = (await fixture.database.query("SELECT * FROM offers WHERE id=$1",[row.id])).rows[0];
    expect(after).toEqual(row);
    const editRoute = await import("@/app/api/offers/[id]/route");
    const edited = await editRoute.PUT(new Request("http://localhost/api/offers/"+row.id,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({company:"Offer binding A",role:"PM",application_id:a.data.id,monthly_salary:10})}),{params:Promise.resolve({id:String(row.id)})});
    expect(edited.status).toBe(409);
    expect((await fixture.database.query("SELECT * FROM offers WHERE id=$1",[row.id])).rows[0]).toEqual(row);
  });
  it("normalizes legacy stages on entity mutations without guessing interview data from notes", async () => {
    for (const status of ["Evaluated","Applied"]) {
      const app = await call("POST",{company:"Legacy "+status,role:"PM",notes:"Legacy unparsed notes"});
      await fixture.database.query("UPDATE applications SET status=$1 WHERE id=$2",[status,app.data.id]);
      const saved = await call("PATCH",{action:"save_interview",id:app.data.id,round:1,scheduledAt:"2030-11-02T07:30:00Z"});
      expect(saved.data).toMatchObject({status:"interview",notes:"Legacy unparsed notes"});
      expect(saved.data.interviews).toHaveLength(1);
      const event = (await fixture.database.query("SELECT from_status,to_status FROM application_events WHERE application_id=$1 AND event_type='status_changed'",[app.data.id])).rows;
      expect(event).toEqual([{from_status:status.toLowerCase(),to_status:"interview"}]);
    }
  });
  it("serializes interview saves and explicit stage changes into an accurate event chain", async () => {
    const app = await call("POST",{company:"Concurrent stages",role:"PM"});
    const results = await Promise.all([
      call("PATCH",{id:app.data.id,status:"applied"}),
      call("PATCH",{id:app.data.id,action:"save_interview",round:1,scheduledAt:"2030-11-02T07:30:00Z"}),
    ]);
    expect(results.every((result)=>result.success)).toBe(true);
    const events = (await fixture.database.query("SELECT from_status,to_status FROM application_events WHERE user_id=$1 AND application_id=$2 AND event_type='status_changed' ORDER BY id",[owner,app.data.id])).rows;
    expect(events).toHaveLength(2);
    expect(events[0].from_status).toBe("evaluated");
    expect(events[1].from_status).toBe(events[0].to_status);
    expect((await call("GET",undefined,`?id=${app.data.id}`)).data[0].status).toBe(events[1].to_status);
  });
  it("saves all eight states, isolates child identities and leaves invalid requests without entity or event writes", async () => {
    for (const status of ["evaluated","applied","responded","interview","offer","rejected","discarded","skip"]) {
      const saved = await call("POST",{company:"Eight "+status,role:"PM",status});
      expect(saved.data.status).toBe(status);
    }
    const a = await call("POST",{company:"Isolated child A",role:"PM"});
    const b = await call("POST",{company:"Isolated child B",role:"PM"});
    const payload = {action:"save_interview",id:a.data.id,round:1,scheduledAt:"2030-11-02T07:30:00Z",contact:"Owner A"};
    const first = await call("PATCH",payload);
    expect((await call("PATCH",{...payload,id:b.data.id,interviewId:first.entity.id})).status).toBe(404);
    const snapshot = async () => (await fixture.database.query("SELECT (SELECT count(*)::int FROM application_interviews) AS interviews,(SELECT count(*)::int FROM application_reminders) AS reminders,(SELECT count(*)::int FROM application_events) AS events")).rows[0];
    const before = await snapshot();
    for (const scheduledAt of ["2030-02-30T07:30:00Z","2030-11-02T07:30:00","not-time"]) expect((await call("PATCH",{...payload,scheduledAt})).status).toBe(400);
    expect((await call("PATCH",{action:"save_interview",id:a.data.id,round:3,totalRounds:2,scheduledAt:payload.scheduledAt})).status).toBe(400);
    expect((await call("PATCH",{action:"create_reminder",id:a.data.id,requestId:randomUUID(),title:"Bad time",dueAt:"2020-01-01T00:00:00Z"})).status).toBe(400);
    expect(await snapshot()).toEqual(before);
    const read = await call("GET",undefined,`?id=${b.data.id}`);
    expect(read.data[0].interviews).toEqual([]);
    expect(read.data[0].status).toBe("evaluated");
  });
  it("preserves stage and stable number when the authenticated evaluation persistence path associates another report", async () => {
    const app = await call("POST",{company:"Evaluation association",role:"PM",status:"interview"});
    const route = await import("@/app/api/agent/persist-eval/route");
    const response = await route.POST(new Request("http://localhost/api/agent/persist-eval",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({company:"Evaluation association",role:"PM",overallScore:4,blocks:{a:{content:"EXACT_EVALUATION_SOURCE"}}})}));
    expect(response.status,await response.clone().text()).toBe(200);
    const json = await response.json();
    const read = await call("GET",undefined,`?id=${app.data.id}`);
    expect(read.data[0]).toMatchObject({num:app.data.num,status:"interview"});
    expect((await call("GET",undefined,`?context=1&id=${app.data.id}`)).data.report.report_num).toBe(json.reportNum);
  });
  it("keeps stable numbering separate from report identity and rejects prototype status keys without writes", async () => {
    for (const status of ["__proto__", "constructor", "toString"]) {
      expect((await call("POST", { company: "Prototype " + status, role: "PM", status })).status).toBe(400);
      expect((await call("GET", undefined, "?status=" + status)).status).toBe(400);
    }
    const manual = await call("POST", { company: "Number only", role: "PM" });
    await fixture.database.query("INSERT INTO reports(user_id,report_num,company,role,blocks_json) VALUES($1,$2,'Unrelated report','Engineer','{}')",[owner,manual.data.num]);
    const context = await call("GET",undefined,`?context=1&id=${manual.data.id}`);
    expect(context.data.report).toBeUndefined();
    expect((await call("GET",undefined,`?reportNum=${manual.data.num}`)).data).toHaveLength(0);
    const linked = await call("POST", { company: "Unrelated report", role: "Engineer", reportNum: manual.data.num });
    expect(linked.success,linked.error).toBe(true);
    expect(linked.data.num).not.toBe(manual.data.num);
    expect(linked.data.report_path).toBe(`/evaluate/reports?report=${manual.data.num}`);
    expect((await call("GET",undefined,`?reportNum=${manual.data.num}`)).data.map((app:{id:number})=>app.id)).toEqual([linked.data.id]);
  });
  it("commits one tracked event under concurrent replay and rolls back a failed event write", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => call("POST", { company: "Concurrent identity", role: "PM" })));
    expect(results.every((result) => result.success)).toBe(true);
    expect(new Set(results.map((result) => result.data.id)).size).toBe(1);
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM application_events WHERE user_id=$1 AND application_id=$2 AND event_type='tracked'", [owner, results[0].data.id])).rows[0].n).toBe(1);
    await fixture.database.query("CREATE FUNCTION reject_fix19_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.note='FAIL_EVENT_WRITE' THEN RAISE EXCEPTION 'synthetic event failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_fix19_event BEFORE INSERT ON application_events FOR EACH ROW EXECUTE FUNCTION reject_fix19_event()");
    try {
      expect((await call("POST", { company: "Must roll back", role: "PM", notes: "FAIL_EVENT_WRITE" })).status).toBe(500);
      expect((await call("GET", undefined, "?company=Must%20roll%20back")).data).toHaveLength(0);
    } finally { await fixture.database.query("DROP TRIGGER reject_fix19_event ON application_events; DROP FUNCTION reject_fix19_event()"); }
  });
  it("retains full entities through status updates and context, supports multiple rounds and idempotent reminder cancellation", async () => {
    const app = await call("POST", { company: "Full entities", role: "PM", status: "applied" });
    const first = await call("PATCH", { action: "save_interview", id: app.data.id, round: 1, scheduledAt: "2030-11-02T07:30:00Z", contact: "First", location: "Room 1" });
    const reminder = await call("PATCH", { action: "create_reminder", id: app.data.id, requestId: randomUUID(), dueAt: "2030-11-03T01:00:00Z", title: "Verify next round" });
    const second = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, totalRounds: 3, scheduledAt: "2030-11-04T07:30:00Z", contact: "Second", location: "Room 2" });
    expect(second.data.reminders).toHaveLength(1);
    const updated = await call("PATCH", { id: app.data.id, status: "offer" });
    expect(updated.data.interviews).toHaveLength(2);
    expect(updated.data.reminders).toHaveLength(1);
    const context = await call("GET", undefined, `?context=1&id=${app.data.id}`);
    expect(context.data.application.interviews.map((r: { id: number }) => r.id)).toEqual([first.entity.id, second.entity.id]);
    for (let n = 0; n < 2; n++) expect((await call("PATCH", { action: "cancel_reminder", id: app.data.id, reminderId: reminder.entity.id })).success).toBe(true);
    const read = await call("GET", undefined, `?id=${app.data.id}`);
    expect(read.data[0].reminders[0].status).toBe("cancelled");
    expect(read.data[0].status).toBe("offer");
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM application_events WHERE user_id=$1 AND application_id=$2 AND event_type='reminder_cancelled'", [owner, app.data.id])).rows[0].n).toBe(1);
  });
  it("appends feedback when the same interview round is saved again (F2-02)", async () => {
    const app = await call("POST", { company: "Append feedback", role: "PM", status: "interview" });
    const first = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z", contact: "HR Chen", location: "Video call", notes: "第一轮反馈：口径清楚" });
    expect(first.success, first.error).toBe(true);

    // 同轮只补备注时，不能清空已有联系人/地点。
    const again = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z", notes: "补充反馈：量化不足" });
    expect(again.success, again.error).toBe(true);
    expect(again.entity.notes).toContain("第一轮反馈");
    expect(again.entity.notes).toContain("补充反馈");
    expect(again.entity.contact).toBe("HR Chen");
    expect(again.entity.location).toBe("Video call");

    // 相同反馈重复写入是幂等的，不产生重复段落。
    const duplicate = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z", notes: "补充反馈：量化不足" });
    expect((String(duplicate.entity.notes).match(/补充反馈：量化不足/g) || []).length).toBe(1);

    // 空备注不能抹掉已有反馈。
    const empty = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z" });
    expect(empty.entity.notes).toContain("第一轮反馈");
    expect(empty.entity.notes).toContain("补充反馈");

    // 显式编辑既有记录才允许覆盖。
    const edited = await call("PATCH", { action: "save_interview", id: app.data.id, interviewId: first.entity.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z", notes: "只保留这条" });
    expect(edited.entity.notes).toBe("只保留这条");
  });
  it("rejects out-of-order round times unless explicitly allowed (F2-03)", async () => {
    const app = await call("POST", { company: "Round order", role: "PM", status: "interview" });
    const first = await call("PATCH", { action: "save_interview", id: app.data.id, round: 1, scheduledAt: "2030-11-05T07:30:00Z" });
    expect(first.success, first.error).toBe(true);

    const conflict = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z" });
    expect(conflict.status).toBe(409);
    expect(conflict.error).toContain("轮次时间与已有记录冲突");
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM application_interviews WHERE user_id=$1 AND application_id=$2", [owner, app.data.id])).rows[0].n).toBe(1);

    const allowed = await call("PATCH", { action: "save_interview", id: app.data.id, round: 2, scheduledAt: "2030-11-04T07:30:00Z", allowOutOfOrder: true });
    expect(allowed.success, allowed.error).toBe(true);
    expect(allowed.data.interviews).toHaveLength(2);
  });
  it("asks before adding a new round to an offer-stage application (F2-04)", async () => {
    const app = await call("POST", { company: "Offer round", role: "PM", status: "offer" });
    const blocked = await call("PATCH", { action: "save_interview", id: app.data.id, round: 1, scheduledAt: "2030-11-05T07:30:00Z" });
    expect(blocked.status).toBe(409);
    expect(blocked.error).toContain("offer 阶段");
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM application_interviews WHERE user_id=$1 AND application_id=$2", [owner, app.data.id])).rows[0].n).toBe(0);

    const allowed = await call("PATCH", { action: "save_interview", id: app.data.id, round: 1, scheduledAt: "2030-11-05T07:30:00Z", allowAfterOffer: true });
    expect(allowed.success, allowed.error).toBe(true);
    expect(allowed.data.interviews).toHaveLength(1);
  });
  it("persists one comparison member, binds only the owned target Offer and leaves missing terms unknown", async () => {
    const offered = await call("POST", { company: "Compare ready", role: "PM", status: "offer" });
    const missing = await call("POST", { company: "Compare missing", role: "PM", status: "offer" });
    const offer = (await fixture.database.query("INSERT INTO offers(user_id,company,role,application_id,monthly_salary) VALUES($1,'Compare ready','PM',$2,30) RETURNING id", [owner, offered.data.id])).rows[0];
    for (const target of [offered, missing]) {
      const first = await call("PATCH", { action: "add_comparison", id: target.data.id });
      expect(first.success, first.error).toBe(true);
      const replay = await call("PATCH", { action: "add_comparison", id: target.data.id });
      expect(replay.entity.id).toBe(first.entity.id);
      expect(replay.data.status).toBe("offer");
    }
    const members = await call("GET", undefined, "?comparison=1");
    expect(members.data.filter((m: { applicationId: number }) => [offered.data.id, missing.data.id].includes(m.applicationId))).toHaveLength(2);
    expect(members.data.find((m: { applicationId: number }) => m.applicationId === offered.data.id).offerId).toBe(Number(offer.id));
    expect(members.data.find((m: { applicationId: number }) => m.applicationId === missing.data.id).offerId).toBeNull();
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM offers WHERE user_id=$1 AND company IN ('Compare ready','Compare missing')", [owner])).rows[0].count).toBe(1);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM offer_reports WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
    auth.getCurrentUser.mockResolvedValueOnce({ userId: "other-owner" });
    expect((await call("GET", undefined, "?comparison=1")).data).toEqual([]);
    auth.getCurrentUser.mockResolvedValueOnce({ userId: "other-owner" });
    expect((await call("PATCH", { action: "add_comparison", id: offered.data.id })).status).toBe(404);
  });
  it("creates a separate reminder once, rejects invalid dates and never changes the application stage", async () => {
    const app = await call("POST", { company: "Reminder", role: "PM", status: "applied" });
    const payload = { action: "create_reminder", id: app.data.id, requestId: randomUUID(), dueAt: "2030-11-03T01:00:00.000Z", title: "Contact HR" };
    const first = await call("PATCH", payload);
    expect(first.success, first.error).toBe(true);
    const replay = await call("PATCH", payload);
    expect(replay.entity.id).toBe(first.entity.id);
    expect((await call("PATCH", { ...payload, requestId: randomUUID(), dueAt: "2020-01-01T00:00:00Z" })).status).toBe(400);
    const read = await call("GET", undefined, `?id=${app.data.id}`);
    expect(read.data[0]).toMatchObject({ status: "applied", reminders: [{ title: "Contact HR", dueAt: "2030-11-03T01:00:00.000Z", status: "pending" }] });
    expect(read.data[0].reminders).toHaveLength(1);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM application_events WHERE user_id=$1 AND application_id=$2 AND event_type='reminder_created'", [owner, app.data.id])).rows[0].count).toBe(1);
  });
  it("persists and edits full interview entities with idempotent replay and scoped readback", async () => {
    const app = await call("POST", { company: "Rounds", role: "PM", status: "applied" });
    const payload = { action: "save_interview", id: app.data.id, round: 1, totalRounds: 3, scheduledAt: "2030-11-02T07:30:00.000Z", contact: "Alice", location: "Meeting 5", notes: "SQL discussion" };
    const saved = await call("PATCH", payload);
    expect(saved.success, saved.error).toBe(true);
    expect(saved.data).toMatchObject({ id: app.data.id, status: "interview", interviews: [{ round: 1, contact: "Alice", location: "Meeting 5", date: "2030-11-02T07:30:00.000Z" }] });
    const edited = await call("PATCH", { ...payload, interviewId: saved.entity.id, contact: "Bob" });
    expect(edited.entity.id).toBe(saved.entity.id);
    await call("PATCH", { ...payload, interviewId: saved.entity.id, contact: "Bob" });
    const read = await call("GET", undefined, `?id=${app.data.id}`);
    expect(read.data[0].interviews).toHaveLength(1);
    expect(read.data[0].interviews[0]).toMatchObject({ contact: "Bob", notes: "SQL discussion", totalRounds: 3 });
    expect((await call("PATCH", { ...payload, scheduledAt: "not a date" })).status).toBe(400);
    auth.getCurrentUser.mockResolvedValueOnce({ userId: "other-owner" });
    expect((await call("PATCH", payload)).status).toBe(404);
  });
  it("rejects invalid numbers and status, allocates distinct missing numbers and replays one identity", async () => {
    for (const num of [-1, 1.5, 2147483648, "12abc"]) {
      expect((await call("POST", { company: "Invalid " + num, role: "PM", num })).status).toBe(400);
    }
    expect((await call("POST", { company: "Bad status", role: "PM", status: "invented" })).status).toBe(400);
    const results = await Promise.all(["One", "Two", "One"].map((company) => call("POST", { company, role: "PM", status: "applied" })));
    expect(results.every((r) => r.success)).toBe(true);
    expect(results[0].data.id).toBe(results[2].data.id);
    expect(results[0].data.num).not.toBe(results[1].data.num);
    expect(Number.isInteger(results[0].data.num)).toBe(true);
    const collision = await call("POST", { company: "Collision", role: "PM", num: results[0].data.num });
    expect([400, 409]).toContain(collision.status);
    expect((await call("GET", undefined, "?company=Invalid")).data).toHaveLength(0);
    expect((await call("GET", undefined, "?status=invented")).status).toBe(400);
  });
  it("attaches a report without changing an existing application number or interview stage", async () => {
    for (const n of [41, 42]) await fixture.database.query("INSERT INTO reports(user_id,report_num,company,role,blocks_json) VALUES($1,$2,'Identity','PM','{\"a\":\"SOURCE\"}')", [owner, n]);
    const first = await call("POST", { company: "Identity", role: "PM", num: 41, status: "interview" });
    expect(first.success).toBe(true);
    for (let replay = 0; replay < 2; replay++) {
      const attached = await call("POST", { company: "Identity", role: "PM", reportNum: 42, status: "evaluated", source: "reports_page" });
      expect(attached.data).toMatchObject({ id: first.data.id, num: 41, status: "interview" });
    }
    const context = await call("GET", undefined, `?context=1&id=${first.data.id}`);
    expect(context.data.report.report_num).toBe(42);
    expect((await call("GET", undefined, `?id=${first.data.id}`)).data).toHaveLength(1);
  });

  it("F2-05 merges a duplicate application and migrates interviews, reminders and events", async () => {
    const target = await call("POST", { company: "Merge Target", role: "PM", status: "interview" });
    const source = await call("POST", { company: "Merge Source", role: "PM", status: "interview" });
    const targetId = Number(target.data.id), sourceId = Number(source.data.id);
    await call("PATCH", { action: "save_interview", id: targetId, round: 1, scheduledAt: "2030-01-01T10:00:00+08:00", notes: "target round1" });
    await call("PATCH", { action: "save_interview", id: sourceId, round: 1, scheduledAt: "2030-01-02T10:00:00+08:00", notes: "source round1" });
    await call("PATCH", { action: "save_interview", id: sourceId, round: 2, scheduledAt: "2030-01-03T10:00:00+08:00", notes: "source round2" });
    const reminderReq = "merge-reminder-" + randomUUID();
    await call("PATCH", { action: "create_reminder", id: sourceId, dueAt: "2030-01-02T09:00:00+08:00", title: "source reminder", requestId: reminderReq });

    const merged = await call("PATCH", { action: "merge_application", id: sourceId, targetId });
    expect(merged.success).toBe(true);
    expect(merged.merged).toBe(true);
    expect(merged.migrated).toMatchObject({ interviewsMoved: 1, roundsMerged: 1, reminders: 1 });
    expect(merged.target.status).toBe("interview");

    const targetInterviews = (await fixture.database.query(
      "SELECT round, notes FROM application_interviews WHERE user_id=$1 AND application_id=$2 ORDER BY round", [owner, targetId],
    )).rows;
    expect(targetInterviews.map((row) => Number(row.round))).toEqual([1, 2]);
    expect(targetInterviews[0].notes).toContain("target round1");
    expect(targetInterviews[0].notes).toContain("source round1");
    expect(targetInterviews[1].notes).toContain("source round2");
    expect((await fixture.database.query(
      "SELECT application_id, status FROM application_reminders WHERE user_id=$1 AND request_id=$2", [owner, reminderReq],
    )).rows[0]).toMatchObject({ application_id: targetId, status: "pending" });
    const sourceRow = (await fixture.database.query("SELECT status, notes FROM applications WHERE user_id=$1 AND id=$2", [owner, sourceId])).rows[0];
    expect(sourceRow.status).toBe("discarded");
    expect(sourceRow.notes).toContain(`已合并到 #${targetId}`);
    expect((await fixture.database.query(
      "SELECT count(*)::int AS n FROM application_interviews WHERE user_id=$1 AND application_id=$2", [owner, sourceId],
    )).rows[0].n).toBe(0);

    const replay = await call("PATCH", { action: "merge_application", id: sourceId, targetId });
    expect(replay.merged).toBe(false);
    expect(replay.alreadyMerged).toBe(true);
  });

  it("F2-08 confirmations are turn-bound and require an explicit user affirmation", async () => {
    const { issueWriteConfirmation, redeemWriteConfirmation, isInvalidRedeem } = await import("@/lib/server/write-confirmation-service");
    const principal = { userId: owner };
    const payload = { applicationId: 18, round: 2, scheduledAt: "2030-02-01T10:00:00+08:00" };
    const first = await issueWriteConfirmation({ principal, conversationId: 999, runId: "run-a", requestId: "req-a", toolName: "save_application_interview", kind: "interview_round_conflict", payload });
    const notConfirmed = await redeemWriteConfirmation({ principal, conversationId: 999, requestId: "req-b", latestUserInput: "先不保存，我再看看", token: first.token, toolName: "save_application_interview" });
    expect(isInvalidRedeem(notConfirmed)).toBe(true);
    const otherConversation = await redeemWriteConfirmation({ principal, conversationId: 1000, requestId: "req-b", latestUserInput: "确认，按这个保存", token: first.token, toolName: "save_application_interview" });
    expect(isInvalidRedeem(otherConversation)).toBe(true);
    const redeemed = await redeemWriteConfirmation({ principal, conversationId: 999, requestId: "req-b", latestUserInput: "确认，按这个时间保存", token: first.token, toolName: "save_application_interview" });
    expect(isInvalidRedeem(redeemed)).toBe(false);
    if (!isInvalidRedeem(redeemed)) {
      expect(redeemed.kind).toBe("interview_round_conflict");
      expect(redeemed.payload).toMatchObject(payload);
    }
    const replay = await redeemWriteConfirmation({ principal, conversationId: 999, requestId: "req-c", latestUserInput: "确认", token: first.token, toolName: "save_application_interview" });
    expect(isInvalidRedeem(replay)).toBe(true);
  });

  it("F2-08 latest pending confirmation is redeemed by a later affirmative turn without a token", async () => {
    const { issueWriteConfirmation, redeemLatestWriteConfirmation, isInvalidRedeem } = await import("@/lib/server/write-confirmation-service");
    const principal = { userId: owner };
    const issued = await issueWriteConfirmation({
      principal, conversationId: 1201, runId: "run-latest", requestId: "req-1",
      toolName: "save_application_interview", kind: "interview_after_offer",
      payload: { applicationId: 18, round: 3, scheduledAt: "2030-03-01T10:00:00+08:00" },
    });
    const refusal = await redeemLatestWriteConfirmation({ principal, conversationId: 1201, requestId: "req-2", latestUserInput: "先不写", toolName: "save_application_interview" });
    expect(isInvalidRedeem(refusal)).toBe(true);
    const confirmed = await redeemLatestWriteConfirmation({ principal, conversationId: 1201, requestId: "req-3", latestUserInput: "确认，记上", toolName: "save_application_interview" });
    expect(isInvalidRedeem(confirmed)).toBe(false);
    if (!isInvalidRedeem(confirmed)) expect(confirmed.payload).toMatchObject({ applicationId: 18, round: 3 });
    const exhausted = await redeemLatestWriteConfirmation({ principal, conversationId: 1201, requestId: "req-4", latestUserInput: "确认", toolName: "save_application_interview" });
    expect(isInvalidRedeem(exhausted)).toBe(true);
    expect(issued.kind).toBe("interview_after_offer");
  });
});
