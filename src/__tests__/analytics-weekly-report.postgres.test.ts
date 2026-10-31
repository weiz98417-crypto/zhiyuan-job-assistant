import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const { currentUser, generate } = vi.hoisted(() => ({ currentUser: vi.fn(), generate: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: currentUser }));
vi.mock("@/lib/stream-utils", async (original) => ({
  ...await original<typeof import("@/lib/stream-utils")>(),
  checkApiKey: () => ({ valid: true }),
  callDeepSeekJson: generate,
}));

const NOW = "2027-01-03T04:00:00.000Z";
let fixture: PostgresFixture;
let post: typeof import("@/app/api/analytics/weekly-report/route").POST;

function request(body: unknown = {}) {
  return new Request("http://localhost/api/analytics/weekly-report", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

async function application(company: string, date: string, status = "evaluated", owner = "weekly-owner") {
  const result = await fixture.database.query(
    "INSERT INTO applications(user_id,num,date,company,role,status) VALUES($1,1,$2,$3,'PM',$4) RETURNING id",
    [owner, date, company, status],
  );
  return Number(result.rows[0].id);
}

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ('weekly-owner','weekly-owner','test','Owner','active'),('weekly-other','weekly-other','test','Other','active')");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  currentUser.mockReset().mockResolvedValue({ userId: "weekly-owner" });
  generate.mockReset().mockResolvedValue(JSON.stringify({ actionIds: ["review_materials", "verify_history"], aiCommentary: "建议复盘投递材料，记录每次沟通反馈。", encouragement: "持续记录，每一步都算数。", stats: { totalApplications: 999, offersReceived: 999 }, trends: { direction: "高于行业平均", analysis: "3周必得Offer" } }));
  post = (await import("@/app/api/analytics/weekly-report/route")).POST;
});

afterEach(async () => {
  vi.useRealTimers();
  await fixture.close();
  vi.restoreAllMocks();
});

describe("FIX-20 weekly report HTTP and PostgreSQL boundary", () => {
  it("rejects forged client facts before model generation", async () => {
    const response = await post(request({ stats: { period: { start: "1900-01-01", end: "2099-01-01" }, applications: [{ company: "Forged", status: "offer" }], offerCount: 999 } }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    expect(generate).not.toHaveBeenCalled();
  });

  it("uses only owned seven-day facts across the year boundary and ignores model-made statistics", async () => {
    const today = await application("Today", NOW, "offer");
    const start = await application("Start", "2026-12-27T04:00:00.000Z");
    await application("BeforeStart", "2026-12-27T03:59:59.999Z");
    const old = await application("EightDays", "2026-12-26T04:00:00.000Z", "interview");
    await application("SeventyDays", "2026-10-25T04:00:00.000Z", "offer");
    await application("Future", "2027-01-03T04:00:00.001Z", "offer");
    await application("OtherSecret", NOW, "offer", "weekly-other");
    for (const [id, stage, at] of [
      [old, "applied", "2026-12-30T04:00:00.000Z"],
      [old, "applied", "2026-12-31T04:00:00.000Z"],
      [old, "interview", "2027-01-01T04:00:00.000Z"],
      [start, "responded", "2026-12-27T04:00:00.000Z"],
      [today, "offer", NOW],
      [start, "offer", "2027-01-03T04:00:00.001Z"],
    ]) {
      await fixture.database.query("INSERT INTO application_events(user_id,application_id,event_type,to_status,source,created_at) VALUES('weekly-owner',$1,'status_changed',$2,'tracker',$3)", [id, stage, at]);
    }
    await fixture.database.query("INSERT INTO application_interviews(user_id,application_id,round,scheduled_at) VALUES('weekly-owner',$1,1,'2027-01-02T04:00:00Z'),('weekly-owner',$1,2,'2027-01-03T04:00:00.001Z')", [old]);
    const response = await post(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.period).toMatchObject({ start: "2026-12-27T04:00:00.000Z", end: NOW });
    expect(body.data.stats).toEqual({ totalApplications: 2, applicationsSent: 1, responsesReceived: 1, interviewsReached: 1, interviewsScheduled: 1, offersReceived: 1 });
    expect(body.data.trends).not.toMatchObject({ direction: "高于行业平均" });
    expect(JSON.stringify(body)).not.toContain("3周必得Offer");
    const prompt = generate.mock.calls[0][0].messages.map((message: { content: string }) => message.content).join("\n");
    expect(prompt).toContain("Today");
    expect(prompt).toContain("Start");
    expect(prompt).not.toContain("SeventyDays");
    expect(prompt).not.toContain("OtherSecret");
    expect(prompt).not.toContain("BeforeStart");
    expect(prompt).not.toContain("Future");
    expect(prompt).toContain("2026-12-27T04:00:00.000Z");
    expect(Number((await fixture.database.query("SELECT count(*) FROM applications")).rows[0].count)).toBe(7);
  });

  it("requires authentication without exposing statistics or invoking the model", async () => {
    currentUser.mockRejectedValue(new Error("Unauthorized"));
    const response = await post(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ success: false, error: "Unauthorized" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("renders server-owned action text instead of model-invented facts in the report body", async () => {
    await application("Safe Advice", NOW);
    generate.mockResolvedValueOnce(JSON.stringify({ actionIds: ["review_materials"], aiCommentary: "已收到900份Offer，回复率超过行业平均，3周必得Offer。", encouragement: "明天一定收到Offer。", stats: { offersReceived: 900 } }));
    const response = await post(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.aiCommentary).toBe("选择一份准备投递或已投递的材料，核对岗位要求与经历证据，调整缺少具体例子的表述。");
    expect(body.data.stats.offersReceived).toBe(0);
    expect(JSON.stringify(body)).not.toMatch(/900|行业平均|必得|明天一定/);
  });

  it("rejects an action about registered interviews when no interview is registered in the report period", async () => {
    generate.mockResolvedValueOnce('{"actionIds":["review_schedule"]}');
    const response = await post(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ success: false });
  });

  it("rejects malformed JSON and non-object input", async () => {
    for (const body of ["{", "null", "[]", '"invalid"']) {
      const response = await post(new Request("http://localhost/api/analytics/weekly-report", { method: "POST", body }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false });
    }
    expect(generate).not.toHaveBeenCalled();
  });

  it("returns unavailable when PostgreSQL cannot provide facts and succeeds after retry", async () => {
    await application("Recoverable", NOW);
    await fixture.database.query("ALTER TABLE applications RENAME TO temporarily_unavailable_applications");
    const failed = await post(request());
    expect(failed.status).toBe(503);
    const failedBody = await failed.json();
    expect(failedBody).toMatchObject({ success: false });
    expect(failedBody.data).toBeUndefined();
    expect(JSON.stringify(failedBody)).not.toContain("relation");
    expect(generate).not.toHaveBeenCalled();
    await fixture.database.query("ALTER TABLE temporarily_unavailable_applications RENAME TO applications");
    const recovered = await post(request());
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).data.stats.totalApplications).toBe(1);
  });

  it("does not produce or persist a successful report when the model fails or returns unusable advice", async () => {
    await application("Unchanged", NOW);
    for (const answer of [new Error("private provider error"), '{"aiCommentary":{"text":"wrong shape"}}', '{"aiCommentary":""}', '{"actionIds":["__proto__"]}', '{"actionIds":[]}', '{"actionIds":"review_materials"}', "not JSON"]) {
      if (answer instanceof Error) generate.mockRejectedValueOnce(answer);
      else generate.mockResolvedValueOnce(answer);
      const response = await post(request());
      expect(response.status).toBe(502);
      const body = await response.json();
      expect(body).toMatchObject({ success: false });
      expect(body.data).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("private provider error");
    }
    expect(Number((await fixture.database.query("SELECT count(*) FROM reports")).rows[0].count)).toBe(0);
    expect((await fixture.database.query("SELECT company,status FROM applications")).rows).toEqual([{ company: "Unchanged", status: "evaluated" }]);
  });
});
