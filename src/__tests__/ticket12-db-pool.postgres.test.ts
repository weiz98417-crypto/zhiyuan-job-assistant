import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { createPostgresPool, withPoolClient } from "@/lib/postgres";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";

let fixture: PostgresFixture;
let pool: Pool;
const userId = "ticket12-" + randomUUID();

beforeAll(async () => {
  fixture = await createPostgresFixture();
  vi.stubEnv("POSTGRES_STATEMENT_TIMEOUT_MS", "300");
  vi.stubEnv("POSTGRES_QUERY_TIMEOUT_MS", "5000");
  pool = createPostgresPool({ max: 1 });
  await fixture.database.query(
    "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','TICKET12','active')",
    [userId]);
  await fixture.database.query(
    "INSERT INTO agent_runs(id,user_id,task_type) VALUES('run-t12',$1,'general_chat')", [userId]);
}, 40_000);

afterAll(async () => {
  await pool?.end();
  await fixture?.close();
  vi.unstubAllEnvs();
});

describe("ticket 12 Q2: pool-level timeouts and slow-operation logging", () => {
  it("aborts a runaway query with the configured statement_timeout", async () => {
    const startedAt = Date.now();
    await expect(pool.query("SELECT pg_sleep(2)")).rejects.toMatchObject({ code: "57014" });
    expect(Date.now() - startedAt).toBeLessThan(2_500);
  });

  it("logs slow operations with the elapsed time", async () => {
    vi.stubEnv("POSTGRES_SLOW_QUERY_MS", "10");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await withPoolClient(pool, async (client) => {
      await client.query("SELECT pg_sleep(0.05)");
      return null;
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[postgres] slow operation withPoolClient"));
    warn.mockRestore();
  });
});

describe("ticket 12 Q3: PostgreSQL event summaries", () => {
  it("extracts requestId/completionId/evaluationAttempt/textHash without payloads", async () => {
    await fixture.database.query(`
      INSERT INTO agent_run_events (run_id, user_id, sequence, event_type, payload_json) VALUES
      ('run-t12', $1, 1, 'run.ui_event', '{"completionId":"c-1","event":{"type":"text","content":"正文"}}'),
      ('run-t12', $1, 2, 'run.input_accepted', '{"requestId":"r-1","inputId":"i-1"}'),
      ('run-t12', $1, 3, 'run.contract_evaluated', '{"completionId":"c-1","evaluationAttempt":"attempt-1"}')
    `, [userId]);
    const store = new PostgresAgentRunStore();
    const summaries = await store.listEventSummaries({ userId }, "run-t12", 0);
    expect(summaries).toHaveLength(3);
    expect(summaries[0]).toMatchObject({
      type: "run.ui_event", completionId: "c-1",
      textHash: createHash("md5").update("正文").digest("hex"),
    });
    expect(summaries[1]).toMatchObject({ type: "run.input_accepted", requestId: "r-1" });
    expect(summaries[2]).toMatchObject({ type: "run.contract_evaluated", evaluationAttempt: "attempt-1" });
    expect(summaries.every((summary) => !("payload" in summary))).toBe(true);

    const filtered = await store.listEventSummaries({ userId }, "run-t12", 1, ["run.input_accepted"]);
    expect(filtered.map((summary) => summary.sequence)).toEqual([2]);
  });
});