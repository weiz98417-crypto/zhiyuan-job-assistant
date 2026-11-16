import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn(), verifyTokenVersion: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
let fixture: PostgresFixture;

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  auth.getCurrentUser.mockReset().mockResolvedValue({ userId: "memory-w3", role: "member" });
  auth.verifyTokenVersion.mockReset().mockResolvedValue(undefined);
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('memory-w3','memory-w3','fixture','W3','active')");
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

describe("memory partition defaults", () => {
  it("confirms a sensitive candidate for a user without partition rows via the default policy", async () => {
    const candidate = (await fixture.database.query(
      `INSERT INTO memory_admission_candidates
         (user_id, kind, partition, subject, predicate, object_json, canonical_text, source_type, source_id, sensitivity, expires_at)
       VALUES ('memory-w3','remember_request','private','用户','expected_salary','{"minK":28,"maxK":35}','用户期望月薪 28-35K','user_explicit_memory','w3-source','job_sensitive',now()+interval '7 days')
       RETURNING id`,
    )).rows[0];

    const { PATCH, GET } = await import("@/app/api/memory/candidates/route");
    const response = await PATCH(new Request("http://localhost/api/memory/candidates", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: candidate.id, action: "confirm", confirmedJobUse: true }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: { candidate: { status: "confirmed" } } });
    expect(body.data.candidate.factId).toBeGreaterThan(0);

    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_partitions")).rows[0].count).toBe(0);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_facts")).rows[0].count).toBe(1);

    const facts = await GET(new Request("http://localhost/api/memory/candidates?section=facts"));
    expect(facts.status).toBe(200);
    expect((await facts.json()).data.facts).toHaveLength(1);
  });
});

describe("pending memory candidate dedupe", () => {
  it("refreshes one pending candidate per subject+predicate instead of creating duplicates", async () => {
    const { admitMemory } = await import("@/lib/memory/admission");
    const admit = (sourceId: string, canonicalText: string) => admitMemory({
      userId: "memory-w3",
      agentId: "profile",
      kind: "remember_request",
      sourceType: "user_explicit_memory",
      sourceId,
      fact: { partition: "core", subject: "用户", predicate: "expected_salary", object: { minK: 28, maxK: 35 }, canonicalText, confidence: 0.9, importance: 0.7 },
      evidence: { quote: "请记住：月薪 28-35K。" },
    });
    await admit("source-a", "用户期望月薪 28-35K");
    await admit("source-b", "期望月薪 28-35K");
    await admit("source-c", "用户期望月薪28-35K。");

    const rows = (await fixture.database.query(
      "SELECT canonical_text FROM memory_admission_candidates WHERE user_id='memory-w3' AND predicate='expected_salary' AND status='pending'",
    )).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].canonical_text).toBe("用户期望月薪28-35K。");
  });
});
