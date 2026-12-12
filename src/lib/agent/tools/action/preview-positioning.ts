/**
 * preview_positioning：把当前事实账本收敛成一份可审阅的定位草稿（不写画像）。
 * 返回 draftHash；模型随后调用 save_profile{draftHash}，由审批门完成保存。
 */
import type { ToolDefinition, ToolResult, ToolExecutionContext } from "../types";
import { readPositioningDraft, ProfileFactError, savePositioningPreview, type PositioningDirectionInput } from "@/lib/server/profile-fact-service";
import { activeDraftFacts, type ProfileFactRecord } from "@/lib/agent/profile-facts";

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return (value as T) ?? fallback;
}

function failure(error: unknown): ToolResult {
  const profileError = error instanceof ProfileFactError ? error : null;
  return {
    success: false,
    data: null,
    error: error instanceof Error ? error.message : String(error),
    errorCategory: profileError?.category || "permanent",
    recoverable: profileError?.category === "need_user_input",
  };
}

function factPayload(fact: ProfileFactRecord) {
  return {
    id: fact.id,
    key: fact.key,
    kind: fact.kind,
    statement: fact.statement,
    sourceQuote: fact.sourceQuote,
    level: fact.level,
    levelLabel: String(fact.detail.levelLabel || ""),
  };
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context?.conversationId) {
    return { success: false, data: null, error: "请提供当前定位来源会话", errorCategory: "need_user_input", recoverable: true };
  }
  const direction: PositioningDirectionInput = {
    summary: String(params.summary || "").trim(),
    targetRoles: parseJson<PositioningDirectionInput["targetRoles"]>(params.targetRoles, []),
    alternatives: parseJson<PositioningDirectionInput["alternatives"]>(params.alternatives, []),
    excluded: parseJson<PositioningDirectionInput["excluded"]>(params.excluded, []),
    unknowns: parseJson<string[]>(params.unknowns, []),
    nextActions: parseJson<string[]>(params.nextActions, []),
  };
  try {
    const { preview, facts } = await savePositioningPreview(context.principal, {
      conversationId: context.conversationId,
      direction,
    });
    const summary = `定位草稿已生成：${preview.targetRoles.map((role) => role.role).join("；")}。确认后调用 save_profile 保存。`;
    return {
      success: true,
      data: {
        done: true,
        draftHash: preview.hash,
        preview,
        facts: facts.map(factPayload),
        summary,
      },
      llmSummary: `${summary} draftHash=${preview.hash}`,
      uiPayload: {
        type: "positioning_preview",
        draftHash: preview.hash,
        summary: preview.summary,
        targetRoles: preview.targetRoles,
        alternatives: preview.alternatives,
        excluded: preview.excluded,
        unknowns: preview.unknowns,
        nextActions: preview.nextActions,
        facts: facts.map(factPayload),
      },
    };
  } catch (error) {
    const result = failure(error);
    // A failed source reference is recoverable only if the model can see the real
    // keys/quotes. Always return the active draft facts as candidates instead of a dead end.
    if (context?.conversationId) {
      const draft = await readPositioningDraft(context.principal, context.conversationId).catch(() => null);
      const refs = draft ? activeDraftFacts(draft.facts).map((fact) => ({
        id: fact.id, key: fact.key, sourceQuote: fact.sourceQuote, statement: fact.statement,
      })) : [];
      result.data = {
        availableRefs: refs,
        nextAction: "save_profile_facts",
        hint: refs.length
          ? "用 availableRefs 里的 key 重试；如果这条事实还没保存，先调用 save_profile_facts。"
          : "当前定位草稿没有可用事实；先调用 save_profile_facts 记录事实，再重试 preview_positioning。",
      };
      result.llmSummary = `${result.error}；当前可用事实引用（key / 原话）：${refs.length
        ? refs.slice(0, 20).map((ref) => `${ref.key} / ${ref.sourceQuote}`).join("；")
        : "（无）"}。请从可用 key 选择，或先保存缺失事实。`;
    }
    return result;
  }
}

export const previewPositioning: ToolDefinition = {
  name: "preview_positioning",
  description: [
    "基于已记录的用户事实生成可审阅的职业定位草稿（主方向、备选、排除、未知、下一步），不写画像。",
    "每个方向必须用 factRefs 引用已记录事实（key+sourceQuote）；至少引用 3 条。",
    "调用成功后把 draftHash 原样传给 save_profile。",
  ].join(""),
  parameters: {
    summary: { type: "string", required: true, description: "一句话定位摘要，只能基于已记录事实。" },
    targetRoles: {
      type: "array", required: true,
      description: "[{role, level?, factRefs:[{key, sourceQuote}]}]；每个主方向至少一条来源事实。",
    },
    alternatives: { type: "array", required: false, description: "[{role, reason?, factRefs}]" },
    excluded: { type: "array", required: false, description: "[{role, reason?, factRefs}]" },
    unknowns: { type: "array", required: false, description: "还需要验证的假设，字符串数组" },
    nextActions: { type: "array", required: false, description: "未来 3 个月的阶段计划，字符串数组" },
  },
  category: "action",
  handler,
  formatResult: (result: ToolResult) => result.success
    ? String((result.data as { summary?: string } | null)?.summary || "定位草稿已生成。")
    : `生成定位草稿失败: ${result.error}`,
};
