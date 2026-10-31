import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn(), verifyTokenVersion: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
let fixture: PostgresFixture;
let GET: typeof import("@/app/api/memory/candidates/route").GET;

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  auth.getCurrentUser.mockReset().mockResolvedValue({ userId: "memory-owner", role: "member" });
  auth.verifyTokenVersion.mockReset().mockResolvedValue(undefined);
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('memory-owner','memory-owner','fixture','Owner','active'),('memory-other','memory-other','fixture','Other','active')");
  await fixture.database.query("INSERT INTO memory_partitions(user_id,partition,readable_agents,writable_agents) VALUES('memory-owner','private',ARRAY['user','profile'],ARRAY['user','profile'])");
  await fixture.database.query(`INSERT INTO memory_admission_candidates(user_id,kind,partition,subject,predicate,object_json,canonical_text,source_type,source_id,sensitivity,expires_at)
    SELECT 'memory-owner','remember_request','private','user','candidate_'||n,'{}','待确认事实'||n,'user_explicit_memory','candidate-'||n,'none',now()+interval '7 days' FROM generate_series(1,2) n`);
  await fixture.database.query(`WITH episodes AS (INSERT INTO memory_episodes(user_id,source_type,source_id,content_json)
    SELECT 'memory-owner','user_explicit_memory','fact-'||n,'{}' FROM generate_series(1,7) n RETURNING id,source_id)
    INSERT INTO memory_facts(user_id,partition,subject,predicate,object_json,canonical_text,source_episode_id)
    SELECT 'memory-owner','private','user',source_id,'{}','已确认事实'||source_id,id FROM episodes`);
  GET = (await import("@/app/api/memory/candidates/route")).GET;
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

describe("FIX21 memory HTTP availability with independent PostgreSQL recovery", () => {
  it.each(["confirm", "reject"] as const)("rejects a stale %s action at the HTTP boundary without changing the already resolved candidate", async action => {
    const storedStatus = action === "confirm" ? "rejected" : "confirmed";
    const candidate = (await fixture.database.query("UPDATE memory_admission_candidates SET status=$1,resolved_at=now() WHERE user_id='memory-owner' AND predicate='candidate_1' RETURNING id", [storedStatus])).rows[0];
    const before = (await fixture.database.query("SELECT * FROM memory_admission_candidates WHERE id=$1", [candidate.id])).rows[0];
    const { PATCH } = await import("@/app/api/memory/candidates/route");
    const response = await PATCH(new Request("http://localhost/api/memory/candidates", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: candidate.id, action }) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: "memory_candidate_action_conflict" });
    const replay = await PATCH(new Request("http://localhost/api/memory/candidates", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: candidate.id, action: action === "confirm" ? "reject" : "confirm" }) }));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ success: true, data: { candidate: { id: candidate.id, status: storedStatus } } });
    expect((await fixture.database.query("SELECT * FROM memory_admission_candidates WHERE id=$1", [candidate.id])).rows[0]).toEqual(before);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_facts")).rows[0].count).toBe(7);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_episodes")).rows[0].count).toBe(7);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_fact_decisions")).rows[0].count).toBe(0);
  });

  it("reports a closed profile read gate as unavailable and preserves the stored profile after recovery", async () => {
    const { upsertProfileBlock } = await import("@/lib/memory/fact-ledger");
    const sourceFact = (await fixture.database.query("SELECT id FROM memory_facts WHERE user_id='memory-owner' ORDER BY id LIMIT 1")).rows[0].id;
    await upsertProfileBlock({ userId: "memory-owner" }, { topic: "job_search", subTopic: "location", value: { city: "杭州" }, label: "城市偏好", source: "user_explicit_memory", agentId: "user", factIds: [sourceFact] });
    const profile = (await import("@/app/api/memory/profile/route")).GET;
    const read = () => profile(new Request("http://localhost/api/memory/profile?topic=job_search"));
    const before = (await fixture.database.query("SELECT id,topic,sub_topic,value_json,source FROM profile_blocks ORDER BY id")).rows;
    await fixture.database.query("UPDATE memory_runtime_gates SET state='closed',reason='synthetic outage' WHERE gate_name='read'");
    const failed = await read();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ success: false, code: "memory_read_unavailable" });
    await fixture.database.query("UPDATE memory_runtime_gates SET state='open' WHERE gate_name='read'");
    const recovered = await read();
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).data).toEqual([expect.objectContaining({ topic: "job_search", subTopic: "location", value: { city: "杭州" }, source: "user_explicit_memory", factIds: [sourceFact] })]);
    expect((await fixture.database.query("SELECT id,topic,sub_topic,value_json,source FROM profile_blocks ORDER BY id")).rows).toEqual(before);
  });

  it.each(["facts", "candidates"])("reports %s unavailable without losing the other section or mutating durable data", async section => {
    const snapshot = async () => (await fixture.database.query(`SELECT f.id,f.partition,f.canonical_text,e.source_type,e.source_id FROM memory_facts f JOIN memory_episodes e ON e.id=f.source_episode_id ORDER BY f.id`)).rows;
    const before = await snapshot();
    const table = section === "facts" ? "memory_facts" : "memory_admission_candidates";
    await fixture.database.query(`ALTER TABLE ${table} RENAME TO fix21_unavailable`);
    try {
      const failed = await GET(new Request(`http://localhost/api/memory/candidates?section=${section}`));
      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({ success: false, code: "memory_read_unavailable" });
      const other = section === "facts" ? "candidates" : "facts";
      const healthy = await GET(new Request(`http://localhost/api/memory/candidates?section=${other}`));
      expect(healthy.status).toBe(200);
      expect((await healthy.json()).data[other]).toHaveLength(other === "facts" ? 7 : 2);
    } finally {
      await fixture.database.query(`ALTER TABLE fix21_unavailable RENAME TO ${table}`);
    }
    const recovered = await GET(new Request("http://localhost/api/memory/candidates"));
    expect(recovered.status).toBe(200);
    const payload = await recovered.json();
    expect(payload.data.facts).toHaveLength(7);
    expect(payload.data.candidates).toHaveLength(2);
    expect(payload.data.facts).toEqual(expect.arrayContaining([expect.objectContaining({ canonicalText: "已确认事实fact-7", partition: "private", sourceType: "user_explicit_memory", sourceId: "fact-7" })]));
    expect(await snapshot()).toEqual(before);
    expect((await fixture.database.query("SELECT status FROM memory_admission_candidates ORDER BY id")).rows).toEqual([{ status: "pending" }, { status: "pending" }]);
  });
});
