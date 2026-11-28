import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { AgentBackgroundJobService } from "@/lib/agent/runtime/agent-background-job";
import { PostgresAgentBackgroundJobStore } from "@/lib/agent/runtime/postgres-background-job-store";
import { AgentBackgroundJobWorker } from "@/lib/agent/runtime/agent-background-job-worker";

let fixture: PostgresFixture;
const userId = "ticket09-" + randomUUID();

beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query(
    "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','TICKET09','active')",
    [userId],
  );
  await fixture.database.query(
    "INSERT INTO agent_runs(id,user_id,task_type) VALUES('run-ticket09',$1,'general_chat')",
    [userId],
  );
}, 40_000);

afterAll(async () => { await fixture?.close(); });
afterEach(async () => {
  vi.useRealTimers();
  await fixture.database.query("DELETE FROM agent_background_jobs WHERE id='job-pg-clock'");
});

describe("ticket 09 Q4: persisted attempt budget on real PostgreSQL", () => {
  it("claims a newly created job when the process clock lags PostgreSQL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2020-01-01T00:00:00.000Z"));
    const jobs = new AgentBackgroundJobService(new PostgresAgentBackgroundJobStore());
    await jobs.createJob({ userId }, { id: "job-pg-clock", runId: "run-ticket09", jobType: "probe" });
    const claimed = await jobs.claimNextJob({ workerId: "ticket09-pg-clock" });
    expect(claimed).toMatchObject({ id: "job-pg-clock", status: "running", ownerId: "ticket09-pg-clock" });
  });

  it("increments attempts only on failed dispatches and survives lease takeover", async () => {
    const jobs = new AgentBackgroundJobService(new PostgresAgentBackgroundJobStore());
    await jobs.createJob({ userId }, { id: "job-pg-attempts", runId: "run-ticket09", jobType: "probe" });
    let dispatches = 0;
    const worker = new AgentBackgroundJobWorker({
      workerId: "ticket09-pg", jobs, maxAttempts: 3, retryDelayMs: 1,
      handlers: { probe: async () => { dispatches += 1; throw new Error("synthetic failure"); } },
    });

    const first = await worker.runOnce();
    expect(first).toMatchObject({ status: "waiting", attempts: 1, fencingToken: 1 });

    // Lease takeover: a new worker reclaims the waiting job; fencing bumps, budget does not.
    const takeover = await jobs.claimNextJob({ workerId: "ticket09-pg-takeover", now: new Date(Date.now() + 60_000) });
    expect(takeover).toMatchObject({ fencingToken: 2, attempts: 1 });
    await jobs.failJob({
      jobId: "job-pg-attempts", workerId: "ticket09-pg-takeover", fencingToken: takeover!.fencingToken,
      error: { message: "synthetic takeover failure" }, retryAt: new Date(Date.now() + 1),
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    const last = await worker.runOnce();
    expect(dispatches).toBe(2);
    expect(last).toMatchObject({ status: "failed", attempts: 3 });
    const row = (await fixture.database.query(
      "SELECT attempts, fencing_token, status FROM agent_background_jobs WHERE id='job-pg-attempts'",
    )).rows[0];
    expect(row).toMatchObject({ attempts: 3, status: "failed" });
    expect(Number(row.fencing_token)).toBeGreaterThanOrEqual(3);
    expect(await worker.runOnce()).toBeNull();
  });
});