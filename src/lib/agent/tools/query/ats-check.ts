import { analyzeATSResume } from "@/lib/server/ats-analysis-service";
import { getDataRepositories } from "@/lib/data-repositories";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

async function loadCvText(userId: string, version?: string): Promise<{ text: string; version: string; source: string }> {
  const row = await getDataRepositories().cv.get(userId);
  if (!row?.data_json) return { text: "", version: "", source: "" };
  const data = (typeof row.data_json === "string" ? JSON.parse(row.data_json) : row.data_json) as {
    activeVersion?: string;
    versions?: Record<string, { sections?: Array<{ id?: string; title?: string; content?: string }> }>;
  };
  const selectedVersion = version || data.activeVersion || "";
  const selected = selectedVersion ? data.versions?.[selectedVersion] : undefined;
  if (version && !selected) throw new Error(`未找到 CV 版本 ${version}，不会回退到当前版本`);
  const sections = selected?.sections || [];
  return {
    text: sections
      .filter((section) => String(section.content || "").trim())
      .map((section) => `${section.title || section.id || ""}\n${section.content}`)
      .join("\n\n"),
    version: selectedVersion,
    source: version ? "cv_data.versions" : "cv_data.activeVersion",
  };
}

async function loadJdText(userId: string, jdId: number): Promise<{ text: string; keywords: string[] }> {
  if (!Number.isFinite(jdId) || jdId <= 0) return { text: "", keywords: [] };
  const jd = await getDataRepositories().jds.get(jdId, userId);
  let keywords: string[] = [];
  try {
    const parsed = JSON.parse(String(jd?.keywords_json || "[]"));
    if (Array.isArray(parsed)) keywords = parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch { /* keep empty */ }
  return { text: String(jd?.body || ""), keywords };
}

function normalizeForCoverage(value: string): string {
  return value.toLowerCase().replace(/[\s，。；、/|（）()［］[\]：:·\-—_]/g, "");
}

export function keywordCoverage(cvText: string, keywords: string[]) {
  const cv = normalizeForCoverage(cvText);
  const items = keywords.map((keyword) => ({ keyword, matched: cv.includes(normalizeForCoverage(keyword)) }));
  const matched = items.filter((item) => item.matched).length;
  return {
    rule: "已保存 JD 的 keywords_json，按小写并去空白/标点后做包含匹配",
    total: items.length,
    matched,
    percent: items.length ? Math.round((matched / items.length) * 100) : 0,
    items,
  };
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  let cvText = String(params.cv_text || "");
  let jdText = String(params.jd_text || "");
  let jdKeywords: string[] = [];
  let cvVersion = "";
  let cvSource = "";
  if (context) {
    if (!cvText.trim()) {
      try {
        const loaded = await loadCvText(context.principal.userId, String(params.cv_version || "").trim() || undefined);
        cvText = loaded.text;
        cvVersion = loaded.version;
        cvSource = loaded.source;
      } catch (error) {
        return { success: false, data: null, error: error instanceof Error ? error.message : "无法读取指定 CV 版本", errorCategory: "need_user_input", recoverable: false };
      }
    }
    const jdId = Number(params.jd_id);
    if (Number.isFinite(jdId) && jdId > 0) {
      const jd = await loadJdText(context.principal.userId, jdId);
      if (!jdText.trim()) jdText = jd.text;
      jdKeywords = jd.keywords;
    }
  }
  if (!cvText.trim()) return { success: false, data: null, error: "无法读取当前正式简历文本；请提供 cv_text" };

  if (context) {
    try {
      const data = await analyzeATSResume(cvText, { signal: context.signal, jdText: jdText || undefined });
      return {
        success: true,
        data: {
          ...data,
          ...(cvVersion ? { cvVersion, cvSource } : {}),
          ...(jdKeywords.length ? { keywordCoverage: keywordCoverage(cvText, jdKeywords) } : {}),
        },
      };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : "ATS 检查失败",
        errorCategory: "transient",
        recoverable: true,
      };
    }
  }

  const res = await fetch("/api/cv/ats-check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cvText }),
  });
  if (!res.ok) return { success: false, data: null, error: `ATS检查失败: ${res.status}` };
  const json = await res.json();
  return { success: true, data: json.data };
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `ATS 检查失败: ${result.error}`;
  const d = result.data as {
    issues?: Array<{ dimension: string; severity: string; detail: string; fix: string }>;
    score?: number;
    keywordCoverage?: { rule: string; total: number; matched: number; percent: number; items: Array<{ keyword: string; matched: boolean }> };
    cvVersion?: string;
    cvSource?: string;
  };
  const issues = d.issues || [];
  const coverage = d.keywordCoverage;
  const versionText = d.cvVersion ? `\n\n**CV 版本: ${d.cvVersion}**（${d.cvSource || "已绑定版本"}）` : "";
  const coverageText = coverage
    ? `\n\n**JD 关键词覆盖: ${coverage.matched}/${coverage.total}（${coverage.percent}%）**\n规则：${coverage.rule}\n- 已覆盖：${coverage.items.filter((i) => i.matched).map((i) => i.keyword).join("、") || "无"}\n- 缺失：${coverage.items.filter((i) => !i.matched).map((i) => i.keyword).join("、") || "无"}`
    : "";
  if (!issues.length) return `✅ ATS 兼容性: ${d.score || 100}/100 — 未发现问题${versionText}${coverageText}`;

  const sevEmoji: Record<string, string> = { critical: "🔴", warning: "🟡", info: "⚪" };
  const rows = issues.map((i) => `| ${sevEmoji[i.severity] || "⚪"} | ${i.dimension} | ${i.detail} | ${i.fix} |`).join("\n");

  return `## 📋 ATS 兼容性检查\n\n**得分: ${d.score || 0}/100**${versionText}${coverageText}\n\n| | 维度 | 问题 | 修复建议 |\n|---|------|------|---------|\n${rows}`;
}

export const checkATS: ToolDefinition = {
  name: "check_ats_compatibility",
  description: "检查简历的 ATS（求职者追踪系统）兼容性：联系方式格式、量化数据密度、关键词覆盖、板块完整性、格式风险（联系方式/板块/格式三类为确定性规则，可复现）。当用户问'简历能过ATS吗''简历会被机器筛掉吗'时调用此工具。",
  parameters: {
    cv_text: { type: "string", required: false, description: "完整 CV 文本；省略时服务端读取当前正式简历或指定 cv_version" },
    cv_version: { type: "string", required: false, description: "已保存 CV 版本 ID，例如 v1；用于固定检查投递快照，缺失时拒绝回退当前版本" },
    jd_text: { type: "string", required: false, description: "目标 JD 文本，用于 JD 针对性关键词覆盖分析" },
    jd_id: { type: "number", required: false, description: "已保存 JD 的 ID；未提供 jd_text 时按此加载原文" },
  },
  category: "query",
  handler,
  formatResult,
};
