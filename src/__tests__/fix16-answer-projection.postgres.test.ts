import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
beforeAll(async () => { fixture = await createPostgresFixture(); }, 40_000);
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
afterAll(async () => { await fixture?.close(); });

describe("FIX-16 real PostgreSQL tool consumption", () => {
  it("executes DSML read_file through the governed runtime and feeds the saved resume to the next model turn", async () => {
    const principal = { userId: "fix16-" + randomUUID() };
    await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-16','active')", [principal.userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    await getDataRepositories().cv.upsert(principal.userId, { activeVersion: "v1", versions: { v1: { id: "v1", label: "fixture", sections: [{ id: "summary", title: "个人概述", content: "FIX16_SAVED_RESUME：我协助 SQL 核对。" }] } } });
    const { getDurableAgentRuntime } = await import("@/lib/agent/runtime/runtime-factory");
    const runtime = getDurableAgentRuntime();
    const created = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null, taskType: "general_chat", agentId: "general", input: { content: "请读取我的简历后回答" } });
    const run = (await runtime.claimNextRun({ workerId: "fix16-postgres-worker" }))!;
    expect(run.id).toBe(created.run.id);
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix16-provider");
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body || "{}")));
      const content = requests.length === 1
        ? '<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">"我的简历"</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>'
        : "简历原文说：我协助 SQL 核对。";
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Use only the actual saved resume.", messages: [{ role: "user", content: "请读取我的简历后回答" }],
      tools: [{ type: "function", function: { name: "read_file" } }], executionContext: { principal, runId: run.id, workerId: run.ownerId!, fencingToken: run.fencingToken, allowlist: ["read_file"] } })) events.push(event);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain("FIX16_SAVED_RESUME：我协助 SQL 核对。");
    expect(events.filter((event) => event.type === "text").map((event) => event.content).join("")).toBe("简历原文说：我协助 SQL 核对。");
    const receipt = events.find((event) => event.type === "tool_result");
    expect(receipt).toMatchObject({ success: true, binding: { runId: run.id, userId: principal.userId, toolName: "read_file", attemptId: expect.any(String) } });
    const attempts = await fixture.database.query("SELECT status, tool_name, result_json FROM agent_tool_attempts WHERE run_id=$1", [run.id]);
    expect(attempts.rows).toHaveLength(1);
    expect(attempts.rows[0]).toMatchObject({ status: "succeeded", tool_name: "read_file" });
    expect(JSON.parse(attempts.rows[0].result_json).binding.attemptId).toBe(receipt?.binding?.attemptId);
  });
});
