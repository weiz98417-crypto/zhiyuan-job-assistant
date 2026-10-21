import type { AgentBackgroundJobHandler } from "@/lib/agent/runtime/agent-background-job-worker";
import type { ToolRegistry } from "@/lib/agent/tools/registry";
import { intersectContextReadScopes, unrestrictedContextReadScope, type ContextReadScope } from "@/lib/agent/context-read-scope";
import { agentReadAccesses, withAgentReadScope } from "@/lib/server/agent-read-scope";
import type { DurableAgentRunService } from "./durable-agent-run";
import { resolveRunReadPolicy } from "./run-read-policy";
import { hashToolInput } from "./tool-attempt-identity";

export function createBackgroundToolHandlers(registry: ToolRegistry, runtime: DurableAgentRunService): Record<string, AgentBackgroundJobHandler> {
  return Object.fromEntries(
    registry.getAll()
      .filter((tool) => tool.capability?.workerExecution === "background")
      .map((tool) => [tool.name, async (job, signal) => {
        const args = record(job.handle.args);
        const allowlist = Array.isArray(job.handle.allowlist)
          ? job.handle.allowlist.map(String)
          : [tool.name];
        const run = await runtime.getRun({ userId: job.userId }, job.runId);
        if (!run) throw new Error("后台任务缺少所属 Run，不能确认资料读取权限");
        const current = (await resolveRunReadPolicy(runtime, run)).scope;
        const scope = intersectContextReadScopes(job.handle.contextReadScope as ContextReadScope | undefined || unrestrictedContextReadScope(), current);
        return withAgentReadScope(job.userId, scope, async () => {
          const toolResult = await registry.execute(tool.name, args, {
            principal: { userId: job.userId },
            runId: job.runId,
            allowlist,
            signal,
            requestId: typeof job.handle.requestId === "string" ? job.handle.requestId : job.id,
            captureRequestId: typeof job.handle.captureRequestId === "string" ? job.handle.captureRequestId : undefined,
            contextReadScope: scope,
          });
          return { toolResult: { ...toolResult, contextReadScope: scope,
            ...(job.toolAttemptId ? { binding: { attemptId: job.toolAttemptId, runId: job.runId,
              userId: job.userId, toolName: tool.name, argsHash: hashToolInput(args),
              ...(typeof job.handle.requestedArgsHash === "string" ? { requestedArgsHash: job.handle.requestedArgsHash } : {}) } } : {}) },
            contextAccesses: [...agentReadAccesses()] };
        });
      }]),
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
