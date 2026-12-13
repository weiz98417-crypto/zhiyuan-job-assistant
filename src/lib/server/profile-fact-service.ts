import { createHash } from "node:crypto";
import { getDataRepositories } from "@/lib/data-repositories";
import { withPostgresClient } from "@/lib/postgres";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import { parseCareerPositioningScene, scopeCareerPositioningMessages } from "@/lib/agent/career-positioning-result";
import {
  activeDraftFacts,
  factToSkill,
  mergeDraftFacts,
  normalizeQuote,
  validateProfileFact,
  type PositioningFactTurn,
  type ProfileFactInput,
  type ProfileFactRecord,
} from "@/lib/agent/profile-facts";
import { recordEpisode, recordFact, upsertProfileBlock } from "@/lib/memory/fact-ledger";
import { normalizeDealBreaker, sanitizeDealBreakers, sanitizeProfileSkills } from "@/lib/profile-skill-quality";
import { resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";
import { listActiveMemoryFacts } from "@/lib/memory/admission";
import type { ProfileSkill } from "@/types";

export type ProfileFactScope = "session" | "profile";

export interface PositioningDirectionInput {
  summary: string;
  targetRoles: Array<{ role: string; level?: string; factRefs?: Array<{ key: string; sourceQuote: string }> }>;
  alternatives?: Array<{ role: string; reason?: string; factRefs?: Array<{ key: string; sourceQuote: string }> }>;
  excluded?: Array<{ role: string; reason?: string; factRefs?: Array<{ key: string; sourceQuote: string }> }>;
  unknowns?: string[];
  nextActions?: string[];
}

export interface PositioningPreview extends PositioningDirectionInput {
  hash: string;
  factIds: string[];
  createdAt: string;
}

export interface PositioningDraft {
  version: 1;
  sceneStartTurnId?: string;
  facts: ProfileFactRecord[];
  preview?: PositioningPreview;
  committedHash?: string;
  updatedAt: string;
}

export class ProfileFactError extends Error {
  constructor(message: string, readonly category: "need_user_input" | "policy_denied" | "permanent" = "need_user_input") {
    super(message);
    this.name = "ProfileFactError";
  }
}

interface Principal { userId: string }

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function parseArray(value: unknown): unknown[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed : [];
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second))) : item);
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function parsePositioningDraft(value: unknown): PositioningDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const draft = value as Record<string, unknown>;
  if (draft.version !== 1 || !Array.isArray(draft.facts)) return null;
  return draft as unknown as PositioningDraft;
}

async function loadScene(principal: Principal, conversationId: number): Promise<{
  turns: PositioningFactTurn[];
  sceneStartTurnId?: string;
}> {
  const conversation = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!conversation) throw new ProfileFactError("定位来源会话不存在或不属于当前账号", "policy_denied");
  const agentState = parseObject(conversation.agent_state_json ?? conversation.agentState);
  const scene = parseCareerPositioningScene(agentState.careerPositioningScene);
  const messages = await loadExecutionConversation(principal as never, conversationId);
  const scoped = scopeCareerPositioningMessages(messages.map((message) => ({
    role: message.role, content: message.content, itemId: message.itemId || message.id,
    toolName: message.toolName, toolResult: message.toolResult,
  })), scene);
  return {
    turns: scoped.filter((message) => message.role === "user" && message.content.trim())
      .map((message) => ({ itemId: message.itemId || "", content: message.content })),
    sceneStartTurnId: scene?.startAfterTurnId,
  };
}

async function updateDraft(
  principal: Principal,
  conversationId: number,
  mutate: (draft: PositioningDraft | null, agentState: Record<string, unknown>) => PositioningDraft,
): Promise<PositioningDraft> {
  const repositories = getDataRepositories();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const session = await repositories.sessions.get(conversationId, principal.userId);
    if (!session) throw new ProfileFactError("定位来源会话不存在或不属于当前账号", "policy_denied");
    const agentState = parseObject(session.agent_state_json ?? session.agentState);
    const interviewState = parseObject(session.interview_state_json ?? session.interviewState);
    const current = parsePositioningDraft(agentState.positioningDraft);
    const next = mutate(current, agentState);
    const ok = await repositories.sessions.update(conversationId, principal.userId, {
      agentState: { ...agentState, positioningDraft: next },
      expectedInterviewCheckpointVersion: Number(interviewState.checkpointVersion) || 0,
    });
    if (!ok) continue;
    const readBack = await repositories.sessions.get(conversationId, principal.userId);
    const readDraft = parsePositioningDraft(parseObject(readBack?.agent_state_json ?? readBack?.agentState).positioningDraft);
    if (!readDraft || canonical(readDraft) !== canonical(next)) {
      throw new ProfileFactError("画像草稿写入后读回校验失败", "permanent");
    }
    return readDraft;
  }
  throw new ProfileFactError("画像草稿写入冲突，请重试", "need_user_input");
}

export async function readPositioningDraft(principal: Principal, conversationId: number): Promise<PositioningDraft | null> {
  const session = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!session) return null;
  return parsePositioningDraft(parseObject(session.agent_state_json ?? session.agentState).positioningDraft);
}

function normalizeRetractionValue(value: unknown): string {
  return String(value ?? "").toLowerCase().replace(/\s+/g, "").replace(/[“”"'「」『』]/g, "");
}

/** 把模型给的不完整 key 解析成草稿里真实存在的 key；未命中返回空数组。 */
export function resolveRetractionKeys(
  facts: ReadonlyArray<Pick<ProfileFactRecord, "key" | "detail">>,
  requestedKeys: readonly string[],
): string[] {
  return requestedKeys.flatMap((requested) => {
    const exact = facts.filter((fact) => fact.key === requested);
    if (exact.length) return exact.map((fact) => fact.key);
    const tail = requested.includes(":") ? requested.slice(requested.indexOf(":") + 1) : requested;
    const normalizedTail = normalizeRetractionValue(tail);
    if (!normalizedTail) return [];
    return facts
      .filter((fact) => fact.key.endsWith(`:${tail}`)
        || normalizeRetractionValue((fact.detail || {}).value) === normalizedTail)
      .map((fact) => fact.key);
  });
}

export async function recordProfileFacts(
  principal: Principal,
  input: { conversationId: number; facts: ProfileFactInput[]; retractKeys?: string[]; retractKinds?: string[];
    /** N-04：按事实内容撤回（模型不知道内部 key 时使用）。 */
    retractDetails?: Array<{ field?: string; value?: string }>;
    scope: ProfileFactScope },
): Promise<{ draft: PositioningDraft; facts: ProfileFactRecord[]; readBackVerified: true; profileWritten: boolean; retracted: string[]; skipped?: Array<{ sourceQuote: string; error: string }> }> {
  const retracting = Boolean(input.retractKeys?.length || input.retractKinds?.length || input.retractDetails?.length);
  if (!input.facts.length && !retracting && input.scope !== "profile") {
    throw new ProfileFactError("没有收到可记录的事实");
  }
  const { turns, sceneStartTurnId } = await loadScene(principal, input.conversationId);
  if (!turns.length) throw new ProfileFactError("当前会话还没有可引用的用户原话");
  const latest = turns[turns.length - 1]?.content || "";
  const policy = resolveProfileSignalCapturePolicy(latest, turns.slice(0, -1).map((turn) => turn.content));
  if (input.facts.length && !policy.allowedWriteDomains.includes("profile_signal")) {
    throw new ProfileFactError("当前会话明确要求不要采集或仅作虚构练习，未写入任何事实", "policy_denied");
  }
  if (input.scope === "profile" && retracting && !policy.allowedWriteDomains.includes("profile_retract")) {
    throw new ProfileFactError("当前会话未授权撤回长期事实，未删除任何内容", "policy_denied");
  }
  const validated = input.facts.map((fact) => ({ input: fact, result: validateProfileFact(fact, turns) }));
  const failures = validated.filter((item): item is { input: ProfileFactInput; result: { ok: false; error: string } } => !item.result.ok);
  const passed = validated.filter((item): item is { input: ProfileFactInput; result: { ok: true; fact: ProfileFactRecord } } => item.result.ok);
  // 一条坏事实不应让整批用户陈述全部丢失：保存通过校验的部分，并把失败原因如实回传。
  if (!passed.length && failures.length) throw new ProfileFactError(failures.map((item) => item.result.error).join("；"));
  const incoming = passed.map((item) => ({ ...item.result.fact, scope: input.scope }));
  const now = new Date().toISOString();
  let retractedKeys: string[] = [];
  let retractedFactIds: string[] = [];
  let retractedFacts: ProfileFactRecord[] = [];
  const draft = await updateDraft(principal, input.conversationId, (current) => {
    const allFacts = current?.facts || [];
    // 撤回要覆盖已 superseded 的事实：否则重试撤回时找不到旧事实，证据链会残留。
    const normalize = (value: unknown) => String(value ?? "").toLowerCase().replace(/\s+/g, "").replace(/[“”"'「」『』]/g, "");
    // 模型/聊天层常用不完整的 key（如 constraint:当前薪资，而真实 key 是
    // constraint:deal_breaker:当前薪资）。撤回必须先解析到真实事实，不能
    // 把未命中的 key 当成“已撤回”。
    const requestedKeys = resolveRetractionKeys(allFacts, input.retractKeys || []);
    const kindKeys = (input.retractKinds || []).flatMap((kind) => allFacts
      .filter((fact) => fact.kind === kind).map((fact) => fact.key));
    const detailKeys = (input.retractDetails || []).flatMap((target) => allFacts
      .filter((fact) => (!target.field || String((fact.detail || {}).field || "") === target.field)
        && (!target.value || normalize((fact.detail || {}).value).includes(normalize(target.value))
          || normalize(fact.statement).includes(normalize(target.value))))
      .map((fact) => fact.key));
    const retractKeys = Array.from(new Set([...requestedKeys, ...kindKeys, ...detailKeys]));
    retractedFacts = allFacts.filter((fact) => retractKeys.includes(fact.key));
    // 只报告真正命中并撤回的 key；未命中的请求不能伪装成成功。
    retractedKeys = retractedFacts.map((fact) => fact.key);
    retractedFactIds = retractedFacts.map((fact) => fact.id);
    const merged = mergeDraftFacts(current?.facts || [], incoming, retractKeys);
    // 用户明确要求“保存到画像”时，把当前定位草稿里的活跃事实一并转为长期事实；
    // 保存卡片会逐条展示，用户仍可在下一步更正或撤回。
    const facts = input.scope === "profile"
      ? merged.map((fact) => (fact.status === "active" ? { ...fact, scope: "profile" as const } : fact))
      : merged;
    return {
      version: 1,
      sceneStartTurnId,
      facts,
      preview: current?.preview,
      committedHash: current?.committedHash,
      updatedAt: now,
    };
  });
  const active = activeDraftFacts(draft.facts);
  const recorded = active.filter((fact) => incoming.some((item) => item.id === fact.id));
  let profileWritten = false;
  if (input.scope === "profile") {
    const profileFacts = active;
    await promoteFacts(principal, input.conversationId, profileFacts, `facts:${digest(profileFacts.map((fact) => fact.id))}`);
    if (retractedKeys.length) await invalidateLedgerFacts(principal, retractedKeys);
    const materialized = await materializeProfile(principal, profileFacts, null, retractedKeys, retractedFactIds, retractedFacts);
    profileWritten = materialized.readBackVerified;
  }
  return {
    draft,
    // 只回传本轮新记录的事实；撤回时不要把所有活跃事实都当成“已记录”。
    facts: recorded,
    readBackVerified: true,
    profileWritten,
    retracted: retractedKeys,
    ...(failures.length ? { skipped: failures.map((item) => ({ sourceQuote: String(item.input.sourceQuote || ""), error: item.result.error })) } : {}),
  };
}

async function ensureMemoryPartitions(principal: Principal): Promise<void> {
  await withPostgresClient(async (client) => {
    await client.query(`
      INSERT INTO memory_partitions (user_id, partition, description, readable_agents, writable_agents)
      VALUES ($1, 'core', 'profile facts', ARRAY['user','general','resume','evaluate','offer','interview','profile'], ARRAY['user','profile','interview','general']),
             ($1, 'private', 'sensitive personal facts', ARRAY['user','profile'], ARRAY['user','profile'])
      ON CONFLICT (user_id, partition) DO NOTHING
    `, [principal.userId]);
  });
}

async function promoteFacts(
  principal: Principal,
  conversationId: number,
  facts: ProfileFactRecord[],
  operationKey: string,
): Promise<number[]> {
  if (!facts.length) return [];
  await ensureMemoryPartitions(principal);
  const factIds: number[] = [];
  for (const fact of facts) {
    // recordFact 的 episode 回执按“一个 episode 一条事实”校验；每条事实独立成 episode。
    const episodeId = await recordEpisode(principal as never, {
      sourceType: "profile_fact",
      sourceId: `${conversationId}:${operationKey}:${fact.id}`,
      content: {
        conversationId,
        fact: { key: fact.key, statement: fact.statement, sourceQuote: fact.sourceQuote, sourceTurnId: fact.sourceTurnId },
      },
    });
    const recorded = await recordFact(principal as never, {
      partition: "private",
      subject: "self",
      predicate: fact.key,
      object: {
        kind: fact.kind,
        detail: fact.detail,
        level: fact.level,
        statement: fact.statement,
        sourceQuote: fact.sourceQuote,
        sourceTurnId: fact.sourceTurnId,
      },
      canonicalText: fact.statement,
      confidence: 0.9,
      importance: fact.kind === "constraint" ? 0.9 : fact.kind === "skill" ? 0.75 : 0.5,
    }, { episodeId, agentId: "profile", useLlmDecision: false });
    for (const item of recorded) factIds.push(item.factId);
  }
  return Array.from(new Set(factIds));
}

function constraintValue(facts: ProfileFactRecord[], field: string): unknown {
  const fact = facts.find((item) => item.kind === "constraint" && item.detail.field === field);
  return fact?.detail.value;
}

async function invalidateLedgerFacts(principal: Principal, keys: string[]): Promise<void> {
  if (!keys.length) return;
  await withPostgresClient(async (client) => {
    await client.query(
      `UPDATE memory_facts SET invalid_at = NOW(), invalidation_reason = 'user_retracted'
       WHERE user_id = $1 AND predicate = ANY($2::text[]) AND invalid_at IS NULL`,
      [principal.userId, keys],
    );
  });
}

export async function materializeProfile(
  principal: Principal,
  facts: ProfileFactRecord[],
  direction: PositioningPreview | null,
  retractKeys: string[] = [],
  retractedFactIds: string[] = [],
  retractedFacts: ProfileFactRecord[] = [],
): Promise<{ readBackVerified: true; skills: ProfileSkill[]; changes: string[] }> {
  const repositories = getDataRepositories();
  const current = await repositories.profiles.get(principal.userId);
  const data = parseObject(current?.data_json);
  const goals = parseObject(current?.goals_json);
  const history = parseArray(current?.history_json);
  const skills = Array.isArray(data.skills) ? data.skills as ProfileSkill[] : [];
  const preferences = parseObject(data.preferences);
  const statedSkills = facts.map(factToSkill).filter((skill): skill is ProfileSkill => Boolean(skill));
  // 技能 key 常是 slug（skill:excel-pivot），不能直接当技能名用；以事实明细里的 name 为准。
  const retractedSkillNames = new Set([
    ...retractKeys.filter((key) => key.startsWith("skill:"))
      .map((key) => key.slice("skill:".length).toLowerCase()),
    ...retractedFacts.filter((fact) => fact.kind === "skill")
      .map((fact) => String(fact.detail.name || "").toLowerCase()).filter(Boolean),
  ]);
  const mergedSkills = sanitizeProfileSkills([
    ...skills.filter((skill) => !retractedSkillNames.has(skill.name.toLowerCase())
      && !statedSkills.some((stated) => stated.name.toLowerCase() === skill.name.toLowerCase())),
    ...statedSkills,
  ], true);
  const nextPreferences: Record<string, unknown> = { ...preferences };
  const city = constraintValue(facts, "city");
  const salaryMin = constraintValue(facts, "salary_min");
  const salaryMax = constraintValue(facts, "salary_max");
  const salaryPeriod = constraintValue(facts, "salary_period");
  const employmentType = constraintValue(facts, "employment_type");
  if (typeof city === "string" && city) nextPreferences.city = city;
  if (salaryMin !== undefined || salaryMax !== undefined) {
    const target = parseObject(preferences.salaryTarget);
    nextPreferences.salaryTarget = {
      min: salaryMin !== undefined ? Number(salaryMin) : Number(target.min) || 0,
      max: salaryMax !== undefined ? Number(salaryMax) : (target.max ?? null),
    };
  }
  if (salaryPeriod !== undefined) nextPreferences.salaryPeriod = String(salaryPeriod);
  if (employmentType !== undefined) nextPreferences.employmentType = String(employmentType);
  const sanitizedSkills = sanitizeProfileSkills(mergedSkills, true);
  // 全部撤回时也必须显式写空数组，不能沿用旧 skills。
  const nextData = { ...data, skills: sanitizedSkills, preferences: nextPreferences };

  const nextGoals: Record<string, unknown> = { ...goals };
  // 撤回必须同时从 goals.dealBreakers 移除，否则页面/Offer 引擎仍会读到已撤回的底线。
  const retractedDealBreakers = new Set(retractedFacts
    .filter((fact) => fact.kind === "constraint" && fact.detail.field === "deal_breaker")
    .map((fact) => String(fact.detail.value || "").trim())
    .filter(Boolean));
  if (retractedDealBreakers.size && Array.isArray(nextGoals.dealBreakers)) {
    nextGoals.dealBreakers = (nextGoals.dealBreakers as unknown[])
      .map((value) => String(value || "").trim())
      .filter((value) => value && !retractedDealBreakers.has(value));
  }
  // 用户明确写进“排除项”的词要按事实来源原句校验；"纯销售"/"纯取数" 这类
  // 三字词只凭值本身会被噪声过滤掉，但原句里有“排除项＝”就是明确约束。
  const dealBreakers = facts
    .filter((fact) => fact.kind === "constraint" && fact.detail.field === "deal_breaker")
    .map((fact) => normalizeDealBreaker(fact.detail.value, fact.sourceQuote))
    .filter((value): value is string => Boolean(value));
  if (dealBreakers.length) {
    // dealBreakers 已经按 sourceQuote 归一化；再次 sanitize 会丢掉“纯销售”这类
    // 没有职业关键词、但原句明确写了“排除项＝”的短词。
    // 必须从 nextGoals（已剔除本轮撤回项）继续合并；用原始 goals 会把刚撤回的
    // 当前薪资重新加回来。
    const merged = sanitizeDealBreakers(Array.isArray(nextGoals.dealBreakers) ? nextGoals.dealBreakers as unknown[] : []);
    for (const breaker of dealBreakers) {
      if (!merged.some((existing) => existing.includes(breaker) || breaker.includes(existing))) merged.push(breaker);
    }
    nextGoals.dealBreakers = merged;
  }
  if (city) nextGoals.city = city;
  if (salaryMin !== undefined) {
    const range = parseObject(goals.salaryRange);
    const minK = Math.round(Number(salaryMin) / 1000);
    const existingMax = Number(range.max) || 0;
    // 只有下限时不要把 max 填成 min（会显示 14K–14K）；0 表示“以上”。
    const maxK = salaryMax !== undefined
      ? Math.round(Number(salaryMax) / 1000)
      : existingMax > minK ? existingMax : 0;
    nextGoals.salaryRange = { min: minK, max: maxK };
  }
  const changes: string[] = [];
  for (const fact of facts) {
    if (fact.kind === "skill") changes.push(`技能：${String(fact.detail.name)}（${String(fact.detail.levelLabel || fact.detail.level || "")}）`);
    else if (fact.kind === "constraint") changes.push(`底线：${String(fact.detail.field)} ${String(fact.detail.value)}`);
    else changes.push(`${fact.statement}`);
  }
  if (direction) {
    const sourceEvidence = direction.factIds
      .map((id) => facts.find((fact) => fact.id === id))
      .filter((fact): fact is ProfileFactRecord => Boolean(fact))
      .map((fact) => ({
        evidenceId: fact.id,
        category: "user_stated" as const,
        topic: fact.key,
        claim: fact.statement,
        sourceQuote: fact.sourceQuote,
        sourceTurnId: fact.sourceTurnId,
      }));
    nextGoals.targetRoles = direction.targetRoles.map((role) => ({ role: role.role, level: role.level || "待验证" }));
    nextGoals.positioningSummary = direction.summary;
    nextGoals.positioningEvidence = sourceEvidence
      .filter((item) => !retractedFactIds.includes(item.evidenceId))
      .map((item) => `[用户陈述 ${item.evidenceId}] ${item.claim}`);
    nextGoals.positioningSourceEvidence = sourceEvidence.filter((item) => !retractedFactIds.includes(item.evidenceId));
    nextGoals.positioningScenario = direction.alternatives?.length
      ? `备选：${direction.alternatives.map((item) => item.role).join("；")}`
      : "";
    nextGoals.positioningMvp = (direction.unknowns || []).join("；");
    nextGoals.nextActions = direction.nextActions || [];
    nextGoals.positioningConfirmationHash = direction.hash;
    nextGoals.positioningFacts = direction.factIds.filter((id) => !retractedFactIds.includes(id));
    changes.push(`主方向：${(nextGoals.targetRoles as Array<{ role?: string }>)?.[0]?.role || ""}`);
  } else if (retractedFactIds.length) {
    // 撤回不改方向，只摘掉已撤回事实对应的定位证据，避免证据链里残留副本。
    const retractedIds = new Set(retractedFactIds);
    const existingEvidence = Array.isArray(goals.positioningSourceEvidence)
      ? goals.positioningSourceEvidence as Array<{ evidenceId?: unknown }> : [];
    nextGoals.positioningSourceEvidence = existingEvidence
      .filter((item) => !retractedIds.has(String(item.evidenceId)));
    nextGoals.positioningEvidence = (Array.isArray(goals.positioningEvidence) ? goals.positioningEvidence as unknown[] : [])
      .filter((item) => !retractedFactIds.some((id) => String(item).includes(id)));
    nextGoals.positioningFacts = (Array.isArray(goals.positioningFacts) ? goals.positioningFacts as unknown[] : [])
      .filter((id) => !retractedIds.has(String(id)));
  }
  const nextHistory = [...history, {
    timestamp: new Date().toISOString(),
    event: direction ? "阶段性职业定位假设" : "记录画像事实",
    changes,
  }];
  await repositories.profiles.upsert(
    principal.userId,
    JSON.stringify(nextData),
    JSON.stringify(nextHistory),
    JSON.stringify(nextGoals),
  );
  const readBack = await repositories.profiles.get(principal.userId);
  const readData = parseObject(readBack?.data_json);
  const readGoals = parseObject(readBack?.goals_json);
  const readHistory = parseArray(readBack?.history_json);
  const readSkills = Array.isArray(readData.skills) ? readData.skills as ProfileSkill[] : [];
  const verified = Boolean(readBack)
    && canonical(readData.skills ?? []) === canonical((nextData as Record<string, unknown>).skills ?? [])
    && canonical(readData.preferences ?? {}) === canonical((nextData as Record<string, unknown>).preferences ?? {})
    && (!direction || canonical(readGoals.targetRoles ?? []) === canonical(nextGoals.targetRoles ?? []))
    && canonical(readGoals.city ?? "") === canonical(nextGoals.city ?? "")
    && canonical(readGoals.salaryRange ?? {}) === canonical(nextGoals.salaryRange ?? {})
    && canonical(readGoals.dealBreakers ?? []) === canonical(nextGoals.dealBreakers ?? [])
    && canonical(readHistory.slice(-1)) === canonical(nextHistory.slice(-1))
    && statedSkills.every((stated) => readSkills.some((skill) => skill.name.toLowerCase() === stated.name.toLowerCase()));
  if (!verified) throw new ProfileFactError("画像写入后读回校验失败，已阻止成功提示", "permanent");
  return { readBackVerified: true, skills: readSkills, changes };
}

/**
 * 提取文本里的薪资数额并统一成“千/月”。同一笔钱可能写成 14K、14 千、14000，
 * 事实门必须把它们视为同一个数，否则用户存了“14000”就引用不了“14K”。
 */
export function salaryNumbersInK(text: string): number[] {
  const values: number[] = [];
  for (const match of text.matchAll(/(\d{1,6}(?:\.\d+)?)\s*([kK千万])?/g)) {
    const raw = Number(match[1]);
    if (!Number.isFinite(raw)) continue;
    const unit = match[2];
    if (unit === "万") values.push(Math.round(raw * 10));
    else if (unit === "k" || unit === "K" || unit === "千") values.push(Math.round(raw));
    else if (raw >= 2000 && raw <= 200000) {
      // 无单位的数字只在像金额时才换算；“2026 年 / 30 天 / 3 个月”不是薪资。
      const rest = text.slice((match.index || 0) + match[0].length);
      if (!/^\s*(?:年|月|日|岁|届|天|小时|分钟|秒|个|条|次|位|名)/.test(rest)) values.push(Math.round(raw / 1000));
    }
  }
  return values;
}

export async function savePositioningPreview(
  principal: Principal,
  input: { conversationId: number; direction: PositioningDirectionInput },
): Promise<{ preview: PositioningPreview; facts: ProfileFactRecord[] }> {
  const { turns, sceneStartTurnId } = await loadScene(principal, input.conversationId);
  if (!turns.length) throw new ProfileFactError("当前会话还没有可引用的用户原话");
  const draft = await readPositioningDraft(principal, input.conversationId);
  const active = activeDraftFacts(draft?.facts || []);
  // 定位草稿按会话保存，但事实账本是账号级的：换一个对话再请求定位时，草稿可能为空，
  // 而用户已经保存过足够的事实。这里回退到账本里仍然有效的事实，避免让用户重复录入。
  const synthesizedFromMemory: ProfileFactRecord[] = [];
  if (active.length < 3) {
    const memoryFacts = await listActiveMemoryFacts(principal.userId, "user").catch(() => []);
    const knownQuotes = new Set(active.map((fact) => normalizeQuote(fact.sourceQuote)));
    for (const fact of memoryFacts) {
      const quote = normalizeQuote(fact.canonicalText);
      if (!quote || knownQuotes.has(quote)) continue;
      knownQuotes.add(quote);
      synthesizedFromMemory.push({
        id: `memory-${fact.id}`,
        kind: fact.predicate.startsWith("skill:") ? "skill"
          : fact.predicate.startsWith("constraint:") ? "constraint"
            : fact.predicate.startsWith("experience") ? "experience"
              : fact.predicate.startsWith("education") ? "education"
                : fact.predicate.startsWith("interest") ? "interest" : "note",
        key: `memory:${fact.id}`,
        statement: fact.canonicalText,
        sourceQuote: fact.canonicalText,
        sourceTurnId: fact.sourceId || "memory",
        detail: { source: "memory_ledger", predicate: fact.predicate, subject: fact.subject },
        status: "active",
        recordedAt: fact.validAt,
      });
      active.push(synthesizedFromMemory[synthesizedFromMemory.length - 1]);
    }
  }
  if (active.length < 3) throw new ProfileFactError("定位至少需要 3 条已记录的用户事实，请先补充并记录事实");
  const resolveRefs = (refs: Array<{ key?: string; sourceQuote: string } | string> | undefined) => {
    const resolved: ProfileFactRecord[] = [];
    const unresolved: string[] = [];
    for (const rawRef of refs || []) {
      const ref = typeof rawRef === "string" ? { sourceQuote: rawRef } : rawRef;
      const quote = normalizeQuote(String(ref.sourceQuote || ""));
      // key 在 active facts 中唯一；只要 key 命中即可，quote 只用于消歧/兜底。
      const byKey = ref.key ? active.find((item) => item.key === ref.key) : undefined;
      const byQuote = quote
        ? active.find((item) => {
            const stored = normalizeQuote(item.sourceQuote).toLowerCase();
            const requested = quote.toLowerCase();
            return stored === requested || stored.includes(requested) || requested.includes(stored);
          })
        : undefined;
      const fact = byKey || byQuote;
      if (fact) {
        if (!resolved.some((item) => item.id === fact.id)) resolved.push(fact);
      } else {
        unresolved.push(ref.key || quote || "（空）");
      }
    }
    return { resolved, unresolved };
  };
  const targetRoles = input.direction.targetRoles.map((role) => {
    const { resolved: refs, unresolved } = resolveRefs(role.factRefs);
    if (!refs.length) {
      throw new ProfileFactError(
        `主方向“${role.role}”缺少来源事实，请引用 factRefs${unresolved.length ? `；未匹配：${unresolved.join("、")}` : ""}`,
      );
    }
    return { role: role.role.trim(), level: role.level || "待验证", factIds: refs.map((fact) => fact.id) };
  }).filter((role) => role.role);
  if (!targetRoles.length) throw new ProfileFactError("至少需要一个主方向");
  const alternatives = (input.direction.alternatives || []).map((role) => ({
    role: role.role.trim(), reason: role.reason || "", factIds: resolveRefs(role.factRefs).resolved.map((fact) => fact.id),
  })).filter((role) => role.role && role.factIds.length);
  const excluded = (input.direction.excluded || []).map((role) => ({
    role: role.role.trim(), reason: role.reason || "", factIds: resolveRefs(role.factRefs).resolved.map((fact) => fact.id),
  })).filter((role) => role.role);
  const summary = input.direction.summary.trim();
  if (!summary) throw new ProfileFactError("定位摘要不能为空");
  // 确定性事实门：定位文本里的薪资数字必须能在用户原话/已记录事实中找到，不能编市场行情。
  const claimText = [summary, ...targetRoles.map((role) => `${role.role} ${role.level}`), ...alternatives.map((role) => `${role.role} ${role.reason}`),
    ...excluded.map((role) => `${role.role} ${role.reason}`), ...(input.direction.unknowns || []), ...(input.direction.nextActions || [])].join(" ");
  const salaryNumbers = salaryNumbersInK;
  const factNumbers = new Set(active.flatMap((fact) => salaryNumbers(`${fact.sourceQuote} ${JSON.stringify(fact.detail)}`)));
  const unsupported = salaryNumbers(claimText).filter((value) => !factNumbers.has(value));
  if (unsupported.length) {
    throw new ProfileFactError(`定位草稿包含未经用户事实支持的薪资数字（${unsupported.join("、")}K），请删除或先记录对应薪资事实`);
  }
  const factIds = Array.from(new Set([...targetRoles, ...alternatives, ...excluded].flatMap((role) => role.factIds)));
  if (factIds.length < 3) throw new ProfileFactError("定位至少需要引用 3 条来源事实");
  const preview: PositioningPreview = {
    summary,
    targetRoles,
    alternatives,
    excluded,
    unknowns: (input.direction.unknowns || []).map((item) => String(item).trim()).filter(Boolean),
    nextActions: (input.direction.nextActions || []).map((item) => String(item).trim()).filter(Boolean),
    hash: "",
    factIds,
    createdAt: new Date().toISOString(),
  };
  preview.hash = digest({ summary, targetRoles, alternatives, excluded, unknowns: preview.unknowns, nextActions: preview.nextActions, factIds });
  await updateDraft(principal, input.conversationId, (current) => ({
    version: 1,
    sceneStartTurnId: current?.sceneStartTurnId || sceneStartTurnId,
    facts: [...(current?.facts || []), ...synthesizedFromMemory],
    preview,
    committedHash: current?.committedHash,
    updatedAt: new Date().toISOString(),
  }));
  return { preview, facts: active.filter((fact) => factIds.includes(fact.id)) };
}

export async function commitPositioning(
  principal: Principal,
  input: { conversationId: number; draftHash: string },
): Promise<{ role: string; preview: PositioningPreview; factIds: number[]; readBackVerified: true }> {
  const draft = await readPositioningDraft(principal, input.conversationId);
  const preview = draft?.preview;
  if (!preview || preview.hash !== input.draftHash) {
    throw new ProfileFactError("定位草稿不存在或已变更，请重新预览后再保存", "need_user_input");
  }
  if (draft.committedHash === preview.hash) {
    return { role: preview.targetRoles[0]?.role || "", preview, factIds: [], readBackVerified: true };
  }
  const active = activeDraftFacts(draft.facts);
  const factIds = await promoteFacts(principal, input.conversationId, active, `positioning:${preview.hash}`);
  await upsertProfileBlock(principal as never, {
    topic: "career",
    subTopic: "positioning",
    value: {
      summary: preview.summary,
      targetRoles: preview.targetRoles,
      alternatives: preview.alternatives,
      excluded: preview.excluded,
      unknowns: preview.unknowns,
      nextActions: preview.nextActions,
      provenanceCategory: "hypothesis",
      confirmationHash: preview.hash,
    },
    label: "职业定位假设",
    confidence: 0.7,
    source: "profile_positioning",
    agentId: "profile",
    factIds,
  });
  const materialized = await materializeProfile(principal, active, preview);
  await updateDraft(principal, input.conversationId, (current) => ({
    version: 1,
    sceneStartTurnId: current?.sceneStartTurnId,
    facts: current?.facts || [],
    preview: current?.preview,
    committedHash: preview.hash,
    updatedAt: new Date().toISOString(),
  }));
  return {
    role: preview.targetRoles[0]?.role || "",
    preview,
    factIds,
    readBackVerified: materialized.readBackVerified,
  };
}
