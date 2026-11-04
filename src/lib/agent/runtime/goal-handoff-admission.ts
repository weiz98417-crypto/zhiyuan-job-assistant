import { createHash } from "node:crypto";
import { admitAgentRun, constrainTaskContract } from "@/lib/agent/run-admission";
import type { AgentTaskContract } from "@/lib/agent/task-contract";
import type { ContextReadScope } from "@/lib/agent/context-read-scope";
import { intersectContextReadScopes } from "@/lib/agent/context-read-scope";
import type { AgentRunFactReference, DurableAgentRunService, ExecutionPrincipal } from "./durable-agent-run";
import { readCollaborationAuthorization } from "./collaboration-authorization";
import { readCollaborationSources, type CollaborationSourceContent } from "./collaboration-sources";
import { stableJson } from "./research-delegation";
import { resolveRunReadPolicy } from "./run-read-policy";

export interface GoalHandoff {
  handoffId: string;
  fromRunId: string;
  goal: string;
  targetAgentId: string;
  authorization: { turnId: string; quote: string; hash: string };
  sourceRefs: AgentRunFactReference[];
  sourceContents: CollaborationSourceContent[];
  originalContract: AgentTaskContract;
  allowedTools: string[];
  contextReadScope: ContextReadScope;
}

export function goalHandoffId(value: Omit<GoalHandoff, "handoffId">): string {
  return "goal-handoff-" + createHash("sha256").update(stableJson(value)).digest("hex").slice(0, 40);
}

export async function verifyGoalHandoff(runtime: DurableAgentRunService, principal: ExecutionPrincipal, handoff: GoalHandoff) {
  const { handoffId, ...frozen } = handoff;
  if (goalHandoffId(frozen) !== handoffId) throw new Error("跨目标交接的冻结内容已变更");
  const source = await runtime.getRun(principal, handoff.fromRunId);
  const checkpoint = source && await runtime.getLatestCheckpoint(principal, source.id);
  if (!source || !checkpoint) throw new Error("交接来源任务不存在或不属于当前账号");
  const policy = await resolveRunReadPolicy(runtime, source, checkpoint);
  if (stableJson(intersectContextReadScopes(handoff.contextReadScope, policy.scope)) !== stableJson(handoff.contextReadScope)) {
    throw new Error("交接来源的读取授权已收紧，请重新确认");
  }
  const messages = Array.isArray(checkpoint.context.conversationMessages) ? checkpoint.context.conversationMessages : [];
  const authorization = readCollaborationAuthorization(messages, "handoff", handoff.targetAgentId, handoff.goal);
  if (stableJson(authorization) !== stableJson(handoff.authorization)
    || handoff.sourceRefs.some((ref) => !checkpoint.factRefs.some((current) => stableJson(ref) === stableJson(current)))) {
    throw new Error("交接授权或已绑定来源已变更");
  }
  const sources = await readCollaborationSources(source, checkpoint, handoff.sourceRefs, handoff.contextReadScope);
  if (stableJson(sources) !== stableJson(handoff.sourceContents)) throw new Error("交接来源正文已变更");
  return source;
}

/** The human confirms an immutable candidate; the model cannot invoke this admission step. */
export async function admitGoalHandoff(runtime: DurableAgentRunService, principal: ExecutionPrincipal, fromRunId: string, handoffId: string) {
  const events = await runtime.listEvents(principal, fromRunId, 0);
  const handoff = events.find((event) => event.type === "run.goal_handoff_requested"
    && (event.payload.handoff as GoalHandoff | undefined)?.handoffId === handoffId)?.payload.handoff as GoalHandoff | undefined;
  if (!handoff || handoff.fromRunId !== fromRunId) throw new Error("未找到当前账号已授权的跨目标交接");
  const source = await verifyGoalHandoff(runtime, principal, handoff);
  const existing = await runtime.getRunByRequestId(principal, handoffId);
  if (existing) {
    if (stableJson((existing.contract as AgentTaskContract)?.routing?.goalHandoff) !== stableJson(handoff)) {
      throw new Error("交接请求对应的任务绑定不一致");
    }
    return { run: existing, replayed: true };
  }
  if (!["waiting_user", "paused"].includes(source.status)) throw new Error("请等待当前任务到达安全暂停点后再切换");
  const admission = admitAgentRun({ conversationId: source.conversationId, input: { content: handoff.goal },
    entryHints: { agentId: handoff.targetAgentId, source: "confirmed_goal_handoff" } });
  if (!admission.contract || !admission.taskType || admission.agentId !== handoff.targetAgentId
    || admission.kind !== "start_new_run") {
    throw new Error(admission.safeMessage || "新目标未通过 Run Admission");
  }
  let contract = constrainTaskContract(admission.contract, handoff.originalContract.routing?.intentConstraints || {
    writePolicy: "forbidden", noProfileWrite: true, noResumeWrite: true, noReferenceResumeWrite: true,
  });
  if ((source.contract as AgentTaskContract).routing?.intentConstraints) contract = constrainTaskContract(contract,
    (source.contract as AgentTaskContract).routing!.intentConstraints!);
  contract.routing = { ...contract.routing, contextReadScope: handoff.contextReadScope,
    allowedTools: (contract.routing?.allowedTools || []).filter((name) => handoff.allowedTools.includes(name)
      && (!(source.contract as AgentTaskContract).routing?.allowedTools || (source.contract as AgentTaskContract).routing!.allowedTools!.includes(name))), goalHandoff: handoff };
  // Match the JSON representation stored by PostgreSQL; optional undefined fields
  // are absent after read-back and must not turn a committed handoff into failure.
  contract = JSON.parse(JSON.stringify(contract)) as AgentTaskContract;
  const created = await runtime.createRun(principal, { requestId: handoffId, conversationId: source.conversationId,
    input: { content: handoff.goal }, taskType: admission.taskType, agentId: admission.agentId!, contract,
    goalHandoffFrom: { runId: source.id, snapshotVersion: source.snapshotVersion },
    runtimeMode: source.runtimeMode === "worker_readonly" ? "worker_readonly" : "worker_all" });
  const readBack = await runtime.getRun(principal, created.run.id);
  if (!readBack || stableJson(readBack.contract) !== stableJson(created.run.contract)
    || stableJson((readBack.contract as AgentTaskContract)?.routing?.goalHandoff) !== stableJson(handoff)) {
    throw new Error("新任务已提交但读回未确认，请重试同一交接");
  }
  return { run: readBack, replayed: created.replayed };
}
