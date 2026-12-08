import { assembleAgentMemoryContext } from "@/lib/agent/memory-context";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { fetchAgentMemoryContext } from "../memory-helpers";

interface RecentJD {
  id?: number;
  company?: string;
  role?: string;
  body?: string;
  reportId?: number;
  createdAt?: string;
}

function apiPath(path: string): string {
  return typeof window === "undefined" ? `http://localhost:3000${path}` : path;
}

function parseExplicitJdId(text?: string): number {
  if (!text) return NaN;
  const match = /\bJD\s*#\s*(\d+)\b/i.exec(text);
  return match ? Number(match[1]) : NaN;
}

function parseExplicitReportNum(text?: string): number {
  if (!text) return NaN;
  const match = /(?:报告|report)\s*#\s*(\d+)/i.exec(text);
  return match ? Number(match[1]) : NaN;
}

function matchJdByHints(jds: RecentJD[], hints: string[]): RecentJD | undefined {
  const haystack = hints.filter(Boolean).join("\n").toLowerCase();
  if (!haystack) return undefined;
  const scored = jds.map((item) => {
    const company = (item.company || "").trim().toLowerCase();
    const role = (item.role || "").trim().toLowerCase();
    let score = 0;
    if (company && company.length >= 2 && haystack.includes(company)) score += 3;
    else if (company) {
      const shortCompany = company.replace(/(?:有限公司|股份有限公司|集团|科技|杭州|北京|上海|深圳|广州)/g, "").trim();
      if (shortCompany.length >= 2 && haystack.includes(shortCompany)) score += 2;
    }
    if (role && role.length >= 2 && haystack.includes(role)) score += 1;
    return { item, score };
  }).filter((entry) => entry.score > 0);
  if (scored.length === 0) return undefined;
  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 1 || scored[0].score > scored[1].score) return scored[0].item;
  return undefined;
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  const targetText = context?.taskContract?.target || "";
  const explicitJdParam = Number(params.jdId || params.jd_id);
  const explicitReportParam = Number(params.reportNum || params.reportId);
  const jdId = Number.isFinite(explicitJdParam) && explicitJdParam > 0
    ? explicitJdParam
    : parseExplicitJdId(targetText);
  const reportNum = Number.isFinite(explicitReportParam) && explicitReportParam > 0
    ? explicitReportParam
    : parseExplicitReportNum(targetText);
  const companyHint = typeof params.company === "string" ? params.company.trim() : "";
  const roleHint = typeof params.role === "string" ? params.role.trim() : "";

  try {
    let jds: RecentJD[];
    let allJds: RecentJD[] = [];
    if (context) {
      const service = getAgentReadService();
      allJds = await service.listJds(context.principal);
      if (Number.isFinite(jdId) && jdId > 0) {
        const jd = await service.getJd(context.principal, jdId);
        jds = jd ? [jd] : [];
      } else {
        jds = allJds;
      }
    } else {
      const path = Number.isFinite(jdId) && jdId > 0 ? `/api/data/jds?id=${jdId}` : "/api/data/jds";
      const response = await fetch(apiPath(path));
      const json = await response.json();
      if (!json.success) {
        return { success: false, data: null, error: json.error || "读取 JD 失败", errorCategory: "transient" };
      }
      jds = Array.isArray(json.data) ? json.data as RecentJD[] : [json.data as RecentJD];
      allJds = jds;
    }
    const jd = Number.isFinite(jdId) && jdId > 0
      ? jds[0]
      : Number.isFinite(reportNum) && reportNum > 0
        ? jds.find((item) => Number(item.reportId) === reportNum)
        : matchJdByHints(jds, [companyHint, roleHint, targetText]) || jds[0];

    if (!jd?.body?.trim()) {
      return {
        success: false,
        data: null,
        error: "没有找到最近保存的 JD 文本",
        errorCategory: "need_user_input",
        llmSummary: "本地没有可复用的 JD 文本。请让用户粘贴 JD 正文或上传截图。",
      };
    }

    const body = jd.body.trim();
    const short = body.length > 2500 ? `${body.slice(0, 2500)}\n\n[JD 已截断，仅供上下文使用]` : body;
    const memoryInput = {
      task: "jd_evaluation",
      agentId: "evaluate",
      query: `${jd.company || ""} ${jd.role || ""}\n${body.slice(0, 900)}`,
      budgetChars: 900,
      semanticTopK: 4,
    };
    const memoryContext = context
      ? await assembleAgentMemoryContext({ ...memoryInput, userId: context.principal.userId })
      : await fetchAgentMemoryContext(memoryInput);
    const memorySummary = memoryContext?.llmSummary ? `\n\nLong-term memory:\n${memoryContext.llmSummary}` : "";

    const otherJdsNote = allJds.length > 1
      ? `\n\n[已保存 JD 清单] ${allJds.slice(0, 8).map((item) => `JD #${item.id}（${item.company || "未知公司"} - ${item.role || "未知岗位"}${item.reportId ? ` / 报告 #${item.reportId}` : ""}）`).join("；")}`
      : "";

    return {
      success: true,
      data: jd,
      rawData: { jd, memoryContext },
      errorCategory: "ok",
      llmSummary: `已读取 JD #${jd.id || "未知"}：${jd.company || "未知公司"} - ${jd.role || "未知岗位"}，报告编号 ${jd.reportId || "无"}。\n\nJD 正文：\n${short}${otherJdsNote}${memorySummary}`,
      uiPayload: {
        type: "recent_jd_context",
        company: jd.company,
        role: jd.role,
        reportId: jd.reportId,
        createdAt: jd.createdAt,
        memoryContext: memoryContext ? {
          structuredCount: memoryContext.structuredFacts.length,
          semanticCount: memoryContext.semanticSnippets.length,
          warnings: memoryContext.warnings,
        } : null,
      },
    };
  } catch (err) {
    return {
      success: false,
      data: null,
      error: `读取最近 JD 失败: ${err instanceof Error ? err.message : "unknown"}`,
      errorCategory: "transient",
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return result.llmSummary || `读取 JD 失败: ${result.error}`;
  return result.llmSummary || "已读取最近 JD。";
}

export const getRecentJDContext: ToolDefinition = {
  name: "get_recent_jd_context",
  description: "读取最近保存的 JD 文本、关联报告编号，以及与当前 JD 相关的长期记忆上下文。当用户说“刚才那份JD/这份JD/上面的JD/已保存的JD”但没有重新粘贴正文时，先调用此工具。",
  matchHints: ["刚才的JD", "这份JD", "上面的JD", "已保存JD", "之前那份"],
  parameters: {
    jdId: { type: "number", required: false, description: "可选，指定 JD id（用户提到 JD #N 时务必传入 N）。" },
    reportNum: { type: "number", required: false, description: "可选，指定报告编号来读取对应 JD；不传则优先按公司/岗位匹配或读取最近一份 JD。" },
    company: { type: "string", required: false, description: "可选，按公司名称精确匹配已保存的 JD。" },
    role: { type: "string", required: false, description: "可选，按岗位名称匹配已保存的 JD。" },
  },
  category: "query",
  handler,
  formatResult,
  toolCtxCap: 3000,
};
