import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const authentication = vi.hoisted(() => ({ userId: "", error: "" }));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => {
    if (authentication.error) throw new Error(authentication.error);
    return { userId: authentication.userId, username: "synthetic", role: "member" };
  },
  verifyTokenVersion: async () => undefined,
}));

let fixture: PostgresFixture;
let erasure: typeof import("@/app/api/memory/erasure/route");
let retrieval: typeof import("@/app/api/memory/retrieve/route");
let owner: string;

beforeAll(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  erasure = await import("@/app/api/memory/erasure/route");
  retrieval = await import("@/app/api/memory/retrieve/route");
});

beforeEach(async () => {
  authentication.error = "";
  owner = "fix21-retrieval-" + randomUUID();
  authentication.userId = owner;
  vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "disabled");
  vi.stubEnv("AGENT_INTERNAL_TOKEN", "fix21-synthetic-internal-token");
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'fixture','Synthetic','active')", [owner]);
  await fixture.database.query("INSERT INTO memory_partitions(user_id,partition,readable_agents,writable_agents) VALUES($1,'private',ARRAY['user','profile'],ARRAY['user','profile']),($1,'core',ARRAY['user','profile'],ARRAY['user','profile'])", [owner]);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fixture?.close();
});

async function seedFact(text: string, partition = "core", sourceType = "user_explicit_memory", userId = owner) {
  const episode = await fixture.database.query("INSERT INTO memory_episodes(user_id,source_type,source_id,content_json) VALUES($1,$2,$3,$4) RETURNING id", [userId, sourceType, randomUUID(), JSON.stringify({ text })]);
  const result = await fixture.database.query("INSERT INTO memory_facts(user_id,partition,subject,predicate,object_json,canonical_text,source_episode_id) VALUES($1,$2,'job_search',$3,'{}',$4,$5) RETURNING id", [userId, partition, randomUUID(), text, episode.rows[0].id]);
  const id = Number(result.rows[0].id);
  await fixture.database.query("INSERT INTO memory_fact_chunks(fact_id,user_id,content) VALUES($1,$2,$3)", [id, userId, text]);
  return id;
}

function request(method: string, body: unknown) {
  return new Request("http://localhost/api/memory/erasure", { method, headers: {
    "content-type": "application/json", "x-agent-internal-token": "fix21-synthetic-internal-token",
    "x-agent-id": "profile", "x-agent-task": "profile_growth",
  }, body: JSON.stringify(body) });
}

async function prepare(factId: number) {
  const response = await erasure.POST(request("POST", { targetType: "fact", targetId: factId }));
  expect(response.status).toBe(200);
  return Number((await response.json()).data.request.id);
}

describe("FIX-21 memory HTTP and independent persistence read-back", () => {
  it("preserves a cancelled erasure and its fact after repeated confirmation replays", async () => {
    const factId = await seedFact("Shanghai product roles preferred");
    const requestId = await prepare(factId);
    expect((await erasure.PATCH(request("PATCH", { requestId, action: "cancel" }))).status).toBe(200);

    const responses = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      responses.push(await erasure.PATCH(request("PATCH", { requestId, action: "confirm" })));
    }
    expect(responses.map(response => response.status)).toEqual([409, 409, 409]);
    expect((await fixture.database.query("SELECT status,confirmed_at,completed_at FROM memory_erasure_requests WHERE id=$1", [requestId])).rows).toEqual([{ status: "cancelled", confirmed_at: null, completed_at: null }]);
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1 AND user_id=$2", [factId, owner])).rows).toEqual([{ canonical_text: "Shanghai product roles preferred" }]);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_erasure_suppressions WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
  });

  it("rebuilds entity summaries from sourced active facts in their own owner and partition after erasure", async () => {
    const targetId = await seedFact("Erase this separate preference");
    const allowedId = await seedFact("Allowed core preference");
    const privateId = await seedFact("Private salary must stay private", "private");
    const suppressedId = await seedFact("Suppressed core preference");
    const sourcelessId = await seedFact("Unverified source preference", "core", " \u3000");
    const invalidId = await seedFact("Obsolete core preference");
    await fixture.database.query("UPDATE memory_facts SET invalid_at=now() WHERE id=$1", [invalidId]);
    const foreignOwner = "fix21-foreign-" + randomUUID();
    await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'fixture','Foreign','active')", [foreignOwner]);
    const foreignId = await seedFact("Foreign core preference", "core", "user_explicit_memory", foreignOwner);
    const suppression = await fixture.database.query("INSERT INTO memory_erasure_requests(user_id,target_type,target_id,target_hash,status,scope_json) VALUES($1,'fact',$2,$3,'completed',$4) RETURNING id", [owner, String(suppressedId), createHash("sha256").update("Suppressed core preference").digest("hex"), JSON.stringify({ factIds: [suppressedId], itemIds: [], episodeIds: [], sourceRefs: [], targetKey: null })]);
    await fixture.database.query("INSERT INTO memory_erasure_suppressions(user_id,target_hash,source_type,source_id,request_id) VALUES($1,$2,'','',$3)", [owner, createHash("sha256").update("Suppressed core preference").digest("hex"), suppression.rows[0].id]);
    const entity = await fixture.database.query("INSERT INTO memory_entities(user_id,partition,entity_key,summary) VALUES($1,'core','job_search','stale') RETURNING id", [owner]);
    for (const id of [targetId, allowedId, privateId, suppressedId, sourcelessId, invalidId, foreignId]) {
      await fixture.database.query("INSERT INTO memory_entity_facts(entity_id,fact_id) VALUES($1,$2)", [entity.rows[0].id, id]);
    }

    const requestId = await prepare(targetId);
    expect((await erasure.PATCH(request("PATCH", { requestId, action: "confirm" }))).status).toBe(200);
    expect((await fixture.database.query("SELECT summary FROM memory_entities WHERE id=$1", [entity.rows[0].id])).rows).toEqual([{ summary: "Allowed core preference" }]);
    expect((await fixture.database.query("SELECT id FROM memory_facts WHERE id=$1", [targetId])).rows).toEqual([]);
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [privateId])).rows).toEqual([{ canonical_text: "Private salary must stay private" }]);
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [foreignId])).rows).toEqual([{ canonical_text: "Foreign core preference" }]);
  });

  it.each([
    null, [], { query: 42 }, { query: false }, { query: "   " },
    { query: "Shanghai", task: 42 }, { query: "Shanghai", agentId: {} },
    { query: "Shanghai", sourceTypes: "profile" }, { query: "Shanghai", sourceTypes: [null] },
    { query: "Shanghai", limit: 0 }, { query: "Shanghai", limit: -1 },
    { query: "Shanghai", limit: 1.5 }, { query: "Shanghai", limit: "3" },
  ])("rejects malformed retrieval input as400 and leaves memory unchanged: %j", async body => {
    const factId = await seedFact("Shanghai preferred");
    const response = await retrieval.POST(request("POST", body));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([{ canonical_text: "Shanghai preferred" }]);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_fact_decisions WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
  });

  it("retains unknown source filters as a denied empty read and never broadens them to all sources", async () => {
    const factId = await seedFact("Shanghai preferred");
    const response = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["unrecognized"] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { facts: [], snippets: [], profile: [], warnings: ["semantic_memory_denied_by_policy"] } });
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([{ canonical_text: "Shanghai preferred" }]);
  });

  it("returns a retryable unavailable result without exposing gate reasons and preserves canonical facts", async () => {
    const factId = await seedFact("Shanghai preferred");
    await fixture.database.query("UPDATE memory_runtime_gates SET state='closed',reason='private-host-and-credential-marker' WHERE gate_name='read'");
    try {
      const response = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"] }));
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({ success: false, code: "MEMORY_RETRIEVAL_UNAVAILABLE", retryable: true });
      expect(body).not.toHaveProperty("data");
      expect(JSON.stringify(body)).not.toContain("private-host-and-credential-marker");
      expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([{ canonical_text: "Shanghai preferred" }]);
    } finally {
      await fixture.database.query("UPDATE memory_runtime_gates SET state='open',reason='' WHERE gate_name='read'");
    }
    const recovered = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"], limit: 1 }));
    expect(recovered.status).toBe(200);
    const body = await recovered.json();
    expect(body.data.facts.map((fact: { factId: number }) => fact.factId)).toEqual([factId]);
    expect(body.data.warnings).toContain("embedding:semantic_unavailable");
  });

  it.each(["Not authenticated", "Invalid or expired token", "Token has been revoked"])("classifies %s as401 without internal details", async message => {
    authentication.error = message;
    const response = await retrieval.POST(request("POST", { query: "Shanghai" }));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ success: false, error: "Unauthorized" });
  });

  it.each(["profile_blocks", "memory_fact_chunks"])("does not report zero or partial success when %s is unavailable and recovers unchanged", async table => {
    const factId = await seedFact("Shanghai preferred");
    const before = (await fixture.database.query("SELECT f.canonical_text,f.partition,e.source_type,e.source_id FROM memory_facts f JOIN memory_episodes e ON e.id=f.source_episode_id WHERE f.id=$1", [factId])).rows;
    await fixture.database.query(`ALTER TABLE ${table} RENAME TO ${table}_fix21_fault`);
    try {
      const response = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"] }));
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({ success: false, code: "MEMORY_RETRIEVAL_UNAVAILABLE", retryable: true });
      expect(body).not.toHaveProperty("data");
      expect(JSON.stringify(body)).not.toContain(table);
    } finally {
      await fixture.database.query(`ALTER TABLE ${table}_fix21_fault RENAME TO ${table}`);
    }
    const recovered = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"] }));
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).data.facts.map((fact: { factId: number }) => fact.factId)).toEqual([factId]);
    expect((await fixture.database.query("SELECT f.canonical_text,f.partition,e.source_type,e.source_id FROM memory_facts f JOIN memory_episodes e ON e.id=f.source_episode_id WHERE f.id=$1", [factId])).rows).toEqual(before);
  });

  it("keeps genuinely empty retrieval distinguishable from unavailable and never creates memory on a read", async () => {
    const response = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"] }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: { facts: [], profile: [] } });
    expect(body.data.warnings).not.toEqual(expect.arrayContaining(["facts:unavailable", "profile:unavailable"]));
    for (const table of ["memory_facts", "memory_admission_candidates", "memory_fact_decisions", "memory_episodes"]) {
      expect((await fixture.database.query(`SELECT count(*)::int AS count FROM ${table} WHERE user_id=$1`, [owner])).rows[0].count).toBe(0);
    }
  });

  it("keeps an already completed erasure idempotent and blocks retries of old unconfirmed failed requests", async () => {
    const factId = await seedFact("Completed erasure target");
    const requestId = await prepare(factId);
    const confirmed = await erasure.PATCH(request("PATCH", { requestId, action: "confirm" }));
    expect(confirmed.status).toBe(200);
    const completed = (await confirmed.json()).data;
    expect(completed.status).toBe("completed");
    const replay = await erasure.PATCH(request("PATCH", { requestId, action: "confirm" }));
    expect(replay.status).toBe(200);
    expect((await replay.json()).data).toEqual(completed);
    expect((await fixture.database.query("SELECT id FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([]);

    const retainedId = await seedFact("Historical unconfirmed target");
    const unconfirmed = await prepare(retainedId);
    await fixture.database.query("UPDATE memory_erasure_requests SET status='failed' WHERE id=$1", [unconfirmed]);
    expect((await erasure.PATCH(request("PATCH", { requestId: unconfirmed, action: "confirm" }))).status).toBe(409);
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [retainedId])).rows).toEqual([{ canonical_text: "Historical unconfirmed target" }]);
    expect((await fixture.database.query("SELECT status,confirmed_at FROM memory_erasure_requests WHERE id=$1", [unconfirmed])).rows).toEqual([{ status: "failed", confirmed_at: null }]);
  });

  it("rolls back a failed physical erase, keeps reads suppressed and resumes the confirmed request once the fault clears", async () => {
    const factId = await seedFact("Retry erasure target");
    const requestId = await prepare(factId);
    await fixture.database.query("CREATE FUNCTION fix21_block_erase() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic erase fault' USING ERRCODE='P0001'; END $$");
    await fixture.database.query(`CREATE TRIGGER fix21_block_erase BEFORE DELETE ON memory_facts FOR EACH ROW WHEN (OLD.id=${factId}) EXECUTE FUNCTION fix21_block_erase()`);
    try {
      expect((await erasure.PATCH(request("PATCH", { requestId, action: "confirm" }))).status).toBe(409);
      expect((await fixture.database.query("SELECT id FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([{ id: factId }]);
      const failed = (await fixture.database.query("SELECT status,confirmed_at FROM memory_erasure_requests WHERE id=$1", [requestId])).rows[0];
      expect(failed.status).toBe("failed");
      expect(failed.confirmed_at).not.toBeNull();
      const hidden = await retrieval.POST(request("POST", { query: "Retry", sourceTypes: ["profile_signal"] }));
      expect(hidden.status).toBe(200);
      expect((await hidden.json()).data.facts).toEqual([]);
    } finally {
      await fixture.database.query("DROP TRIGGER fix21_block_erase ON memory_facts");
      await fixture.database.query("DROP FUNCTION fix21_block_erase()");
    }
    const resumed = await erasure.PATCH(request("PATCH", { requestId, action: "confirm" }));
    expect(resumed.status).toBe(200);
    expect((await resumed.json()).data.status).toBe("completed");
    expect((await fixture.database.query("SELECT id FROM memory_facts WHERE id=$1", [factId])).rows).toEqual([]);
    expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_erasure_suppressions WHERE request_id=$1 AND lifted_at IS NULL", [requestId])).rows[0].count).toBe(1);
  });

  it("discloses actual provider429 while returning governed facts and never exposes the provider body or writes on a query", async () => {
    const factId = await seedFact("Shanghai preferred");
    vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "openai-compatible");
    vi.stubEnv("MEMORY_EMBEDDING_API_URL", "https://synthetic-provider.invalid/embeddings");
    vi.stubEnv("MEMORY_EMBEDDING_API_KEY", "synthetic-fixture-value");
    vi.stubEnv("MEMORY_EMBEDDING_MODEL", "synthetic-fixture-model");
    const provider = vi.fn(async () => new Response("private-provider-response-marker", { status: 429 }));
    vi.stubGlobal("fetch", provider);
    try {
      const response = await retrieval.POST(request("POST", { query: "Shanghai", sourceTypes: ["profile_signal"] }));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.facts.map((fact: { factId: number }) => fact.factId)).toEqual([factId]);
      expect(body.data.warnings).toEqual(expect.arrayContaining(["embedding:rate_limited", "embedding:semantic_unavailable"]));
      expect(JSON.stringify(body)).not.toContain("private-provider-response-marker");
      expect(provider).toHaveBeenCalledOnce();
      expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_facts WHERE user_id=$1", [owner])).rows[0].count).toBe(1);
      expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_fact_decisions WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
      expect((await fixture.database.query("SELECT count(*)::int AS count FROM memory_admission_candidates WHERE user_id=$1", [owner])).rows[0].count).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("applies the same summary governance when the Agent admits a new preference", async () => {
    const privateId = await seedFact("Private source must stay private", "private");
    const unverifiedId = await seedFact("Unverified source must stay excluded", "core", " \u3000");
    const entity = await fixture.database.query("INSERT INTO memory_entities(user_id,partition,entity_key,summary) VALUES($1,'core','job_search','stale') RETURNING id", [owner]);
    for (const factId of [privateId, unverifiedId]) {
      await fixture.database.query("INSERT INTO memory_entity_facts(entity_id,fact_id) VALUES($1,$2)", [entity.rows[0].id, factId]);
    }
    const { admitMemory } = await import("@/lib/memory/admission");
    const result = await admitMemory({ userId: owner, agentId: "profile", kind: "current_preference", sourceType: "user_explicit_memory", sourceId: randomUUID(),
      fact: { partition: "core", subject: "job_search", predicate: "profile_preference", object: {}, canonicalText: "我只考虑杭州岗位", confidence: 1, importance: 0.8 },
      evidence: { quote: "我只考虑杭州岗位", directCurrentIntent: true } });
    expect(result.outcome).toBe("active");
    expect((await fixture.database.query("SELECT summary FROM memory_entities WHERE id=$1", [entity.rows[0].id])).rows).toEqual([{ summary: "我只考虑杭州岗位" }]);
    expect((await fixture.database.query("SELECT canonical_text FROM memory_facts WHERE id=$1", [privateId])).rows).toEqual([{ canonical_text: "Private source must stay private" }]);
  });
});
