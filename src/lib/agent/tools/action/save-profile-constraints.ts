/**
 * save_profile_constraints（C23 / 4.5）：用户明确要求“把底线保存到画像”时，
 * 把城市、薪资下限/周期、雇佣形式与排除项作为事实写入账本并读回。
 *
 * 这是 save_profile_facts 的确定性适配器：解析仍由服务端完成，写入只走事实账本。
 */
import type { ToolDefinition, ToolResult, ToolExecutionContext } from "../types";
import { extractJobDiscoveryConditions, keywordList } from "@/lib/job-discovery-criteria";
import { deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import { loadProfileSignalCaptureContext } from "@/lib/server/profile-signal-capture-context";
import { withAgentPersonalWrite } from "@/lib/server/agent-capture-scope";
import { ProfileFactError, recordProfileFacts } from "@/lib/server/profile-fact-service";
import type { ProfileFactInput } from "@/lib/agent/profile-facts";

function parseSalaryFloor(text: string): number | null {
  const match = text.match(/(?:底线|最低|不低于|至少|不少于)\s*(?:月薪|年薪|薪资)?\s*(\d+(?:\.\d+)?)\s*([kK千万])?/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === "万" ? 10_000 : unit === "千" || /k/i.test(unit || "") ? 1_000 : 1;
  const value = Math.round(amount * multiplier);
  return Number.isFinite(value) && value > 0 ? value : null;
}

interface ParsedConstraints {
  city?: string;
  salaryMin?: number | null;
  salaryPeriod?: "month" | "year";
  employmentType?: string;
  excluded: string[];
}

/**
 * N-04：从纠正句里抽出要撤回的排除项，例如
 * “撤回误记的排除项‘当前薪资’”。没有明确指向排除项时不处理，避免误删。
 */
function extractRetractedDealBreakers(text: string): string[] {
  const values = new Set<string>();
  const sentences = text.split(/[。；;\n]/).filter((sentence) => (
    /(撤回|撤销|作废|删除|去掉)/.test(sentence) && /(排除项|排除条件|底线)/.test(sentence)
  ));
  for (const sentence of sentences) {
    for (const match of sentence.matchAll(/[“"'「『]([^”"'」』]+)[”"'」』]/g)) {
      if (match[1].trim()) values.add(match[1].trim());
    }
    const plain = sentence.match(/(?:排除项|排除条件)\s*(?:[“"'「『][^”"'」』]+[”"'」』]|([^\s，,。；;]+))/);
    if (plain?.[1]?.trim()) values.add(plain[1].trim());
  }
  return Array.from(values);
}

function parseConstraints(text: string): ParsedConstraints {
  const conditions = extractJobDiscoveryConditions(text);
  const excluded = keywordList(conditions.excludeKeywords)
    .flatMap((entry) => entry.split(/[/／|、]/))
    .map((entry) => entry.replace(/^(?:排除)?项\s*(?:是|[=:：])\s*/, "").trim())
    .filter(Boolean);
  const employmentForm = conditions.employmentForm;
  // Only emit an employment fact when the user actually named that form. "外包/劳务派遣"
  // are exclusions, not evidence for "合同制"; mapping them to contract would demand a
  // literal "合同制" that the user never said.
  const employmentType = employmentForm === "full_time" && /(全职|正职|full[\s-]?time)/i.test(text) ? "全职"
    : employmentForm === "contract" && /(合同制|合同工)/.test(text) ? "合同制"
      : employmentForm === "intern" && /(实习)/.test(text) ? "实习" : "";
  const period = conditions.salary?.period;
  return {
    city: conditions.location?.trim() || undefined,
    salaryMin: conditions.salary?.min ?? parseSalaryFloor(text),
    salaryPeriod: period === "year" ? "year" : period === "month" ? "month" : undefined,
    employmentType: employmentType || undefined,
    excluded,
  };
}

function toFacts(parsed: ParsedConstraints, sourceQuote: string): ProfileFactInput[] {
  const facts: ProfileFactInput[] = [];
  if (parsed.city) {
    facts.push({ kind: "constraint", sourceQuote, detail: { field: "city", value: parsed.city } });
  }
  if (parsed.salaryMin !== null && parsed.salaryMin !== undefined) {
    facts.push({
      kind: "constraint", sourceQuote,
      detail: { field: "salary_min", value: parsed.salaryMin, period: parsed.salaryPeriod || "month", currency: "CNY" },
    });
  }
  if (parsed.employmentType) {
    facts.push({ kind: "constraint", sourceQuote, detail: { field: "employment_type", value: parsed.employmentType } });
  }
  for (const item of parsed.excluded) {
    facts.push({ kind: "constraint", sourceQuote, detail: { field: "deal_breaker", value: item } });
  }
  return facts;
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) {
    return { success: false, data: null, error: "保存画像须由 Worker 使用当前会话执行", errorCategory: "policy_denied", recoverable: false };
  }
  if (!context.conversationId) {
    return { success: false, data: null, error: "请提供当前定位来源会话", errorCategory: "need_user_input", recoverable: false };
  }
  const requestId = context.captureRequestId || context.requestId;
  if (!requestId) {
    return { success: false, data: null, error: "缺少当前输入标识，无法核对原文", errorCategory: "need_user_input", recoverable: false };
  }
  const loaded = await loadProfileSignalCaptureContext(
    context.principal.userId, context.conversationId, context.runId, requestId,
  ).catch(() => null);
  // sourceQuote 必须能回到本轮用户原话。模型偶尔会把工具入参改写成自己的概述，
  // 导致“雇佣形式=全职”这类显式赋值被改写后无法核对；优先使用真实输入。
  const provided = typeof params.text === "string" && params.text.trim() ? params.text.trim() : "";
  const actual = loaded?.content?.trim() || "";
  const currentText = provided && (!actual || actual.includes(provided)) ? provided : actual || provided;
  const constraints = deriveIntentConstraints(currentText);
  if (!constraints.profileFieldWriteBans?.length && constraints.noProfileWrite) {
    return {
      success: false, data: null,
      error: "本轮用户明确要求不要写入画像；请只做读取和说明，不要保存任何内容。",
      errorCategory: "policy_denied", recoverable: false,
    };
  }
  if (!currentText.trim()) {
    return { success: false, data: null, error: "没有找到包含求职底线的当前用户原文", errorCategory: "need_user_input", recoverable: false };
  }
  // N-04：撤回误记的排除项必须真的删除，不能再从上一轮原文里把它重新加回来。
  const retractedBreakers = extractRetractedDealBreakers(currentText);
  if (retractedBreakers.length) {
    const denied: ToolResult = {
      success: false, data: null,
      error: "当前会话不允许写入画像，未删除任何内容",
      errorCategory: "policy_denied", recoverable: false,
    };
    try {
      const result = await withAgentPersonalWrite(
        context.principal.userId,
        "profile",
        () => recordProfileFacts(context.principal, {
          conversationId: context.conversationId!,
          facts: [],
          retractDetails: retractedBreakers.map((value) => ({ field: "deal_breaker", value })),
          scope: "profile",
        }),
        () => null,
      );
      if (!result) return denied;
      const retracted = result.retracted;
      const summary = retracted.length
        ? `已撤回排除项：${retractedBreakers.join("、")}；没有新增排除项。`
        : `没有找到要撤回的排除项：${retractedBreakers.join("、")}；未改动其他底线。`;
      return {
        success: true,
        data: { done: true, readBackVerified: true, summary, retracted, retractedValues: retractedBreakers },
        llmSummary: summary,
        uiPayload: { type: "profile_constraints_saved", readBackVerified: true, retracted, summary },
      };
    } catch (error) {
      return {
        success: false, data: null,
        error: error instanceof Error ? error.message : String(error),
        errorCategory: error instanceof ProfileFactError ? error.category : "permanent",
        recoverable: error instanceof ProfileFactError && error.category === "need_user_input",
      };
    }
  }
  let sourceQuote = currentText.trim();
  // “撤销/撤回刚才误记的某条”是纠错指令，不是新的排除项；引号里的旧词也不能当条件。
  const conditionText = currentText
    .replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|`[^`]*`/g, "")
    .split(/[。；;\n]/)
    .filter((sentence) => !/(撤回|撤销|删除|去掉|误记|作废)/.test(sentence))
    .join("。");
  let parsed = parseConstraints(conditionText);
  let facts = toFacts(parsed, sourceQuote);
  if (!facts.length && loaded) {
    // “确认保存”本身不含条件：复用最近一次明确陈述的原文与条件。
    for (const prior of [...loaded.priorUserContent].reverse()) {
      const candidateParsed = parseConstraints(prior);
      const candidate = toFacts(candidateParsed, prior.trim());
      if (candidate.length) {
        facts = candidate;
        parsed = candidateParsed;
        sourceQuote = prior.trim();
        break;
      }
    }
  }
  if (!facts.length) {
    return {
      success: false, data: null,
      error: "没有识别到城市/薪资/工作制/排除项；技能、学历、经历等个人事实请用 save_profile_facts 按用户原话记录。",
      errorCategory: "need_user_input", recoverable: false,
    };
  }
  try {
    const denied: ToolResult = {
      success: false, data: null,
      error: "当前会话不允许写入画像，未保存任何内容",
      errorCategory: "policy_denied", recoverable: false,
    };
    const result = await withAgentPersonalWrite(
      context.principal.userId,
      "profile",
      () => recordProfileFacts(context.principal, {
        conversationId: context.conversationId!,
        facts,
        scope: "profile",
      }),
      () => null,
    );
    if (!result) return denied;
    const saved = result.facts;
    const summary = `已记录求职底线：${saved.map((fact) => fact.statement).join("；")}。`;
    return {
      success: true,
      data: {
        done: true,
        readBackVerified: true,
        summary,
        constraints: {
          city: parsed.city,
          salaryMin: parsed.salaryMin,
          salaryPeriod: parsed.salaryPeriod,
          employmentType: parsed.employmentType,
          excluded: parsed.excluded,
        },
        facts: saved.map((fact) => ({ id: fact.id, key: fact.key, statement: fact.statement, sourceQuote: fact.sourceQuote })),
      },
      llmSummary: summary,
      uiPayload: {
        type: "profile_constraints_saved",
        readBackVerified: true,
        facts: saved.map((fact) => ({ id: fact.id, key: fact.key, statement: fact.statement, sourceQuote: fact.sourceQuote })),
        summary,
      },
    };
  } catch (error) {
    const profileError = error instanceof ProfileFactError ? error : null;
    return {
      success: false, data: null,
      error: error instanceof Error ? error.message : String(error),
      errorCategory: profileError?.category || "permanent",
      recoverable: profileError?.category === "need_user_input",
    };
  }
}

export const saveProfileConstraints: ToolDefinition = {
  name: "save_profile_constraints",
  outcome: {
    terminal: true,
    terminalResponse: (result: ToolResult) => (result.data as { summary?: string } | null)?.summary,
  },
  description: "把用户明确陈述的求职底线（城市、薪资下限与周期、雇佣形式、排除项）写入画像并读回。用户说“保存到画像/记住我的底线”时调用。",
  parameters: {
    text: { type: "string", required: false, description: "用户原文；省略时使用当前会话的已接收输入" },
  },
  category: "action",
  handler,
  formatResult: (result: ToolResult) => result.success
    ? String((result.data as { summary?: string } | null)?.summary || "求职底线已保存并读回。")
    : `保存求职底线失败: ${result.error}`,
};
