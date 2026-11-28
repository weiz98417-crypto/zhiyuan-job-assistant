import { withPostgresClient } from "@/lib/postgres";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

interface ScanRow {
  id: string;
  status: string;
  companies_total: number | null;
  companies_done: number | null;
  jobs_found: number | null;
  jobs_new: number | null;
  criteria_json: unknown;
  criteria_hash: string | null;
  error_log: unknown;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}

interface SourceRow {
  source_name: string;
  source_type: string;
  status: string;
  attempted: number;
  matched: number;
  inserted: number;
  blocked_reason: string;
  error: string;
}

function sourceLine(source: SourceRow): string {
  const counts = `尝试 ${source.attempted}｜匹配 ${source.matched}｜新增 ${source.inserted}`;
  const detail = source.blocked_reason || source.error;
  return `- ${source.source_name}（${source.source_type}）：${source.status}，${counts}${detail ? `；${detail.slice(0, 80)}` : ""}`;
}

async function handler(params: Record<string, unknown>, context?: ToolExecutionContext): Promise<ToolResult> {
  if (!context) return { success: false, data: null, error: "扫描进展须由 Worker 使用当前会话读取", errorCategory: "policy_denied", recoverable: false };
  const scanId = typeof params.scanId === "string" ? params.scanId.trim() : "";
  try {
    const payload = await withPostgresClient(async (client) => {
      const scan = scanId
        ? (await client.query(`SELECT * FROM scan_queue WHERE id=$1 AND user_id=$2`, [scanId, context.principal.userId])).rows[0]
        : (await client.query(`SELECT * FROM scan_queue WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [context.principal.userId])).rows[0];
      if (!scan) return null;
      const sources = (await client.query(
        `SELECT source_name, source_type, status, attempted, matched, inserted, blocked_reason, error
         FROM scan_source_runs WHERE scan_id=$1 AND user_id=$2 ORDER BY started_at NULLS LAST, id`,
        [scan.id, context.principal.userId],
      )).rows as SourceRow[];
      return { scan: scan as ScanRow, sources };
    });
    if (!payload) {
      return { success: true, data: null, errorCategory: "ok",
        llmSummary: "还没有岗位发现扫描记录。请先整理条件并确认开始扫描。",
        uiPayload: undefined };
    }
    const { scan, sources } = payload;
    const done = Number(scan.companies_done || 0);
    const total = Number(scan.companies_total || 0);
    const jobsFound = Number(scan.jobs_found || 0);
    const jobsNew = Number(scan.jobs_new || 0);
    const byStatus = sources.reduce<Record<string, number>>((acc, source) => {
      acc[source.status] = (acc[source.status] || 0) + 1;
      return acc;
    }, {});
    const zeroResult = jobsNew === 0 && scan.status === "done";
    const summary = [
      `扫描 ${scan.id}：状态 ${scan.status}；公司 ${done}/${total}；发现 ${jobsFound}，新增 ${jobsNew}。`,
      Object.keys(byStatus).length ? `来源状态：${Object.entries(byStatus).map(([status, count]) => `${status} ${count}`).join("，")}。` : "暂无来源记录。",
      ...(sources.length ? ["来源明细：", ...sources.map(sourceLine)] : []),
      zeroResult ? "本次没有交付新岗位：请按来源状态核对条件或稍后重试。" : "",
    ].filter(Boolean).join("\n");
    return {
      success: true,
      data: { scanId: scan.id, status: scan.status, companiesDone: done, companiesTotal: total, jobsFound, jobsNew,
        criteria: scan.criteria_json ?? null, criteriaHash: scan.criteria_hash ?? null, sources, zeroResult },
      errorCategory: "ok",
      llmSummary: summary,
      uiPayload: {
        type: "job_discovery_run",
        scanId: scan.id,
        status: scan.status,
        companiesDone: done,
        companiesTotal: total,
        jobsFound,
        jobsNew,
        criteria: scan.criteria_json ?? null,
        criteriaHash: scan.criteria_hash ?? null,
        readBackVerified: true,
      },
      rawData: { scan, sources },
    };
  } catch (error) {
    return { success: false, data: null, error: error instanceof Error ? error.message : "读取扫描进展失败",
      errorCategory: "transient", recoverable: true };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `读取扫描进展失败: ${result.error}`;
  const data = result.data as { scanId?: string; status?: string; jobsNew?: number } | null;
  return data?.scanId ? `扫描 ${data.scanId}：${data.status}，新增 ${data.jobsNew ?? 0}` : (result.llmSummary || "暂无扫描记录");
}

export const getScanStatus: ToolDefinition = {
  name: "get_scan_status",
  description: "读取最近一次（或指定 scanId）岗位发现扫描的真实状态、进度、来源完成情况和新增岗位数；回答“扫描进展怎样/哪些来源完成”时使用。",
  matchHints: ["扫描进展", "扫描状态", "哪些来源", "scanId"],
  parameters: {
    scanId: { type: "string", required: false, description: "要查询的扫描 id；不传则读取最近一次扫描" },
  },
  category: "query",
  handler,
  formatResult,
  toolCtxCap: 6_000,
};
