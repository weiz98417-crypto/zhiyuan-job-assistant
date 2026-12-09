/**
 * 退出引导流程（F-16）：客户端只能清本地状态，服务端的 guidedSession /
 * interviewState 必须由服务端一次性收敛。面试一旦有 durable checkpoint，
 * 浏览器 PATCH 会被 422 拒绝，因此这里走面试引擎取消 + 版本化 agentState 更新。
 */
import { getDataRepositories } from "@/lib/data-repositories";
import { handleInterviewSessionTurnForAgent } from "@/lib/server/interview-analysis-service";

export interface GuidedSessionAbandonResult {
  abandoned: boolean;
  interviewCancelled: boolean;
  clearedGuidedSession: boolean;
}

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function abandonGuidedSessionForUser(userId: string, sessionId: number): Promise<GuidedSessionAbandonResult> {
  const repositories = getDataRepositories();
  const row = await repositories.sessions.get(sessionId, userId);
  if (!row) throw new Error("Session not found");
  const interviewState = parseObject((row as Record<string, unknown>).interview_state_json);
  const hasActiveInterview = Boolean(parseObject(interviewState.planSnapshot).snapshotId)
    && interviewState.status !== "completed"
    && interviewState.status !== "abandoned";

  let interviewCancelled = false;
  if (hasActiveInterview) {
    await handleInterviewSessionTurnForAgent(
      { userId },
      { conversationId: sessionId, answer: "取消面试", requestKey: `abandon-guided:${Date.now()}` },
    );
    interviewCancelled = true;
  }

  const fresh = await repositories.sessions.get(sessionId, userId);
  if (!fresh) throw new Error("Session not found");
  const agentState = parseObject((fresh as Record<string, unknown>).agent_state_json);
  const hadGuidedSession = Boolean(agentState.guidedSession);
  if (!hadGuidedSession) {
    return { abandoned: interviewCancelled, interviewCancelled, clearedGuidedSession: false };
  }
  delete agentState.guidedSession;
  const checkpointVersion = Number(parseObject((fresh as Record<string, unknown>).interview_state_json).checkpointVersion || 0);
  const updated = await repositories.sessions.update(sessionId, userId, {
    agentState,
    ...(checkpointVersion > 0 ? { expectedInterviewCheckpointVersion: checkpointVersion } : {}),
  });
  if (!updated) throw new Error("引导流程状态已被其他操作更新，请刷新后重试");
  return { abandoned: true, interviewCancelled, clearedGuidedSession: true };
}
