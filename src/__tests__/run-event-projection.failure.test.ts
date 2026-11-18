import { describe, expect, it } from "vitest";
import { readUserRunEventBatch } from "@/lib/agent/runtime/run-event-projection";

function rawEvent(type: string, payload: Record<string, unknown>) {
  return {
    sequence: 1,
    type,
    payload,
    runId: "run-1",
    userId: "user-1",
    schemaVersion: 1,
    createdAt: "2026-11-16T00:00:00.000Z",
  };
}

async function project(type: string, payload: Record<string, unknown>) {
  const runtime = {
    listEvents: async () => [rawEvent(type, payload)],
  } as unknown as Parameters<typeof readUserRunEventBatch>[0];
  const events = await readUserRunEventBatch(runtime, { userId: "user-1" }, "run-1", 0);
  return events[0];
}

describe("EXEC-004: lifecycle failure projection", () => {
  it("projects a safe response_failed receipt instead of an empty payload", async () => {
    const event = await project("run.response_failed", {
      completionId: "completion-1",
      toolName: "response_delivery",
      message: "本轮未能生成有效且符合任务要求的回答",
      category: "permanent",
      retryability: "retry",
      effectState: "not_executed",
      diagnosticRef: "internal-secret",
      stack: "sensitive-stack",
    });
    expect(event.payload).toMatchObject({
      completionId: "completion-1",
      toolName: "response_delivery",
      message: "本轮未能完成，你的输入已保留。",
      category: "permanent",
      retryability: "retry",
      effectState: "not_executed",
    });
    expect(JSON.stringify(event.payload)).not.toContain("internal-secret");
    expect(JSON.stringify(event.payload)).not.toContain("sensitive-stack");
    expect(JSON.stringify(event.payload)).not.toContain("简历优化服务认证失败");
  });

  it("projects the safe failure summary on run.status_changed", async () => {
    const event = await project("run.status_changed", {
      status: "failed",
      failure: {
        summary: "这次操作还缺必要的信息",
        retryability: "wait_user",
        category: "tool_permanent",
        internalDebug: "sensitive",
      },
    });
    expect(event.payload).toMatchObject({
      status: "failed",
      failure: {
        summary: "这次操作还缺必要的信息",
        retryability: "wait_user",
        category: "tool_permanent",
      },
    });
    expect(JSON.stringify(event.payload)).not.toContain("sensitive");
  });

  it("keeps status_changed without a failure minimal", async () => {
    const event = await project("run.status_changed", { status: "succeeded" });
    expect(event.payload).toEqual({ status: "succeeded" });
  });
});
