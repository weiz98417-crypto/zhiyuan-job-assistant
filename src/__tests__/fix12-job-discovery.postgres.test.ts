import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { claimExactRun } from "./helpers/claim-exact-run";
import { readScanCriteriaSnapshot } from "../../lib/scan/criteria-snapshot.mjs";

vi.mock("child_process", () => ({ spawn: vi.fn(() => ({ unref: vi.fn() })) }));

const connectionString = process.env.FIX12_DATABASE_URL;
const databaseName = `fix12_discovery_${randomUUID().replaceAll("-", "")}`;
let admin: Pool;
let independent: Pool;
let application: typeof import("@/lib/postgres");
let runtime: import("@/lib/agent/runtime/durable-agent-run").DurableAgentRunService;
let repositories: import("@/lib/data-repositories").DataRepositories;
let backgroundWorker: import("@/lib/agent/runtime/agent-background-job-worker").AgentBackgroundJobWorker;
let created = false;

describe.skipIf(!connectionString)("FIX-12 persisted discovery confirmation", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") throw new Error("FIX-12 requires dedicated PostgreSQL on 45441");
    admin = new Pool({ connectionString: target.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    target.pathname = `/${databaseName}`;
    independent = new Pool({ connectionString: target.toString(), max: 2 });
    await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
    application = await import("@/lib/postgres");
    runtime = (await import("@/lib/agent/runtime/runtime-factory")).getDurableAgentRuntime();
    repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    const { AgentBackgroundJobWorker } = await import("@/lib/agent/runtime/agent-background-job-worker");
    const { AgentBackgroundJobService } = await import("@/lib/agent/runtime/agent-background-job");
    const { PostgresAgentBackgroundJobStore } = await import("@/lib/agent/runtime/postgres-background-job-store");
    const { PostgresToolAttemptStore } = await import("@/lib/agent/runtime/postgres-tool-attempt-store");
    const { createBackgroundToolHandlers } = await import("@/lib/agent/runtime/background-tool-handlers");
    const { default: registry } = await import("@/lib/agent/tools");
    backgroundWorker = new AgentBackgroundJobWorker({ workerId: "fix12-background",
      jobs: new AgentBackgroundJobService(new PostgresAgentBackgroundJobStore()),
      handlers: createBackgroundToolHandlers(registry, runtime, new PostgresToolAttemptStore()) });
  }, 30_000);

  afterAll(async () => {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin?.end();
    vi.unstubAllEnvs();
  });

  async function fixture() {
    const principal = { userId: `fix12-${randomUUID()}` };
    await independent.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX12','active')", [principal.userId]);
    const conversationId = await repositories.sessions.create({ title: "FIX12", messages: [] }, principal.userId);
    return { principal, conversationId };
  }

  async function turn(owner: Awaited<ReturnType<typeof fixture>>, content: string, args: Record<string, unknown> = {}) {
    const { createAgentTaskContract } = await import("@/lib/agent/task-contract");
    const contract = createAgentTaskContract({ taskType: "job_search", target: content });
    const requestId = randomUUID();
    const { run } = await runtime.createRun(owner.principal, { requestId, conversationId: owner.conversationId,
      input: { content }, taskType: "job_search", agentId: "general", contract });
    const workerId = `fix12-worker-${randomUUID()}`;
    const claimed = await claimExactRun(runtime, workerId, run.id);
    const input = { principal: owner.principal, runId: run.id, conversationId: owner.conversationId, requestId,
      workerId, fencingToken: claimed!.fencingToken, toolName: "scan_portals", allowlist: ["scan_portals"], args, taskContract: contract };
    const outcome = await execute(input);
    return { input, outcome };
  }

  async function execute(input: Parameters<typeof import("@/lib/agent/runtime/governed-tool-runtime").executeGovernedRuntimeTool>[0]) {
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const controller = new AbortController();
    let settled = false;
    const pending = executeGovernedRuntimeTool({ ...input, signal: controller.signal }).finally(() => { settled = true; });
    void pending.catch(() => {});
    try {
      for (let poll = 0; !settled && poll < 500; poll += 1) {
        await backgroundWorker.runOnce();
        if (!settled) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (!settled) controller.abort();
      return await pending;
    } finally { controller.abort(); }
  }

  async function retire(input: Awaited<ReturnType<typeof turn>>["input"]) {
    await runtime.transitionRun({ runId: input.runId, workerId: input.workerId, fencingToken: input.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: input.runId, workerId: input.workerId, fencingToken: input.fencingToken, nextStatus: "succeeded" });
  }

  async function scanCount(userId: string) {
    return Number((await independent.query("SELECT count(*) FROM scan_queue WHERE user_id=$1", [userId])).rows[0].count);
  }

  it("recovers all original conditions despite model omissions, persists the same snapshot through approval and Worker read-back", async () => {
    const owner = await fixture();
    const first = await turn(owner, "只看腾讯、网易，找杭州的AI产品经理岗位，月薪不低于20K人民币，不接受996，最多3个。",
      { titleKeywords: ["AI产品经理"], location: "杭州", maxResults: 3, confirmed: true });
    expect(first.outcome.attempt.result?.success).toBe(true);
    const stored = (await independent.query("SELECT result_json FROM agent_tool_attempts WHERE id=$1", [first.outcome.attempt.id])).rows[0].result_json.uiPayload;
    expect(stored.criteria).toMatchObject({ companies: ["腾讯", "网易"], titlePositive: ["AI产品经理"], titleNegative: ["996"],
      location: "杭州", maxResults: 3, salary: { min: 20_000, max: null, currency: "CNY", period: "month" } });
    expect(await scanCount(owner.principal.userId)).toBe(0);
    await retire(first.input);

    const second = await turn(owner, `确认开始岗位发现 [条件凭据:${stored.criteriaHash}]`, {
      confirmed: true, titleKeywords: ["销售"], titleKeyword: "销售", excludeKeyword: "产品经理" });
    expect(second.outcome.runDirective).toBe("wait_user");
    expect(await scanCount(owner.principal.userId)).toBe(0);
    const gate = second.outcome.attempt.result!.uiPayload!;
    await runtime.respondGate(owner.principal, String(gate.gateId), randomUUID(), "approved");
    const resumed = await claimExactRun(runtime, second.input.workerId, second.input.runId);
    second.input.fencingToken = resumed!.fencingToken;
    const completed = await execute(second.input);
    expect(completed.attempt.result?.success, JSON.stringify(completed.attempt.result)).toBe(true);
    const row = (await independent.query("SELECT * FROM scan_queue WHERE user_id=$1", [owner.principal.userId])).rows[0];
    expect(readScanCriteriaSnapshot(row)).toEqual(stored.criteria);
    expect(row.criteria_hash).toBe(stored.criteriaHash);
    const { getScanStatusForUser } = await import("@/lib/scan-data");
    expect(await getScanStatusForUser(row.id, owner.principal.userId)).toMatchObject({ criteria: stored.criteria, criteriaHash: stored.criteriaHash });
    expect(await getScanStatusForUser(row.id, "other-owner")).toBeNull();
    await execute(second.input);
    expect(await scanCount(owner.principal.userId)).toBe(1);
    await retire(second.input);
  }, 30_000);

  it("accepts a plain “开始岗位发现” as confirmation of the stored card", async () => {
    const owner = await fixture();
    const first = await turn(owner, "杭州AI产品经理，月薪不低于20K人民币，最多3个");
    const card = first.outcome.attempt.result!.uiPayload!;
    expect(card.type).toBe("job_discovery_confirmation");
    await retire(first.input);

    const confirm = await turn(owner, "开始岗位发现", { confirmed: true });
    expect(confirm.outcome.runDirective).toBe("wait_user");
    expect(await scanCount(owner.principal.userId)).toBe(0);
    const gate = confirm.outcome.attempt.result!.uiPayload!;
    await runtime.respondGate(owner.principal, String(gate.gateId), randomUUID(), "approved");
    const resumed = await claimExactRun(runtime, confirm.input.workerId, confirm.input.runId);
    confirm.input.fencingToken = resumed!.fencingToken;
    const completed = await execute(confirm.input);
    expect(completed.attempt.result?.success, JSON.stringify(completed.attempt.result)).toBe(true);
    const row = (await independent.query("SELECT * FROM scan_queue WHERE user_id=$1", [owner.principal.userId])).rows[0];
    expect(row.criteria_hash).toBe(card.criteriaHash);
    expect(await scanCount(owner.principal.userId)).toBe(1);
    await retire(confirm.input);
  }, 30_000);

  it("requires a fresh confirmation after edits and cannot reuse an old card or another owner's card", async () => {
    const owner = await fixture();
    const first = await turn(owner, "杭州AI产品经理，月薪不低于20K人民币，最多3个");
    const oldHash = first.outcome.attempt.result!.uiPayload!.criteriaHash;
    await retire(first.input);
    const edited = await turn(owner, "改为上海，月薪不低于25K人民币，不接受996", { confirmed: true });
    const editedCard = edited.outcome.attempt.result!.uiPayload!;
    expect(editedCard.type).toBe("job_discovery_confirmation");
    expect(editedCard.criteria).toMatchObject({ location: "上海", maxResults: 3, titlePositive: ["AI产品经理"],
      salary: { min: 25_000 }, titleNegative: ["996"] });
    expect(editedCard.criteriaHash).not.toBe(oldHash);
    await retire(edited.input);
    const stale = await turn(owner, `确认开始岗位发现 [条件凭据:${oldHash}]`, { confirmed: true });
    expect(stale.outcome.attempt.result!.uiPayload).toMatchObject({ type: "job_discovery_confirmation", criteriaHash: editedCard.criteriaHash });
    expect(await scanCount(owner.principal.userId)).toBe(0);
    await retire(stale.input);
    const stranger = await fixture();
    const crossOwner = await turn(stranger, `确认开始岗位发现 [条件凭据:${editedCard.criteriaHash}]`, { confirmed: true });
    expect(crossOwner.outcome.attempt.result!.uiPayload).toMatchObject({ type: "job_discovery_confirmation", criteria: { titlePositive: [] } });
    expect(await scanCount(stranger.principal.userId)).toBe(0);
    await retire(crossOwner.input);
  }, 30_000);

  it("does not promote model defaults or a disallowed historical card into user conditions", async () => {
    const owner = await fixture();
    const first = await turn(owner, "帮我找杭州AI产品经理岗位", { companies: ["腾讯"], maxResults: 50,
      salary: { min: 20_000, max: null, currency: "CNY", period: "month" }, excludeKeywords: ["996"] });
    const card = first.outcome.attempt.result!.uiPayload!;
    expect(card.criteria).toMatchObject({ companies: null, maxResults: null, salary: null, titleNegative: [] });
    await retire(first.input);
    const requestId = randomUUID();
    const { createAgentTaskContract } = await import("@/lib/agent/task-contract");
    const content = `确认开始岗位发现 [条件凭据:${card.criteriaHash}]`;
    const contract = createAgentTaskContract({ taskType: "job_search", target: content });
    const { run } = await runtime.createRun(owner.principal, { requestId, conversationId: owner.conversationId,
      input: { content }, taskType: "job_search", agentId: "general", contract });
    const workerId = "fix12-no-history";
    const claimed = await claimExactRun(runtime, workerId, run.id);
    const input = { principal: owner.principal, runId: run.id, conversationId: owner.conversationId, workerId,
      fencingToken: claimed!.fencingToken, requestId, toolName: "scan_portals", args: { confirmed: true }, allowlist: ["scan_portals"],
      contextReadScope: { version: "context-read/v1" as const, allowedSources: [] }, taskContract: contract };
    const outcome = await execute(input);
    expect(outcome.attempt.result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(await scanCount(owner.principal.userId)).toBe(0);
    await retire(input);
  }, 30_000);
});
