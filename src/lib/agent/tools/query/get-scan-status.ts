import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import {
  getScanHistoryForUser,
  getScanJobsForRun,
  getScanStatusForUser,
} from "@/lib/scan-data";

async function resolveScanId(userId: string, requestedScanId?: string): Promise<string | null> {
  const raw = (requestedScanId || "").trim();
  if (raw.length >= 32) return raw;
  const historyResult = await getScanHistoryForUser(userId, { page: 1, limit: 20 });
  const scans = Array.isArray(historyResult?.history) ? historyResult.history : [];
  if (!raw) return typeof scans[0]?.scanId === "string" ? scans[0].scanId : null;
  const matched = scans.find((scan) => typeof scan.scanId === "string" && (scan.scanId === raw || scan.scanId.startsWith(raw)));
  return typeof matched?.scanId === "string" ? matched.scanId : null;
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (!context) {
    return {
      success: false,
      data: null,
      error: "读取扫描状态需要服务端执行上下文。",
      errorCategory: "policy_denied",
      recoverable: false,
    };
  }

  try {
    const requested = typeof params.scanId === "string" ? params.scanId.trim() : "";
    const scanId = await resolveScanId(context.principal.userId, requested);
    if (!scanId) {
      return {
        success: true,
        data: { found: false, scanId: requested || null },
        errorCategory: "ok",
        llmSummary: requested
          ? `未找到编号匹配 ${requested} 的岗位扫描记录。`
          : "当前账号还没有任何岗位扫描记录。",
      };
    }

    const status = await getScanStatusForUser(scanId, context.principal.userId);
    if (!status) {
      return {
        success: true,
        data: { found: false, scanId },
        errorCategory: "ok",
        llmSummary: `未找到扫描任务 ${scanId} 或无权访问。`,
      };
    }

    const jobsResult = await getScanJobsForRun(scanId, context.principal.userId, { limit: 30 }).catch(() => ({ jobs: [], total: 0 }));
    const jobs = Array.isArray((jobsResult as { jobs?: unknown[] })?.jobs)
      ? (jobsResult as { jobs: Array<Record<string, unknown>> }).jobs
      : [];

    const statusObj = status as unknown as Record<string, unknown>;
    const sourceRuns = Array.isArray(statusObj.companies)
      ? statusObj.companies as Array<Record<string, unknown>>
      : [];

    const emptySources = sourceRuns.filter((s) => s.status === "empty").map((s) => String(s.name || ""));
    const failedSources = sourceRuns
      .filter((s) => s.status === "failed" || s.status === "blocked" || s.status === "error")
      .map((s) => `${String(s.name || "")}（${String(s.error || s.status)}）`);
    const okSources = sourceRuns.filter((s) => s.status === "ok" || s.status === "success" || s.status === "matched")
      .map((s) => `${String(s.name || "")}（匹配 ${Number(s.matched ?? s.jobsFound ?? 0)}，新增 ${Number(s.inserted ?? s.jobsFound ?? 0)}，去重 ${Number(s.deduped ?? 0)}）`);

    const summaryLines = [
      `扫描编号：${scanId}`,
      `状态：${String(statusObj.status || "unknown")}（进度 ${Number(statusObj.companiesDone ?? 0)}/${Number(statusObj.companiesTotal ?? 0)}）`,
      `去重后符合条件岗位数：${jobs.length}（jobsFound=${Number(statusObj.jobsFound ?? 0)}，jobsNew=${Number(statusObj.jobsNew ?? 0)}）`,
      okSources.length ? `有结果来源（${okSources.length}）：${okSources.join("、")}` : "有结果来源：0",
      emptySources.length ? `零结果来源（${emptySources.length}）：${emptySources.join("、")}` : "零结果来源：0",
      failedSources.length ? `失败/超时/受阻来源（${failedSources.length}）：${failedSources.join("；")}` : "失败/超时/受阻来源：0",
    ];

    if (jobs.length > 0) {
      summaryLines.push("符合条件的岗位列表：");
      for (const job of jobs.slice(0, 15)) {
        summaryLines.push(`- [ID=${job.id}] ${job.company || ""}｜${job.title || ""}｜${job.location || "地点未知"}｜${job.salary || "薪资未标注"}｜来源：${job.source_name || job.source || "官网"}`);
      }
    }

    return {
      success: true,
      data: {
        found: true,
        scanId,
        status,
        jobs,
        sourceSummary: {
          ok: okSources,
          empty: emptySources,
          failed: failedSources,
        },
      },
      errorCategory: "ok",
      llmSummary: summaryLines.join("\n"),
      rawData: { status, jobs },
    };
  } catch (error) {
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "读取岗位扫描状态失败",
      errorCategory: "transient",
      recoverable: true,
    };
  }
}

export const getScanStatus: ToolDefinition = {
  name: "get_scan_status",
  description: "只读查询当前用户某次（或最近一次）岗位扫描的状态、进度、各来源成功/零结果/超时失败明细及去重后的符合条件岗位列表。查看已有扫描结果时调用此工具，不要重新调用 scan_portals。",
  category: "query",
  parameters: {
    scanId: {
      type: "string",
      required: false,
      description: "扫描任务 ID（支持完整 UUID 或前 8 位前缀）；不传则默认查最近一次扫描",
    },
  },
  handler,
  formatResult(result) {
    if (!result.success) return `读取扫描结果失败：${result.error}`;
    return result.llmSummary || "已读取岗位扫描状态";
  },
};
