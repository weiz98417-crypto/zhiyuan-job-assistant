import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import { buildCareerPositioningArtifact, isCareerPositioningConfirmation, isCareerPositioningReset, parseCareerPositioningScene, parseCareerPositioningReview, verifyCareerPositioningReview, scopeCareerPositioningMessages, type CareerPositioningScene, type PositioningMessage } from "@/lib/agent/career-positioning-result";
import { getStagePrompt, type SOPState } from "@/lib/agent/profile-sop";
import { getDataRepositories } from "@/lib/data-repositories";
import { confirmCareerPositioning } from "@/lib/server/career-positioning-service";
import { stableContentHash } from "@/lib/agent/verified-action";

export interface ProfileSopInput {
  action: string;
  answer?: string;
  conversationId?: number | null;
}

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
  if (!conversation) {
    throw new Error("定位来源会话不存在或不属于当前账号");
  }
  const stored = await loadExecutionConversation(principal, conversationId!);
  const allMessages: PositioningMessage[] = stored.flatMap((message) =>
    message.role === "user" || message.role === "assistant" || message.role === "tool"
      ? [{ role: message.role, content: message.content, itemId: message.itemId || message.id, toolName: message.toolName, toolResult: message.toolResult }] : []);
  const agentState = parseState(conversation.agent_state_json ?? conversation.agentState);
  let scene = parseCareerPositioningScene(agentState.careerPositioningScene);
  const action = input.action || "start";
  if (action === "start" && !scene) {
    const startTurn = allMessages.findLast((message) => message.role === "user");
    if (startTurn?.itemId) {
      const nextScene: CareerPositioningScene = {
        kind: "career_positioning_scene", version: 1,
        startAfterTurnId: startTurn.itemId, startAfterContent: startTurn.content,
        startAfterContentHash: stableContentHash(startTurn.content),
      };
      const nextState = { ...agentState, careerPositioningScene: nextScene };
      const interviewState = parseState(conversation.interview_state_json ?? conversation.interviewState);
      const updated = await repositories.sessions.update(conversationId!, principal.userId, {
        agentState: nextState,
        expectedInterviewCheckpointVersion: Number(interviewState.checkpointVersion) || 0,
      });
      if (!updated) throw new Error("定位场次建立写入冲突，请刷新后重试");
      const readBack = await repositories.sessions.get(conversationId!, principal.userId);
      if (!readBack || canonical(parseState(readBack.agent_state_json ?? readBack.agentState)) !== canonical(nextState)) {
        throw new Error("定位场次建立读回校验失败");
      }
      scene = nextScene;
    }
  }
  const messages = scopeCareerPositioningMessages(allMessages, scene);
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
      const interviewState = parseState(conversation.interview_state_json ?? conversation.interviewState);
      const updated = await repositories.sessions.update(conversationId!, principal.userId, {
        agentState: nextState,
        expectedInterviewCheckpointVersion: Number(interviewState.checkpointVersion) || 0,
      });
      if (!updated) throw new Error("定位重置写入冲突，请刷新后重试");
    }
    const readBack = await repositories.sessions.get(conversationId!, principal.userId);
    if (!readBack || canonical(parseState(readBack.agent_state_json ?? readBack.agentState)) !== canonical(nextState)) {
      throw new Error("定位场次重置读回校验失败");
    }
    scopeCareerPositioningMessages(await loadExecutionConversation(principal, conversationId!), nextScene);
    return { stage: 0, reset: true, done: false, prompt: getStagePrompt(0), collected: {}, readBackVerified: true, careerPositioningScene: nextScene };
  }
  if (!scene && (action === "answer" || action === "complete")) {
    throw new Error("定位场次未建立，请先调用 start 开始定位引导");
  }
  const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
  const latest = messages[lastUserIndex]?.content.trim() || "";

  if (action === "complete") {
    if (!isCareerPositioningConfirmation(latest)) throw new Error("请明确确认已展示的定位结果后再保存");
    const sourceMessages = messages.slice(0, lastUserIndex);
    const presented = sourceMessages.findLast((message) => message.role === "assistant");
    const review = parseCareerPositioningReview(parseState(presented?.toolResult).careerPositioningReview);
    if (review && presented) verifyCareerPositioningReview(review, presented, sourceMessages);
    const artifact = review?.artifact || buildCareerPositioningArtifact(sourceMessages);
    if (!artifact?.sourceEvidence.length) throw new Error("定位结果缺少有效来源证据，请补充本人真实经历");
    const saved = await confirmCareerPositioning(principal, { conversationId: conversationId!, artifact, confirmation: latest });
    return { ...saved, stage: 5, done: true, summary: `定位假设已保存：${saved.role}。原始来源已独立读回，可在 /profile 页面查看。` };
  }
  if (action === "answer" && (!latest || input.answer?.trim() !== latest)) {
    throw new Error("请提供当前用户原文，不能改写回答或补造确认");
  }
  if (!["start", "stage_prompt", "answer"].includes(action)) throw new Error(`Unknown action: ${action}`);

  const { branch, stage, collected } = readGuidanceProgress(messages);
  return {
    stage, branch, done: false, prompt: getStagePrompt(stage, branch),
    collected,
    isResume: stage > 0, alreadyStarted: stage > 0,
    sourceAuthority: "persistent_conversation",
  };
}

function readGuidanceProgress(messages: PositioningMessage[]): Pick<SOPState, "stage" | "branch" | "collected"> {
  let branch: SOPState["branch"];
  let stage = 0;
  let pendingQuestion = false;
  const collected: Record<string, string> = {};
  const answeredQuestions = new Set<string>();
  let questionKey = "";
  for (const message of messages) {
    const content = message.content.trim();
    if (message.role === "assistant") {
      pendingQuestion = /[?？]|请(?:描述|告诉|举|说说|选|补充)/.test(content)
        && !/(?:引导没有完成|引导未完成|继续回答刚才|技术故障|系统故障|定位引导暂不可用)/.test(content);
      questionKey = content;
      continue;
    }
    if (message.role !== "user" || !isGuidanceAnswer(content)) continue;
    if (!branch) {
      branch = detectGuidanceBranch(content);
      if (branch) {
        collected.stage_0 = content;
        stage = 1;
        pendingQuestion = false;
        continue;
      }
    }
    if (!pendingQuestion || answeredQuestions.has(questionKey)) continue;
    answeredQuestions.add(questionKey);
    collected[`stage_${stage}`] = content;
    stage = Math.min(stage + 1, 4);
    pendingQuestion = false;
  }
  return { stage, branch: branch || "C", collected };
}

function detectGuidanceBranch(content: string): SOPState["branch"] {
  if (/^(?:C[.、：:\s]|C$)|应届|在校|(?:没|没有|不清楚|不知道|不确定|尚未).{0,10}(?:方向|适合)|还没.{0,8}(?:找工作|开始找)/.test(content)) return "C";
  if (/^(?:D[.、：:\s]|D$)|(?:几个|多个|两[个种]).{0,5}方向|方向.{0,8}(?:纠结|比较)/.test(content)) return "D";
  if (/^(?:A[.、：:\s]|A$)|(?:已经|正在|最近).{0,5}(?:找工作|投简历|在投)|投了.{0,12}(?:岗位|简历)/.test(content)) return "A";
  if (/^(?:B[.、：:\s]|B$)|(?:想|准备|计划|目标).{0,8}(?:做|转|找|成为).{0,12}(?:产品|工程师|运营|设计|开发|分析)/.test(content)) return "B";
  return undefined;
}

function isGuidanceAnswer(content: string): boolean {
  if (!content || isCareerPositioningConfirmation(content) || isCareerPositioningReset(content)) return false;
  if (/^(?:纠正|更正|撤回|取消|重试|恢复|请恢复|请继续|继续|我已经回答|我已回答|不要保存|别保存|不保存|未经.{0,6}(?:确认|同意))/.test(content)) return false;
  return !/^(?:好|好的|谢谢|嗯|哦|再试一次|还是不行|怎么回事|\?+|？+|[.。]+)[。.!！\s]*$/.test(content);
}

function parseState(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second))) : item);
}
