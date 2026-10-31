import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import type { ParsedRejection } from "@/lib/server/rejection-parsing";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
let fixture: PostgresFixture;
let GET: typeof import("@/app/api/analytics/route").GET;
const NOTICE = { company: "Ledger Co", role: "PM", reasonLabel: "position_filled" as const, quote: "这个岗位已经完成了招聘安排", freeText: "" };

async function app(company = NOTICE.company, role = NOTICE.role, owner = "ledger-owner") {
  return Number((await fixture.database.query("INSERT INTO applications(user_id,num,company,role,date,status) VALUES($1,1,$2,$3,$4,'rejected') RETURNING id", [owner, company, role, new Date().toISOString()])).rows[0].id);
}
async function read() {
  const response = await GET(new Request("http://localhost/api/analytics?range=all"));
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
async function confirm(parse: ParsedRejection = NOTICE, owner = "ledger-owner") {
  const { confirmRejectionToLedger } = await import("@/lib/server/rejection-parsing");
  expect(await confirmRejectionToLedger(owner, parse)).toMatchObject({ ok: true });
  return (await fixture.database.query("SELECT id,source_episode_id,invalid_at FROM memory_facts WHERE user_id=$1 AND predicate='rejection_reason' AND invalid_at IS NULL ORDER BY id DESC", [owner])).rows[0];
}

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ('ledger-owner','ledger-owner','test','Owner','active'),('ledger-other','ledger-other','test','Other','active')");
  await fixture.database.query("INSERT INTO memory_partitions(user_id,partition,readable_agents,writable_agents) SELECT id,'core',ARRAY['user','general','profile'],ARRAY['general','profile'] FROM users");
  auth.getCurrentUser.mockReset().mockResolvedValue({ userId: "ledger-owner" });
  GET = (await import("@/app/api/analytics/route")).GET;
});
afterEach(async () => { await fixture.close(); vi.restoreAllMocks(); });

describe("FIX-20 confirmed rejection ledger → analytics HTTP", () => {
  it("uses the real confirmation ledger and exposes its fact provenance instead of inventing a reason", async () => {
    const applicationId = await app();
    expect((await read()).rejections).toMatchObject({ total: 1, unknown: 1, reasons: [] });
    const fact = await confirm();
    expect(fact.invalid_at).toBeNull();
    const data = await read();
    expect(data.rejections).toMatchObject({ total: 1, unknown: 0, reasons: [{ reason: "已招满", count: 1, applicationIds: [applicationId], evidence: [{ kind: "memory_fact", id: Number(fact.id), quote: NOTICE.quote, source: expect.stringContaining("application:rejection:") }] }] });
    const source = (await fixture.database.query("SELECT source_type,source_id,content_json FROM memory_episodes WHERE id=$1", [fact.source_episode_id])).rows[0];
    expect(source.source_type).toBe("application");
    expect(JSON.parse(source.content_json)).toMatchObject({ admissionReason: "verified_task_artifact", evidence: { extractionMethod: "rejection_notice_user_confirmed", quote: NOTICE.quote } });
  });

  it("counts a parsed rejection only after its real memory candidate is confirmed", async () => {
    await app();
    const { admitMemory, resolveMemoryCandidate } = await import("@/lib/memory/admission");
    const pending = await admitMemory({ userId: "ledger-owner", agentId: "general", kind: "session_observation", sourceType: "application", sourceId: "rejection_parse:fixture",
      fact: { partition: "core", subject: NOTICE.company, predicate: "rejection_reason", object: { role: NOTICE.role, reasonLabel: NOTICE.reasonLabel, pendingUserConfirmation: true }, canonicalText: "Ledger Co 的拒绝原因（待确认）：已招满", confidence: 0.6, importance: 0.65 },
      evidence: { quote: NOTICE.quote, extractionMethod: "rejection_notice_parse" } });
    expect(pending.outcome).toBe("candidate");
    expect((await read()).rejections).toMatchObject({ unknown: 1, reasons: [] });
    const resolved = await resolveMemoryCandidate("ledger-owner", pending.candidate!.id, "confirm");
    expect(resolved.candidate.status).toBe("confirmed");
    expect((await read()).rejections).toMatchObject({ unknown: 0, reasons: [{ reason: "已招满", count: 1 }] });
    const fact = (await fixture.database.query("SELECT invalid_at FROM memory_facts WHERE id=$1", [resolved.candidate.factId])).rows[0];
    expect(fact.invalid_at).toBeNull();
  });

  it("never binds another owner's or an incomplete role's rejection reason", async () => {
    await app();
    await app(NOTICE.company, NOTICE.role, "ledger-other");
    await confirm(NOTICE, "ledger-other");
    expect((await read()).rejections).toMatchObject({ unknown: 1, reasons: [] });
    await confirm({ ...NOTICE, role: "" });
    expect((await read()).rejections).toMatchObject({ unknown: 1, reasons: [] });
  });

  it("respects partition access, invalidation, missing source and the memory read gate", async () => {
    await app();
    const fact = await confirm();
    expect((await read()).rejections.unknown).toBe(0);
    await fixture.database.query("UPDATE memory_partitions SET readable_agents=ARRAY['general'] WHERE user_id='ledger-owner'");
    expect((await read()).rejections.unknown).toBe(1);
    await fixture.database.query("UPDATE memory_partitions SET readable_agents=ARRAY['user','general'] WHERE user_id='ledger-owner'");
    await fixture.database.query("UPDATE memory_facts SET invalid_at=now() WHERE id=$1", [fact.id]);
    expect((await read()).rejections.unknown).toBe(1);
    await fixture.database.query("UPDATE memory_facts SET invalid_at=NULL, source_episode_id=NULL WHERE id=$1", [fact.id]);
    expect((await read()).rejections.unknown).toBe(1);
    await fixture.database.query("UPDATE memory_facts SET source_episode_id=$2 WHERE id=$1", [fact.id, fact.source_episode_id]);
    expect((await read()).rejections.unknown).toBe(0);
    await fixture.database.query("UPDATE memory_runtime_gates SET state='closed' WHERE gate_name='read'");
    const response = await GET(new Request("http://localhost/api/analytics?range=all"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false });
  });

  it("does not resurrect a suppressed rejection fact even when its source still exists", async () => {
    await app();
    const fact = await confirm();
    const request = (await fixture.database.query("INSERT INTO memory_erasure_requests(user_id,target_type,target_id,target_hash,status,scope_json) VALUES('ledger-owner','fact',$1,'fixture-hash','confirmed',$2) RETURNING id", [String(fact.id), JSON.stringify({ factIds: [Number(fact.id)] })])).rows[0];
    await fixture.database.query("INSERT INTO memory_erasure_suppressions(user_id,target_hash,source_type,source_id,request_id) VALUES('ledger-owner','fixture-hash','application','fixture-source',$1)", [request.id]);
    expect((await read()).rejections).toMatchObject({ unknown: 1, reasons: [] });
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM memory_episodes WHERE id=$1", [fact.source_episode_id])).rows[0].n).toBe(1);
  });

  it("preserves independent confirmed reasons for two roles at the same company", async () => {
    const pm = await app();
    const engineer = await app(NOTICE.company, "Engineer");
    await confirm();
    await confirm({ ...NOTICE, role: "Engineer", reasonLabel: "resume_mismatch", quote: "这个工程岗位的技术经历暂时不匹配" });
    expect((await read()).rejections).toMatchObject({ total: 2, unknown: 0, reasons: [
      { reason: "已招满", count: 1, applicationIds: [pm] },
      { reason: "简历不匹配", count: 1, applicationIds: [engineer] },
    ] });
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM memory_facts WHERE user_id='ledger-owner' AND predicate='rejection_reason' AND invalid_at IS NULL")).rows[0].n).toBe(2);
  });

  it("normalizes two legacy pending candidates when the user confirms them without losing either role", async () => {
    await app(); await app(NOTICE.company, "Engineer");
    const { admitMemory, resolveMemoryCandidate } = await import("@/lib/memory/admission");
    const candidates = [];
    for (const role of ["PM", "Engineer"]) {
      const pending = await admitMemory({ userId: "ledger-owner", agentId: "general", kind: "session_observation", sourceType: "application", sourceId: `rejection_parse:legacy:${role}`,
        fact: { partition: "core", subject: NOTICE.company, predicate: "rejection_reason", object: { role, reasonLabel: "position_filled", pendingUserConfirmation: true }, canonicalText: `Ledger Co ${role} 的拒绝原因（待确认）：已招满`, confidence: 0.6, importance: 0.65 },
        evidence: { quote: NOTICE.quote, extractionMethod: "rejection_notice_parse" } });
      expect(pending.outcome).toBe("candidate"); candidates.push(pending.candidate!);
    }
    expect((await read()).rejections.unknown).toBe(2);
    for (const candidate of candidates) await resolveMemoryCandidate("ledger-owner", candidate.id, "confirm");
    expect((await read()).rejections).toMatchObject({ total: 2, unknown: 0, reasons: [{ reason: "已招满", count: 2 }] });
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM memory_facts WHERE user_id='ledger-owner' AND invalid_at IS NULL")).rows[0].n).toBe(2);
  });

  it.each(["legacy", "scoped"])("preserves %s erasure suppression while normalizing a pending rejection", async (identity) => {
    await app();
    const { admitMemory, resolveMemoryCandidate } = await import("@/lib/memory/admission");
    const { memoryTargetKey } = await import("@/lib/memory/erasure");
    const { rejectionFactSubject } = await import("@/lib/rejection-fact-identity");
    const sourceId = "rejection_parse:suppressed-legacy";
    const pending = await admitMemory({ userId: "ledger-owner", agentId: "general", kind: "session_observation", sourceType: "application", sourceId,
      fact: { partition: "core", subject: NOTICE.company, predicate: "rejection_reason", object: { role: NOTICE.role, reasonLabel: NOTICE.reasonLabel }, canonicalText: "Ledger Co PM 的拒绝原因：已招满", confidence: 0.6, importance: 0.65 },
      evidence: { quote: NOTICE.quote, extractionMethod: "rejection_notice_parse" } });
    expect(pending.outcome).toBe("candidate");
    const request = (await fixture.database.query("INSERT INTO memory_erasure_requests(user_id,target_type,target_id,target_hash,status,scope_json) VALUES('ledger-owner','fact','fixture','erased','confirmed','{}') RETURNING id")).rows[0];
    const subject = identity === "legacy" ? NOTICE.company : rejectionFactSubject(NOTICE.company, NOTICE.role);
    await fixture.database.query("INSERT INTO memory_erasure_suppressions(user_id,target_hash,target_key,source_type,source_id,request_id) VALUES('ledger-owner','erased',$1,'application',$2,$3)", [memoryTargetKey(subject, "rejection_reason"), sourceId, request.id]);
    await expect(resolveMemoryCandidate("ledger-owner", pending.candidate!.id, "confirm")).rejects.toThrow("memory source is suppressed");
    expect((await read()).rejections.unknown).toBe(1);
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM memory_facts")).rows[0].n).toBe(0);
  });
});
