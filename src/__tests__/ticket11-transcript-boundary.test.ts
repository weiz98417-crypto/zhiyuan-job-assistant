import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  INTERNAL_FAILURE_NOTICE_PREFIXES,
  isInternalFailureNotice,
  registerInternalFailureNotice,
} from "@/lib/agent/run-recovery-message";
import { createAgentTaskContract, resolveTaskContractRunOutcome } from "@/lib/agent/task-contract";
import { runReceipt } from "@/lib/agent/runtime/run-receipt";
import type { AgentRunSnapshot } from "@/lib/agent/runtime/durable-agent-run";

describe("ticket 11 Q3: internal failure notice registry", () => {
  it("covers every shared prefix and registered generator output", () => {
    for (const prefix of INTERNAL_FAILURE_NOTICE_PREFIXES) {
      expect(isInternalFailureNotice(`${prefix}——后续细节`)).toBe(true);
    }
    const dynamic = registerInternalFailureNotice(`合成内部失败 ${Date.now()}：仅供证据`);
    expect(isInternalFailureNotice(dynamic)).toBe(true);
    expect(isInternalFailureNotice("你想先梳理哪段经历？")).toBe(false);
    expect(isInternalFailureNotice("请补充 JD 正文、清晰截图或链接。我会沿用当前任务继续处理。")).toBe(false);
  });

  it("keeps legacy diagnostic copy out of the transcript audience", () => {
    for (const content of [
      "本轮未能生成有效且符合任务要求的回答，已停止自动恢复。原始输入仍保留，请重试本轮。",
      "本轮未能生成有效的定位回答，已停止自动恢复。你的原始输入仍保留，请重试本轮。",
      "工具连续失败 3 次",
      "模型返回的工具调用协议不完整，未执行操作，请重试。",
      "AI 请求失败: 合成提供方内部错误",
    ]) {
      expect(isInternalFailureNotice(content)).toBe(true);
    }
  });
});

describe("ticket 11 Q2: safeMessage audience split", () => {
  it("classifies failed contract copy as internal_failure and registers it", () => {
    const contract = createAgentTaskContract({ taskType: "career_positioning_guidance", target: "test:positioning" });
    const outcome = resolveTaskContractRunOutcome(contract, [], { hasAssistantResponse: false });
    expect(outcome.status).toBe("failed");
    expect(outcome.safeMessageAudience).toBe("internal_failure");
    expect(outcome.safeMessage).toBeTruthy();
    expect(isInternalFailureNotice(outcome.safeMessage!)).toBe(true);
  });

  it("classifies actionable waiting_user prompts as needs_input business content", () => {
    const contract = createAgentTaskContract({ taskType: "jd_evaluation", target: "test:jd" });
    const outcome = resolveTaskContractRunOutcome(contract, [], { hasAssistantResponse: false });
    expect(outcome.status).toBe("waiting_user");
    expect(outcome.safeMessageAudience).toBe("needs_input");
    expect(outcome.safeMessage).toContain("请");
    expect(isInternalFailureNotice(outcome.safeMessage!)).toBe(false);
  });

  it("keeps internal jargon out of needs_input prompts", () => {
    const contract = createAgentTaskContract({
      taskType: "resume_edit", target: "test:resume",
      successCriteria: ["draft generated", "user approved draft"],
    });
    const outcome = resolveTaskContractRunOutcome(contract, ["draft generated"], { hasAssistantResponse: false });
    expect(outcome.status).toBe("waiting_user");
    expect(outcome.safeMessageAudience).toBe("needs_input");
    expect(outcome.safeMessage).not.toMatch(/契约|校验|落库|成功条件/);
  });
});

describe("ticket 11 Q4: user receipt strips lease diagnostics", () => {
  it("keeps functional fields and removes fencing/lease metadata", () => {
    const run = {
      id: "run-1", userId: "user-1", conversationId: 1, requestId: "req-1",
      taskType: "general_chat", agentId: "general", status: "running",
      snapshotVersion: 42, eventCursor: 17, contract: {}, budgets: {}, lastObservation: {}, error: {},
      runtimeMode: "worker_all", parentRunId: null, depth: 0,
      ownerId: "worker-secret", fencingToken: 9, executionEpoch: 3,
      heartbeatAt: "2026-11-09T00:00:00.000Z", leaseExpiresAt: "2026-11-09T00:00:30.000Z",
      wakeAt: "2026-11-09T00:00:00.000Z",
      createdAt: "2026-11-09T00:00:00.000Z", updatedAt: "2026-11-09T00:00:01.000Z",
    } as unknown as AgentRunSnapshot;
    const receipt = runReceipt(run);
    expect(receipt.eventCursor).toBe(17);
    expect(receipt.id).toBe("run-1");
    const serialized = JSON.stringify(receipt);
    for (const field of ["snapshotVersion", "ownerId", "fencingToken", "executionEpoch", "heartbeatAt", "leaseExpiresAt", "wakeAt"]) {
      expect(serialized).not.toContain(field);
    }
    expect(serialized).not.toContain("worker-secret");
  });
});

describe("ticket 11 Q5/Q6: hook wiring contracts", () => {
  const hook = readFileSync(path.join(process.cwd(), "src/components/agent/use-agent-conversation.tsx"), "utf8");

  it("queues a safe failure summary for the terminal receipt without exposing diagnostics", () => {
    const start = hook.indexOf('if (runEvent.type === "run.response_failed") {');
    expect(start).toBeGreaterThan(-1);
    const branch = hook.slice(start, hook.indexOf("continue;", start));
    expect(branch).toContain('toast?.showToast("本轮未能完成，你的输入已保留，可直接重试。", "error")');
    expect(branch).toContain("runFailureRef.current[runId]");
    expect(branch).toContain("retryability");
    expect(branch).not.toContain("diagnosticRef");
    expect(branch).not.toContain("stack");
  });

  it("routes defer_switch receipts to toast and drops the placeholder bubble", () => {
    const start = hook.indexOf('if (created?.admission?.kind === "defer_switch") {');
    expect(start).toBeGreaterThan(-1);
    const branch = hook.slice(start, hook.indexOf("const createdRun", start));
    expect(branch).toContain("toast?.showToast");
    expect(branch).toContain("next.pop()");
    expect(branch).not.toContain("content: created.admission?.safeMessage");
  });

  it("subscribes the SSE client to run.response_failed", () => {
    const client = readFileSync(path.join(process.cwd(), "src/lib/agent/runtime/durable-run-client.ts"), "utf8");
    const list = client.slice(client.indexOf("const RUN_EVENT_TYPES"), client.indexOf("];", client.indexOf("const RUN_EVENT_TYPES")));
    expect(list).toContain('"run.response_failed"');
  });
});