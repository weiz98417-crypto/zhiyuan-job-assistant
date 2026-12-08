import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import {
  buildCareerPositioningOpeningQuestion,
  isCareerPositioningReset,
  parseCareerPositioningScene,
  scopeCareerPositioningMessages,
  type CareerPositioningScene,
  type PositioningMessage,
} from "@/lib/agent/career-positioning-result";
import { getDataRepositories } from "@/lib/data-repositories";
import { stableContentHash } from "@/lib/agent/verified-action";

export interface ProfileSopInput {
  action: string;
  answer?: string;
  conversationId?: number | null;
}

/**
 * 只保留定位场次的生命周期：开始/重新开始。
 *
 * 阶段问卷已移除：事实由 save_profile_facts 记录，方向由 preview_positioning
 * 生成、save_profile 在用户批准后保存。
 */
export async function runProfileSop(
  principal: ExecutionPrincipal,
  input: ProfileSopInput,
): Promise<Record<string, unknown>> {
  const conversationId = input.conversationId;
  if (!Number.isSafeInteger(conversationId) || Number(conversationId) <= 0) {
    throw new Error("请提供当前定位来源会话");
  }
  const repositories = getDataRepositories();
  const conversation = await repositories.sessions.get(conversationId!, principal.userId);
  if (!conversation) throw new Error("定位来源会话不存在或不属于当前账号");
  const stored = await loadExecutionConversation(principal, conversationId!);
  const allMessages: PositioningMessage[] = stored.flatMap((message) =>
    message.role === "user" || message.role === "assistant" || message.role === "tool"
      ? [{ role: message.role, content: message.content, itemId: message.itemId || message.id, toolName: message.toolName, toolResult: message.toolResult }] : []);
  const agentState = parseAgentState(conversation.agent_state_json ?? conversation.agentState);
  const scene = parseCareerPositioningScene(agentState.careerPositioningScene);
  const action = input.action || "start";

  if (action === "reset") {
    const resetTurn = allMessages.findLast((message) => message.role === "user");
    if (!resetTurn?.itemId || !isCareerPositioningReset(resetTurn.content)) {
      throw new Error("请在当前会话明确提出重置或重新开始定位");
    }
    const nextScene: CareerPositioningScene = {
      kind: "career_positioning_scene", version: 1,
      startAfterTurnId: resetTurn.itemId, startAfterContent: resetTurn.content,
      startAfterContentHash: stableContentHash(resetTurn.content),
    };
    const nextState = { ...agentState, careerPositioningScene: nextScene };
    if (canonical(scene) !== canonical(nextScene)) {
      const interviewState = parseAgentState(conversation.interview_state_json ?? conversation.interviewState);
      const updated = await repositories.sessions.update(conversationId!, principal.userId, {
        agentState: nextState,
        expectedInterviewCheckpointVersion: Number(interviewState.checkpointVersion) || 0,
      });
      if (!updated) throw new Error("定位重置写入冲突，请刷新后重试");
    }
    const readBack = await repositories.sessions.get(conversationId!, principal.userId);
    if (!readBack || canonical(parseAgentState(readBack.agent_state_json ?? readBack.agentState)) !== canonical(nextState)) {
      throw new Error("定位场次重置读回校验失败");
    }
    scopeCareerPositioningMessages(await loadExecutionConversation(principal, conversationId!), nextScene);
    return { stage: 0, reset: true, done: false, prompt: buildCareerPositioningOpeningQuestion(), readBackVerified: true, careerPositioningScene: nextScene };
  }

  if (action === "complete") {
    throw new Error("定位保存已改为 preview_positioning + save_profile 审批流程，请先记录事实并生成定位草稿");
  }
  if (action === "answer") {
    throw new Error("定位引导不再收集阶段答案；用户回答请直接用 save_profile_facts 记录为事实");
  }
  if (!["start", "stage_prompt"].includes(action)) throw new Error(`Unknown action: ${action}`);
  return {
    stage: 0,
    branch: "B",
    done: false,
    prompt: buildCareerPositioningOpeningQuestion(),
    collected: {},
    alreadyStarted: false,
    sourceAuthority: "persistent_conversation",
  };
}

function parseAgentState(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second))) : item);
}
