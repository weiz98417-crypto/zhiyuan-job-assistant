/**
 * save_profile_facts：把用户刚刚陈述（或明确要求记录）的个人事实写入事实账本。
 *
 * - scope=session：只写当前会话的定位草稿，随时可被用户更正/撤回，不落画像；
 * - scope=profile：用户明确要求“记录到画像”时，直接写入 memory_facts 并物化画像，独立读回。
 *
 * 运行时按用户原话逐字核对 sourceQuote；技能等级若高于原话证据会被拒绝。
 */
import type { ToolDefinition, ToolResult, ToolExecutionContext } from "../types";
import { hasProfileWriteIntent } from "@/lib/agent/write-intent";
import { permitsProfileFactRetraction, permitsProfileSignalCapture, resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";
import { loadProfileSignalCaptureContext } from "@/lib/server/profile-signal-capture-context";
import { withAgentPersonalWrite } from "@/lib/server/agent-capture-scope";
import { ProfileFactError, recordProfileFacts, type ProfileFactScope } from "@/lib/server/profile-fact-service";
import { inferFactKind, type ProfileFactInput } from "@/lib/agent/profile-facts";

function parseFacts(value: unknown): ProfileFactInput[] {
  if (Array.isArray(value)) return value as ProfileFactInput[];
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed as ProfileFactInput[] : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function failure(error: unknown): ToolResult {
  const profileError = error instanceof ProfileFactError ? error : null;
  const message = error instanceof Error ? error.message : String(error);
  return {
    success: false,
    data: null,
    error: message,
    errorCategory: profileError?.category || "permanent",
    recoverable: profileError?.category === "need_user_input",
  };
}

const CURRENT_SALARY_TEXT = /(?:当前|目前|现在|现有|眼下)(?:的)?(?:薪资|薪水|月薪|年薪|工资|收入|待遇)|\d{1,3}(?:\.\d)?\s*[kK]\s*[×xX*]\s*\d{1,2}\s*薪/;

function factMatchesFieldBan(fact: ProfileFactInput, bans: readonly string[]): string | null {
  if (!bans.length) return null;
  const kind = inferFactKind(fact);
  const detail = fact.detail && typeof fact.detail === "object" ? fact.detail : {};
  const text = [fact.key, fact.statement, fact.sourceQuote, fact.value, detail.value]
    .map((value) => typeof value === "string" ? value : "").join(" ");
  const constraintField = fact.kind === "constraint" || fact.kind === "底线" ? String(detail.field || "") : "";
  for (const ban of bans) {
    if (ban === "current_salary" && CURRENT_SALARY_TEXT.test(text)) return ban;
    if (ban === "salary" && (constraintField.startsWith("salary") || /(?:薪资|月薪|年薪|工资|收入)/.test(text))) return ban;
    if (ban === "city" && (constraintField === "city" || /(?:城市|地点|所在地)/.test(text))) return ban;
    if (ban === "skills" && kind === "skill") return ban;
    if (ban === "education" && kind === "education") return ban;
    if (ban === "experience" && kind === "experience") return ban;
    if (ban === "interests" && kind === "interest") return ban;
    if (ban === "projects" && kind === "achievement" && /(?:项目)/.test(text)) return ban;
    if (ban === "deal_breakers" && constraintField === "deal_breaker") return ban;
    if (ban === "age" && /(?:年龄|\d{2}\s*岁)/.test(text)) return ban;
  }
  return null;
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.conversationId) {
    return {
      success: false, data: null, error: "请提供当前定位来源会话",
      errorCategory: "need_user_input", recoverable: true,
    };
  }
  let scope: ProfileFactScope = params.scope === "profile" ? "profile" : "session";
  let downgradedFromProfile = false;
  const requestedFacts = parseFacts(params.facts);
  const retractKeys = parseKeys(params.retractKeys);
  const retractKinds = parseKeys(params.retractKinds);
  if (!requestedFacts.length && !retractKeys.length && !retractKinds.length && scope !== "profile") {
    return { success: false, data: null, error: "没有收到可记录的事实", errorCategory: "need_user_input", recoverable: true };
  }
  const requestId = context.captureRequestId || context.requestId;
  const capture = requestId
    ? await loadProfileSignalCaptureContext(context.principal.userId, context.conversationId, context.runId, requestId).catch(() => null)
    : null;
  const retracting = retractKeys.length > 0 || retractKinds.length > 0;
  // 撤回不是新增采集：只用于本次会话的写禁令不应吞掉用户明确要求的撤回。
  if (requestedFacts.length && capture && !permitsProfileSignalCapture(capture.content, capture.priorUserContent)) {
    return {
      success: false, data: null,
      error: "当前会话明确要求不要保存，未写入任何事实",
      errorCategory: "policy_denied", recoverable: false,
    };
  }
  // Field-scoped bans ("当前薪资不要写进画像") withhold only the named fields; the
  // rest of the turn's facts are still written and read back.
  const fieldWriteBans = capture
    ? resolveProfileSignalCapturePolicy(capture.content, capture.priorUserContent).fieldWriteBans
    : [];
  const skippedFields: string[] = [];
  const facts = requestedFacts.filter((fact) => {
    const banned = factMatchesFieldBan(fact, fieldWriteBans);
    if (banned) skippedFields.push(banned);
    return !banned;
  });
  if (requestedFacts.length > 0 && facts.length === 0 && skippedFields.length > 0) {
    const unique = Array.from(new Set(skippedFields));
    const summary = `已按你的要求跳过不写入画像的字段：${unique.join("、")}。其他事实没有可写入的条目。`;
    return {
      success: true,
      data: { done: true, readBackVerified: true, scope, profileWritten: false, facts: [], retracted: [], skippedFields: unique, summary },
      llmSummary: summary,
      uiPayload: { type: "profile_facts_recorded", scope, profileWritten: false, readBackVerified: true, facts: [], retracted: [], skippedFields: unique, summary },
    };
  }
  const retractionPermitted = Boolean(capture && permitsProfileFactRetraction(capture.content, capture.priorUserContent));
  if (scope === "profile" && retracting && !retractionPermitted) {
    return {
      success: false, data: null,
      error: "用户本轮没有明确要求撤回长期事实，未删除任何内容",
      errorCategory: "policy_denied", recoverable: false,
    };
  }
  if (scope === "profile") {
    const authorized = retracting && !facts.length
      ? retractionPermitted
      : Boolean(capture && hasProfileWriteIntent(capture.content));
    if (!authorized) {
      if (!facts.length) {
        return {
          success: false, data: null,
          error: "用户本轮没有明确要求保存到画像；会话内事实请先用 scope=session 记录",
          errorCategory: "need_user_input", recoverable: true,
        };
      }
      // 模型误用 scope=profile 但用户只是在本轮陈述事实：降级为会话草稿，
      // 不把整轮信息丢掉，也不越过“长期保存需明确授权”的门槛。
      scope = "session";
      downgradedFromProfile = true;
    }
    const denied: ToolResult = {
      success: false, data: null,
      error: "当前会话不允许写入画像，未保存任何内容",
      errorCategory: "policy_denied", recoverable: false,
    };
    try {
      const outcome = await withAgentPersonalWrite(
        context.principal.userId,
        retracting ? "profile_retract" : "profile",
        () => recordProfileFacts(context.principal, {
          conversationId: context.conversationId!, facts, retractKeys, retractKinds, scope,
        }),
        () => null,
      );
      if (!outcome) return denied;
      return success(outcome, scope, skippedFields, downgradedFromProfile, retracting);
    } catch (error) {
      return failure(error);
    }
  }
  try {
    const outcome = await recordProfileFacts(context.principal, {
      conversationId: context.conversationId, facts, retractKeys, retractKinds, scope,
    });
    return success(outcome, scope, skippedFields, downgradedFromProfile, retracting);
  } catch (error) {
    return failure(error);
  }
}

function success(
  outcome: Awaited<ReturnType<typeof recordProfileFacts>>,
  scope: ProfileFactScope,
  skippedFields: string[] = [],
  downgradedFromProfile = false,
  retractionRequested = false,
): ToolResult {
  const active = outcome.facts;
  const skipped = Array.from(new Set(skippedFields));
  const skippedFacts = outcome.skipped || [];
  const baseSummary = outcome.retracted?.length
    ? `${scope === "profile" ? "已从长期画像撤回" : "已从会话草稿撤回"}：${outcome.retracted.join("、")}`
    : active.length
      ? `${scope === "profile" ? "已保存到画像" : "已记录到本次定位草稿"}：${active.map((fact) => `${fact.statement}（key=${fact.key}）`).join("；")}`
      : retractionRequested
        ? "没有找到要撤回的画像事实，未改动任何内容"
        : "已按用户要求撤回事实";
  const summary = [
    downgradedFromProfile ? `本轮没有明确要求长期保存，${baseSummary}` : baseSummary,
    skipped.length ? `按你的要求未写入：${skipped.join("、")}` : "",
    skippedFacts.length ? `另有 ${skippedFacts.length} 条未写入：${skippedFacts.map((item) => item.error).join("；")}` : "",
  ].filter(Boolean).join("。");
  const payloadFacts = active.map((fact) => ({
    id: fact.id,
    key: fact.key,
    kind: fact.kind,
    statement: fact.statement,
    sourceQuote: fact.sourceQuote,
    sourceTurnId: fact.sourceTurnId,
    level: fact.level,
    levelLabel: fact.detail.levelLabel,
  }));
  return {
    success: true,
    data: {
      done: true,
      readBackVerified: true,
      scope,
      profileWritten: outcome.profileWritten,
      downgradedFromProfile,
      facts: payloadFacts,
      retracted: outcome.retracted,
      skippedFields: skipped,
      skippedFacts,
      summary,
    },
    llmSummary: summary,
    uiPayload: {
      type: "profile_facts_recorded",
      scope,
      profileWritten: outcome.profileWritten,
      readBackVerified: true,
      facts: payloadFacts,
      retracted: outcome.retracted,
      skippedFields: skipped,
      skippedFacts,
      summary,
    },
  };
}

export const saveProfileFacts: ToolDefinition = {
  name: "save_profile_facts",
  description: [
    "记录用户刚刚陈述的个人事实（技能、学历、经历、优势、兴趣、求职底线）。",
    "每条事实必须给出用户原话 sourceQuote，不能改写；技能等级必须按原话，不得升级。",
    "scope=session 只记录到本次定位草稿；用户明确说“保存到画像/记录到画像”时才用 scope=profile。",
    "更正或撤回旧事实时，用相同 key 重新记录，或把 key 放进 retractKeys/retractKinds；撤回长期事实时 scope 用 profile。",
  ].join(""),
  parameters: {
    facts: {
      type: "array", required: false,
      description: "事实数组；每项 {kind, key?, statement?, sourceQuote, sourceTurnId?, detail}。kind=skill 时 detail 需要 name+level(none/learning/aware/practiced/proficient)；constraint 需要 field+value。",
    },
    retractKeys: {
      type: "array", required: false,
      description: "要撤回的事实 key 列表，例如 skill:python。",
    },
    retractKinds: {
      type: "array", required: false,
      description: "按类型撤回长期事实，例如 [\"skill\",\"experience\",\"achievement\",\"interest\"]；用户说“只保留方向和底线、其余只用于本次会话/撤回”时使用。",
    },
    scope: {
      type: "string", required: false,
      description: "session（默认，仅本次定位草稿）或 profile（用户明确要求保存到画像）。",
    },
  },
  category: "action",
  handler,
  formatResult: (result: ToolResult) => result.success
    ? String((result.data as { summary?: string } | null)?.summary || "事实已记录并读回。")
    : `记录事实失败: ${result.error}`,
};
