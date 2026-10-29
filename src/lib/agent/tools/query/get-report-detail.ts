import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import { formatFivePointScore } from "@/lib/score-scale";
import { readReportContent, ReportContentError, validReportNumber } from "@/lib/report-content";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  // Discovery mode: list recent reports
  if (params.list === true || params.list === "true") {
    try {
      const listJson = context?.principal
        ? { success: true, data: await getAgentReadService().listReports(context.principal) }
        : await fetch("/api/data/reports").then((res) => res.json());
      if (listJson.success && Array.isArray(listJson.data)) {
        const reports = (listJson.data as Array<{ report_num: number; company: string; role: string; date: string; overall_score: number }>).slice(0, 20);
        const summary = reports.length === 0 ? "暂无报告" :
          reports.map(r => `#${r.report_num} ${r.company}-${r.role} | ${formatFivePointScore(r.overall_score)} | ${r.date}`).join("\n");
        return { success: true, errorCategory: "ok", llmSummary: `共 ${reports.length} 份报告:\n${summary}`, data: listJson.data };
      }
      return { success: false, data: null, error: "读取报告列表失败，请稍后重试。", errorCategory: "transient" };
    } catch {
      return { success: false, data: null, error: "读取报告列表失败，请稍后重试。", errorCategory: "transient" };
    }
  }

  const id = params.reportNum || params.reportId;
  if (!validReportNumber(String(id))) return { success: false, data: null, error: "报告编号无效，请指定准确报告编号。", errorCategory: "need_user_input" };
  try {
    const reportNum = Number(id);
    const directReport = context?.principal && Number.isFinite(reportNum)
      ? await getAgentReadService().getReport(context.principal, reportNum)
      : undefined;
    const response = context?.principal ? null : await fetch(`/api/data/reports/${id}`);
    if (response && (response.status >= 500 || response.status === 429)) {
      return { success: false, data: null, error: "报告读取失败，请稍后重试。", errorCategory: "transient" };
    }
    if (response && (response.status === 401 || response.status === 403)) {
      return { success: false, data: null, error: "无权读取报告，请重新登录。", errorCategory: "policy_denied" };
    }
    const json = response ? await response.json()
      : { success: Boolean(directReport), data: directReport, error: directReport ? undefined : "报告不存在" };
    if (!json.success) {
      // Build helpful error with recent reports list
      let errMsg = json.error || "报告不存在";
      try {
        const listJson = context?.principal
          ? { success: true, data: await getAgentReadService().listReports(context.principal) }
          : await fetch("/api/data/reports").then((res) => res.json());
        if (listJson.success && Array.isArray(listJson.data)) {
          const reports = listJson.data.slice(0, 5) as Array<{ report_num: number; company: string; role: string; date: string }>;
          if (reports.length) {
            const list = reports.map(r => `#${r.report_num} ${r.company}-${r.role}(${r.date})`).join(", ");
            errMsg += `。最近报告: ${list}`;
          }
        }
      } catch { /* non-blocking */ }
      return { success: false, data: null, error: errMsg, errorCategory: "permanent" };
    }
    const d = json.data as Record<string, unknown>;
    if (Number(d.report_num) !== reportNum) return { success: false, data: null, error: "报告身份不一致，请重试。", errorCategory: "transient" };
    const content = readReportContent(d.blocks_json);
    const blocks = content.rawBlocks;

    const labels: Record<string, string> = {
      a: "A · 职位概览", b: "B · 简历匹配", c: "C · 职级与策略",
      d: "D · 薪资与市场", e: "E · 定制化方案", f: "F · 面试准备", g: "G · 职位合法性",
    };

    // Build concise LLM summary. Full blocks stay in uiPayload/rawData, not chat context.
    const blockHints: string[] = [];
    for (const key of ["a", "b", "c", "d", "e", "f", "g"]) {
      const body = content.blocks[key as keyof typeof content.blocks];
      if (!body.trim()) continue;
      const oneLine = body.replace(/\s+/g, " ").slice(0, 120);
      blockHints.push(`${labels[key] || key.toUpperCase()}: ${oneLine}${body.length > 120 ? "..." : ""}`);
    }
    const llmSummary = [
      `报告 #${d.report_num || "-"}: ${d.company || "未知公司"} — ${d.role || "未知岗位"}`,
      `总分 ${formatFivePointScore(d.overall_score)}；类型 ${d.archetype || "未识别"}；日期 ${d.date || ""}`,
      ...(content.state === "partial" ? [`报告正文不完整，缺少 ${content.missingBlocks.join("、").toUpperCase()} 板块；仅能根据现有正文作答。`] : []),
      blockHints.length ? `板块摘要:\n${blockHints.join("\n")}` : "报告暂无板块内容。",
      "报告已有正文在报告详情页展示。聊天里只输出摘要和入口，不要复述完整报告。",
    ].join("\n");

    return {
      success: true,
      errorCategory: "ok",
      llmSummary,
      uiPayload: {
        type: "report_blocks",
        company: d.company,
        role: d.role,
        overallScore: d.overall_score,
        archetype: d.archetype,
        date: d.date,
        reportNum: d.report_num,
        blocks,
        contentState: content.state,
        missingBlocks: content.missingBlocks,
        labels,
      },
      rawData: d,
      data: d,
    };
  } catch (err) {
    if (err instanceof ReportContentError) return { success: false, data: { code: err.code }, error: err.message, errorCategory: "permanent" };
    return { success: false, data: null, error: "报告读取失败，请稍后重试。", errorCategory: "transient" };
  }
}

/** @deprecated Use llmSummary field in ToolResult instead */
function formatResult(result: ToolResult): string {
  if (!result.success) return `查询失败: ${result.error}`;
  return result.llmSummary || "";
}

export const getReportDetail: ToolDefinition = {
  name: "get_report_detail",
  outcome: {
    followup: "【聊天框只输出一句摘要和提示用户点击报告卡片。禁止输出完整 A-G 报告正文。】",
  }, description: "获取评估报告详情或列出所有报告。list=true 时不需 reportNum。",
  parameters: {
    reportNum: { type: "number", required: false, description: "报告编号（list=true 时不需要）" },
    list: { type: "boolean", required: false, description: "true=列出最近 20 份报告摘要（发现模式）" },
  },
  category: "query", handler, formatResult, toolCtxCap: 1200,
};
