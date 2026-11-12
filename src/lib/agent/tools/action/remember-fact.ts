/**
 * remember_fact 工具（票22 步骤8 / F23）：用户显式「请记住 X」时，把事实以候选态写入
 * memory_admission_candidates，用户在 /memory 确认后才生效——不启动 mine_profile 挖掘访谈。
 * 默认不生效、须用户确认，与全票原则一致。
 */
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { memoryContentHash } from "@/lib/memory/erasure";

interface RememberFactInput {
  partition: string;
  subject: string;
  predicate: string;
  canonicalText: string;
  object: Record<string, unknown>;
}

function parseFacts(value: unknown): RememberFactInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const raw = item as Record<string, unknown>;
    const subject = typeof raw.subject === "string" ? raw.subject.trim() : "";
    const predicate = typeof raw.predicate === "string" ? raw.predicate.trim() : "";
    const canonicalText = typeof raw.canonicalText === "string" ? raw.canonicalText.trim() : "";
    if (!subject || !predicate || !canonicalText) return [];
    const object = raw.object && typeof raw.object === "object" && !Array.isArray(raw.object)
      ? raw.object as Record<string, unknown> : { text: canonicalText };
    return [{ partition: "core", subject, predicate, canonicalText, object }];
  });
}

async function handler(
  params: Record<string, unknown>,
  executionContext?: ToolExecutionContext,
): Promise<ToolResult> {
  if (!executionContext) {
    return { success: false, data: null, error: "此工具需要登录会话（durable 路径）", errorCategory: "policy_denied", recoverable: false };
  }
  const quote = String(params.quote || "").trim();
  const facts = parseFacts(params.facts);
  if (!quote || !facts.length) {
    return { success: false, data: null, error: "请提供要记住的事实（subject/predicate/canonicalText）与用户『请记住』原文", errorCategory: "need_user_input", recoverable: true };
  }
  const { getDatabaseDriver, isPostgresConfigured } = await import("@/lib/postgres");
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) {
    return { success: true, data: { results: [], ledgerStatus: "skipped_postgres_only" }, llmSummary: "当前环境不支持记忆候选写入（仅 Postgres）" };
  }
  try {
    const { admitMemory } = await import("@/lib/memory/admission");
    const results: Array<{ canonicalText: string; outcome: string; candidateId?: number; reason?: string }> = [];
    for (const fact of facts) {
      const admitted = await admitMemory({
        userId: executionContext.principal.userId,
        agentId: "profile",
        kind: "remember_request",
        sourceType: "user_explicit_memory",
        sourceId: memoryContentHash(`${fact.canonicalText}\u0000${quote}`).slice(0, 64),
        fact: { ...fact, confidence: 0.9, importance: 0.7 },
        evidence: { quote, extractionMethod: "explicit_remember_request", directCurrentIntent: false },
      });
      results.push({
        canonicalText: fact.canonicalText,
        outcome: admitted.outcome,
        candidateId: admitted.candidate?.id,
        reason: admitted.reason,
      });
    }
    const pending = results.filter((item) => item.outcome === "candidate");
    const rejected = results.filter((item) => item.outcome === "rejected" || item.outcome === "clarify");
    return {
      success: true,
      data: { results, ledgerStatus: pending.length ? "pending_confirmation" : "not_written" },
      rawData: { results },
      llmSummary: pending.length
        ? `已写入 ${pending.length} 条待确认记忆候选，等你在记忆管理里确认后生效${rejected.length ? `；另有 ${rejected.length} 条因内容/来源限制未写成候选` : ""}。`
        : "当前采集限制下未创建记忆候选（可在记忆管理核对原因）。",
    };
  } catch (error) {
    return {
      success: false, data: null,
      error: `记忆候选写入失败: ${error instanceof Error ? error.message : "未知错误"}`,
      errorCategory: "transient", recoverable: true,
    };
  }
}

export const rememberFact: ToolDefinition = {
  name: "remember_fact",
  description: "用户显式要求『请记住 X』时，把事实以候选态写入长期记忆（memory_admission_candidates）；用户在 /memory 确认后才生效。不要为此启动 mine_profile 画像挖掘访谈。",
  parameters: {
    facts: {
      type: "array", required: true,
      description: "要记住的事实列表，每项：subject（主语，如『用户』）、predicate（如『expected_salary』『job_location』『excluded_work』）、canonicalText（完整事实句）、object（可选结构化字段）。",
    },
    quote: { type: "string", required: true, description: "用户『请记住』消息的完整原文（逐字），作为证据引用，不得改写。" },
  },
  category: "action",
  handler,
  formatResult: (result: ToolResult): string => {
    if (!result.success) return `记忆候选写入失败: ${result.error}`;
    const data = result.data as { results?: Array<{ canonicalText: string; outcome: string }>; ledgerStatus?: string } | null;
    if (!data?.results?.length) return "未创建记忆候选";
    return data.results.map((item) => `· ${item.canonicalText} → ${item.outcome === "candidate" ? "待确认候选" : item.outcome}`).join("\n");
  },
};
