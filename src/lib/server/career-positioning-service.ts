import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import { getDataRepositories } from "@/lib/data-repositories";
import { isCareerPositioningConfirmation, buildCareerPositioningArtifact, buildApprovedProfileFields, parseCareerPositioningScene, parseCareerPositioningReview, verifyCareerPositioningReview, scopeCareerPositioningMessages, verifyCareerPositioningSources, type CareerPositioningScene, type PositioningMessage } from "@/lib/agent/career-positioning-result";
import { stableContentHash } from "@/lib/agent/verified-action";
import { createHash } from "node:crypto";
import { permitsProfileSignalCapture } from "@/lib/agent/profile-signal-capture-policy";
import { redactSessionOnlyProfileText } from "@/lib/agent/session-only-redaction";
import { acquireProfileCaptureScope } from "@/lib/server/profile-capture-lifecycle";
import { withPostgresClient } from "@/lib/postgres";

export async function loadCareerPositioningScene(principal: ExecutionPrincipal, conversationId: number | null): Promise<CareerPositioningScene | null> {
  if (conversationId === null) return null;
  const conversation = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!conversation) throw new Error("定位来源会话不存在或不属于当前账号");
  return parseCareerPositioningScene(parseObject(conversation.agent_state_json ?? conversation.agentState).careerPositioningScene);
}

// Ticket 22 step 1: the positioning scene boundary is guidance session state (same class as
// serverGuidedSession), not user long-term data, so it is persisted through its own channel that
// bypasses the user-data write guard. It therefore still establishes under writePolicy=forbidden,
// where mine_profile start/answer must otherwise stay read-only. Establish-once: the first boundary wins.
export async function saveCareerPositioningScene(principal: ExecutionPrincipal, conversationId: number, scene: CareerPositioningScene): Promise<void> {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || !principal.userId) throw new Error("无效的定位来源会话");
  await withPostgresClient(async (client) => {
    await client.query(`
      UPDATE sessions
      SET agent_state_json = jsonb_set(agent_state_json, '{careerPositioningScene}', $3::jsonb, true), updated_at = now()
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL
        AND jsonb_typeof(agent_state_json) = 'object'
        AND (agent_state_json -> 'careerPositioningScene') IS NULL
    `, [conversationId, principal.userId, JSON.stringify(scene)]);
  });
}

// Ticket 22 step 9 (Q28): one-time remediation for positioning sessions that finished before the
// scene boundary existed. The user explicitly triggers it; it establishes the boundary at a chosen
// historical user turn (default: the first user turn of the positioning conversation) so the scoped
// replay contains only positioning messages — never interview corpus carried in the same session.
export async function establishHistoricalPositioningScene(
  principal: ExecutionPrincipal,
  conversationId: number,
  boundaryTurnId?: string,
): Promise<{ scene: CareerPositioningScene; alreadyEstablished: boolean; scopedMessageCount: number; artifactBuildable: boolean }> {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) throw new Error("无效的定位来源会话");
  const conversation = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!conversation) throw new Error("定位来源会话不存在或不属于当前账号");
  const positioning: PositioningMessage[] = (await loadExecutionConversation(principal, conversationId)).flatMap((message) =>
    message.role === "user" || message.role === "assistant" || message.role === "tool"
      ? [{ role: message.role, content: message.content, itemId: message.itemId || message.id, toolName: message.toolName, toolResult: message.toolResult }]
      : []);
  const existing = parseCareerPositioningScene(parseObject(conversation.agent_state_json ?? conversation.agentState).careerPositioningScene);
  if (existing) {
    const scoped = scopeCareerPositioningMessages(positioning, existing);
    return { scene: existing, alreadyEstablished: true, scopedMessageCount: scoped.length, artifactBuildable: Boolean(buildCareerPositioningArtifact(scoped)) };
  }
  const boundaryTurn = boundaryTurnId
    ? positioning.find((message) => message.role === "user" && message.itemId === boundaryTurnId)
    : positioning.find((message) => message.role === "user" && message.content.trim());
  if (!boundaryTurn?.itemId || !boundaryTurn.content.trim()) throw new Error("找不到可建立场次边界的历史用户原文");
  const nextScene: CareerPositioningScene = {
    kind: "career_positioning_scene", version: 1,
    startAfterTurnId: boundaryTurn.itemId, startAfterContent: boundaryTurn.content,
    startAfterContentHash: stableContentHash(boundaryTurn.content),
  };
  await saveCareerPositioningScene(principal, conversationId, nextScene);
  const readBack = await getDataRepositories().sessions.get(conversationId, principal.userId);
  const scene = parseCareerPositioningScene(parseObject(readBack?.agent_state_json ?? readBack?.agentState).careerPositioningScene);
  if (!scene) throw new Error("历史场次边界建立读回校验失败");
  const scoped = scopeCareerPositioningMessages(positioning, scene);
  return { scene, alreadyEstablished: false, scopedMessageCount: scoped.length, artifactBuildable: Boolean(buildCareerPositioningArtifact(scoped)) };
}

export async function confirmCareerPositioning(principal: ExecutionPrincipal, input: {
  conversationId: number;
  artifact: unknown;
  confirmation: string;
}): Promise<{ role: string; readBackVerified: true }> {
  if (!Number.isSafeInteger(input.conversationId) || input.conversationId <= 0 || !isCareerPositioningConfirmation(input.confirmation)) {
    throw new Error("请明确确认当前会话的定位结果后再保存");
  }
  const release = await acquireProfileCaptureScope(principal.userId, input.conversationId);
  try {
    return await persistCareerPositioning(principal, input);
  } finally {
    await release();
  }
}

async function persistCareerPositioning(principal: ExecutionPrincipal, input: {
  conversationId: number; artifact: unknown; confirmation: string;
}): Promise<{ role: string; readBackVerified: true }> {
  const repositories = getDataRepositories();
  const conversation = await repositories.sessions.get(input.conversationId, principal.userId);
  if (!conversation) throw new Error("定位结果来源会话不存在或不属于当前账号");
  const scene = parseCareerPositioningScene(parseObject(conversation.agent_state_json ?? conversation.agentState).careerPositioningScene);
  const conversationMessages = await loadExecutionConversation(principal, input.conversationId);
  const userContent = conversationMessages.filter((message) => message.role === "user").map((message) => message.content);
  if (!permitsProfileSignalCapture(userContent.at(-1) || "", userContent.slice(0, -1))) {
    throw new Error("当前会话禁止采集画像，请先明确重新授权");
  }
  const messages = scopeCareerPositioningMessages(conversationMessages, scene);
  const confirmationIndex = messages.findLastIndex((message) => message.role === "user");
  const latestUser = messages[confirmationIndex];
  if (!latestUser || latestUser.content.trim() !== input.confirmation.trim()) {
    throw new Error("定位确认与服务端当前用户原文不一致");
  }
  const sourceMessages = messages.slice(0, confirmationIndex);
  const artifact = verifyCareerPositioningSources(input.artifact, sourceMessages.flatMap((message) =>
    message.role === "user" || message.role === "assistant" || message.role === "tool"
      ? [{ role: message.role, content: message.content, itemId: message.itemId || message.id, toolName: message.toolName, toolResult: message.toolResult }] : []));
  const presented = sourceMessages.findLast((message) => message.role === "assistant");
  const review = parseCareerPositioningReview(parseObject(presented?.toolResult).careerPositioningReview);
  if (review && presented) {
    verifyCareerPositioningReview(review, { ...presented, role: "assistant", itemId: presented.itemId || presented.id }, sourceMessages.flatMap((message) =>
      message.role === "user" || message.role === "assistant" || message.role === "tool"
        ? [{ ...message, role: message.role, itemId: message.itemId || message.id }] : []));
    if (canonical(review.artifact) !== canonical(input.artifact)) throw new Error("保存对象与已展示的审阅版本不一致");
  }
  if (!presented || !presented.content.includes(artifact.positioningSummary)
    || !artifact.sourceEvidence.every((evidence) => presented.content.includes(evidence.evidenceId))) {
    throw new Error("请先展示当前定位假设与完整来源证据，再请求用户确认");
  }
  const current = await repositories.profiles.get(principal.userId);
  const data = parseObject(current?.data_json);
  const currentGoals = parseObject(current?.goals_json);
  const confirmationHash = createHash("sha256").update(canonical({ conversationId: input.conversationId, sourceEvidence: artifact.sourceEvidence, targetRoles: artifact.targetRoles })).digest("hex");
  // LF-13/14: session-only values stay out of the stored profile, including the
  // source quotes that get copied into evidence.
  const storedSourceEvidence = artifact.sourceEvidence.map((item) => ({
    ...item,
    claim: redactSessionOnlyProfileText(String(item.claim || "")),
    sourceQuote: redactSessionOnlyProfileText(String(item.sourceQuote || "")),
    ...(item.contextQuote ? { contextQuote: redactSessionOnlyProfileText(item.contextQuote) } : {}),
  }));
  const approvedFields = buildApprovedProfileFields(sourceMessages.flatMap((message) =>
    message.role === "user" || message.role === "assistant" || message.role === "tool"
      ? [{ role: message.role, content: message.content, itemId: message.itemId || message.id, toolName: message.toolName, toolResult: message.toolResult }] : []));
  const redactFields = (list: string[]) => list.map(redactSessionOnlyProfileText);
  const goals = {
    ...currentGoals,
    approvedProfileFields: {
      education: redactFields(approvedFields.education),
      work: redactFields(approvedFields.work),
      projects: redactFields(approvedFields.projects),
      skills: redactFields(approvedFields.skills),
      directions: {
        ...approvedFields.directions,
        ...(approvedFields.directions.main ? { main: redactSessionOnlyProfileText(approvedFields.directions.main) } : {}),
        ...(approvedFields.directions.alternatives ? { alternatives: redactFields(approvedFields.directions.alternatives) } : {}),
      },
      conditions: Object.fromEntries(Object.entries(approvedFields.conditions)
        .filter(([, value]) => typeof value === "string" && value)
        .map(([key, value]) => [key, redactSessionOnlyProfileText(String(value))])),
    },
    targetRoles: artifact.targetRoles,
    positioningSummary: redactSessionOnlyProfileText(artifact.positioningSummary),
    positioningEvidence: artifact.evidence.map(redactSessionOnlyProfileText),
    positioningSourceEvidence: storedSourceEvidence,
    positioningScenario: redactSessionOnlyProfileText(artifact.targetScenario),
    positioningMvp: redactSessionOnlyProfileText(artifact.mvp),
    nextActions: artifact.nextActions.map(redactSessionOnlyProfileText),
    positioningConfirmationHash: confirmationHash,
  };
  const history = parseArray(current?.history_json);
  if (currentGoals.positioningConfirmationHash !== confirmationHash) history.push({
    ...artifact.historyEntry,
    event: redactSessionOnlyProfileText(artifact.historyEntry.event),
    changes: artifact.historyEntry.changes.map(redactSessionOnlyProfileText),
  });
  await repositories.profiles.upsert(principal.userId, JSON.stringify(data), JSON.stringify(history), JSON.stringify(goals));
  const readBack = await repositories.profiles.get(principal.userId);
  if (!readBack || canonical(parseObject(readBack.data_json)) !== canonical(data)
    || canonical(parseObject(readBack.goals_json)) !== canonical(goals)
    || canonical(parseArray(readBack.history_json)) !== canonical(history)) {
    throw new Error("画像写入后读回校验失败，定位来源或原有画像不一致");
  }
  const signalContent = {
    role: artifact.roleSignal.role, reason: redactSessionOnlyProfileText(artifact.roleSignal.reason),
    evidence: redactSessionOnlyProfileText(artifact.roleSignal.evidence || ""),
    confidence: artifact.roleSignal.confidence, sourceEvidence: storedSourceEvidence,
    provenanceCategory: "hypothesis", status: "confirmed", confirmationHash,
  };
  const signalQuery = { source: "dingwei", signal_type: "role_preference", limit: 100 };
  const priorSignals = await repositories.signals.query(signalQuery, principal.userId);
  if (!priorSignals.some((signal) => parseObject(signal.content_json).confirmationHash === confirmationHash)) {
    await repositories.signals.insert({
      source: "dingwei", signal_type: "role_preference", content_json: JSON.stringify(signalContent),
      session_id: String(input.conversationId),
    }, principal.userId);
  }
  const signals = await repositories.signals.query(signalQuery, principal.userId);
  if (!signals.some((signal) => canonical(parseObject(signal.content_json)) === canonical(signalContent)
    && String(signal.session_id) === String(input.conversationId))) {
    throw new Error("画像信号写入校验失败，来源证据未完整读回");
  }
  return { role: artifact.targetRoles[0].role, readBackVerified: true };
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function parseArray(value: unknown): unknown[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed : [];
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second))) : item);
}
