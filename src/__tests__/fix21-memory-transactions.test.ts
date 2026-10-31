import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: "memory-owner" }), verifyTokenVersion: async () => undefined }));
let fixture: PostgresFixture;
let correction: typeof import("@/app/api/memory/correction/route").POST;
let candidates: typeof import("@/app/api/memory/candidates/route");
const OWNER = "memory-owner";

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','Memory fixture','active')", [OWNER]);
  await fixture.database.query("INSERT INTO memory_partitions(user_id,partition,readable_agents,writable_agents) SELECT $1,p,ARRAY['user','profile'],ARRAY['user','profile'] FROM unnest(ARRAY['core','private']) p", [OWNER]);
  correction = (await import("@/app/api/memory/correction/route")).POST;
  candidates = await import("@/app/api/memory/candidates/route");
});
afterEach(async () => { await fixture.close(); vi.restoreAllMocks(); });

function request(path: string, body: unknown) {
  return new Request(`http://localhost/api/memory/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
async function propose(text = "我希望建议简短", predicate = "task_style") {
  const response = await candidates.POST(request("candidates", { action: "remember", fact: { subject: "job_search", predicate, object: { value: text }, canonicalText: text }, sourceText: text }));
  expect(response.status).toBe(200);
  return (await response.json()).data.candidate;
}
async function confirm(id: number) {
  const response = await candidates.PATCH(new Request("http://localhost/api/memory/candidates", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, action: "confirm" }) }));
  return response;
}
async function snapshot() {
  return Promise.all(["memory_facts", "memory_episodes", "memory_fact_decisions", "memory_fact_chunks", "memory_admission_candidates", "memory_entities"].map(async (table) => ({ table, rows: (await fixture.database.query(`SELECT * FROM ${table} WHERE user_id=$1 ORDER BY 1`, [OWNER])).rows })));
}

describe("FIX-21 memory HTTP transactions with independent PostgreSQL read-back", () => {
  it("cannot resurrect an erased target by correcting its still-retained row", async () => {
    const pending = await propose();
    const response = await confirm(pending.id);
    expect(response.status).toBe(200);
    const target = (await response.json()).data.candidate.factId;
    const erasure = (await fixture.database.query("INSERT INTO memory_erasure_requests(user_id,target_type,target_id,target_hash,status,scope_json) VALUES($1,'fact',$2,'suppressed','completed',$3::jsonb) RETURNING id", [OWNER, String(target), JSON.stringify({ factIds: [target] })])).rows[0];
    await fixture.database.query("INSERT INTO memory_erasure_suppressions(user_id,target_hash,source_type,source_id,request_id) VALUES($1,'suppressed','user_explicit_memory','retained-source',$2)", [OWNER, erasure.id]);
    const stable = await snapshot();
    const result = await correction(request("correction", { targetFactId: target, canonicalText: "我希望建议详细", sourceText: "纠正原偏好" }));
    expect(result.status).toBe(404);
    expect(await snapshot()).toEqual(stable);
  });

  it("accepts an explicit new preference without colliding with a retained suppressed fact", async () => {
    const pending = await propose();
    const original = await confirm(pending.id);
    const target = (await original.json()).data.candidate.factId;
    const erasure = (await fixture.database.query("INSERT INTO memory_erasure_requests(user_id,target_type,target_id,target_hash,status,scope_json) VALUES($1,'fact',$2,'retained','completed',$3::jsonb) RETURNING id", [OWNER, String(target), JSON.stringify({ factIds: [target] })])).rows[0];
    await fixture.database.query("INSERT INTO memory_erasure_suppressions(user_id,target_hash,source_type,source_id,request_id) VALUES($1,'retained','user_explicit_memory','retained-source',$2)", [OWNER, erasure.id]);
    const replacement = await propose("我希望建议分成三个步骤");
    const result = await confirm(replacement.id);
    expect(result.status).toBe(200);
    const factId = (await result.json()).data.candidate.factId;
    const rows = (await fixture.database.query("SELECT id,invalid_at,superseded_by,canonical_text FROM memory_facts WHERE user_id=$1 ORDER BY id", [OWNER])).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: target, superseded_by: factId });
    expect(rows[0].invalid_at).not.toBeNull();
    expect(rows[1]).toMatchObject({ id: factId, invalid_at: null, canonical_text: "我希望建议分成三个步骤" });
  });

  it.each(["confirmation", "correction"])("rolls back every ledger projection when %s persistence fails", async operation => {
    const pending = await propose();
    const confirmed = await confirm(pending.id);
    const target = (await confirmed.json()).data.candidate.factId;
    const next = await propose("我希望建议详细");
    const stable = await snapshot();
    await fixture.database.query("CREATE FUNCTION reject_memory_chunk() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic persistence failure with private material' USING ERRCODE='P0001'; END $$");
    await fixture.database.query("CREATE TRIGGER reject_memory_chunk BEFORE INSERT ON memory_fact_chunks FOR EACH ROW EXECUTE FUNCTION reject_memory_chunk()");
    const response = operation === "confirmation" ? await confirm(next.id)
      : await correction(request("correction", { targetFactId: target, canonicalText: "我希望建议详细", sourceText: "这是我的明确修订" }));
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("private material");
    expect(await snapshot()).toEqual(stable);
  });

  it("confirms new and existing predicates, corrects with provenance and replays exactly once", async () => {
    const first = await propose();
    const original = await confirm(first.id);
    expect(original.status).toBe(200);
    const originalId = (await original.json()).data.candidate.factId;
    const next = await propose("我希望建议详细");
    expect((await confirm(next.id)).status).toBe(200);
    const target = (await fixture.database.query("SELECT id FROM memory_facts WHERE user_id=$1 AND invalid_at IS NULL", [OWNER])).rows[0].id;
    const input = { targetFactId: target, canonicalText: "我希望建议分成三个步骤", sourceText: "用户当前明确修订" };
    const corrected = await correction(request("correction", input));
    expect(corrected.status).toBe(200);
    const receipt = await corrected.json();
    const stable = await snapshot();
    const replay = await correction(request("correction", input));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(receipt);
    expect(await snapshot()).toEqual(stable);
    const active = (await fixture.database.query("SELECT f.id,f.canonical_text,e.source_type,e.content_json FROM memory_facts f JOIN memory_episodes e ON e.id=f.source_episode_id AND e.user_id=f.user_id WHERE f.user_id=$1 AND f.invalid_at IS NULL", [OWNER])).rows;
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ canonical_text: input.canonicalText, source_type: "user_correction" });
    expect(JSON.parse(active[0].content_json)).toMatchObject({ targetFactId: target, sourceText: input.sourceText });
    expect((await fixture.database.query("SELECT invalid_at FROM memory_facts WHERE id=$1", [originalId])).rows[0].invalid_at).not.toBeNull();
  });

  it("hides expired candidates on a read without mutating their retained evidence", async () => {
    const pending = await propose();
    await fixture.database.query("UPDATE memory_admission_candidates SET expires_at=now()-interval '1 day' WHERE id=$1", [pending.id]);
    const stable = await snapshot();
    const response = await candidates.GET(new Request("http://localhost/api/memory/candidates?section=candidates"));
    expect(response.status).toBe(200);
    expect((await response.json()).data.candidates).toEqual([]);
    expect(await snapshot()).toEqual(stable);
  });

  it.each(["read_gate", "read_acl", "missing_source"])("cannot correct an unavailable target through %s", async failure => {
    const pending = await propose();
    const confirmed = await confirm(pending.id);
    const target = (await confirmed.json()).data.candidate.factId;
    if (failure === "read_gate") await fixture.database.query("UPDATE memory_runtime_gates SET state='closed' WHERE gate_name='read'");
    if (failure === "read_acl") await fixture.database.query("UPDATE memory_partitions SET readable_agents=ARRAY['profile'] WHERE user_id=$1", [OWNER]);
    if (failure === "missing_source") await fixture.database.query("UPDATE memory_facts SET source_episode_id=NULL WHERE id=$1", [target]);
    const stable = await snapshot();
    const response = await correction(request("correction", { targetFactId: target, canonicalText: "我希望建议详细", sourceText: "明确纠正" }));
    expect(response.status).toBe(failure === "read_gate" ? 503 : 404);
    expect(await snapshot()).toEqual(stable);
  });

  it("replaces the precise predicate even when newer unrelated facts fill the ranking window", async () => {
    const first = await propose();
    expect((await confirm(first.id)).status).toBe(200);
    for (let index = 0; index < 11; index++) {
      const pending = await propose(`任务展示偏好${index}`, `unrelated_${index}`);
      expect((await confirm(pending.id)).status).toBe(200);
    }
    const replacement = await propose("我希望建议分成三个步骤");
    expect((await confirm(replacement.id)).status).toBe(200);
    const facts = (await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE user_id=$1 AND predicate='task_style' AND invalid_at IS NULL", [OWNER])).rows;
    expect(facts).toEqual([{ canonical_text: "我希望建议分成三个步骤" }]);
    expect(Number((await fixture.database.query("SELECT count(*) AS n FROM memory_facts WHERE user_id=$1 AND predicate LIKE 'unrelated_%' AND invalid_at IS NULL", [OWNER])).rows[0].n)).toBe(11);
  });

  it("the Worker retention entry deletes only expired pending candidates and cannot reactivate them", async () => {
    const expired = await propose("过期候选", "expired");
    const live = await propose("有效候选", "live");
    const completed = await propose("已确认候选", "completed");
    expect((await confirm(completed.id)).status).toBe(200);
    await fixture.database.query("UPDATE memory_admission_candidates SET expires_at=now()-interval '1 day' WHERE id=ANY($1::bigint[])", [[expired.id, completed.id]]);
    const { expirePendingMemoryCandidates } = await import("@/lib/memory/admission");
    expect(await expirePendingMemoryCandidates()).toBe(1);
    expect((await fixture.database.query("SELECT id,status FROM memory_admission_candidates WHERE user_id=$1 ORDER BY id", [OWNER])).rows).toEqual([{ id: live.id, status: "pending" }, { id: completed.id, status: "confirmed" }]);
    const stable = await snapshot();
    expect((await confirm(expired.id)).status).toBe(404);
    expect(await snapshot()).toEqual(stable);
  });
});
