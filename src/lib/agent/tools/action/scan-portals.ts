import type { ToolDefinition, ToolExecutionContext, ToolResult } from "@/lib/agent/tools/types";
import { jobDiscoveryCriteriaError, normalizeJobDiscoveryCriteria, jobDiscoveryInputFromCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";
import { jobDiscoveryCriteriaHash, resolveJobDiscoveryToolInput } from "@/lib/server/job-discovery-confirmation";

type ScanPortalsParams = JobDiscoveryRunInput & {
  confirmed?: boolean;
  userConfirmed?: boolean;
  profileDerived?: Array<{ field: string; label?: string; value?: unknown }>;
  existingJobs?: Array<Record<string, unknown>>;
  offset?: number;
};

export const scanPortals: ToolDefinition<ScanPortalsParams> = {
  name: "scan_portals",
  outcome: {
    terminal: true,
    // Incomplete criteria must pause the run for the missing fields instead of
    // ending it as a failed confirmation task.
    waitsForUser: (result) => result.data !== null && typeof result.data === "object"
      && (result.data as { needsInput?: boolean }).needsInput === true,
    terminalResponse: (result) => {
      const uiType = result.uiPayload?.type;
      if (uiType === "job_discovery_confirmation") return "已生成岗位发现确认卡，请确认条件后开始扫描。";
      if (uiType === "job_discovery_run") return "岗位发现任务已开始，进度卡会展示当前扫描状态。";
      if (uiType === "job_discovery_batch" || uiType === "job_discovery_detail") return "已返回一批岗位机会，详情可在卡片中打开。";
      if (uiType === "job_discovery_error") {
        const criteria = result.uiPayload?.criteria as { titlePositive?: unknown[]; maxResults?: unknown } | undefined;
        const missing: string[] = [];
        if (!Array.isArray(criteria?.titlePositive) || criteria.titlePositive.length === 0) {
          missing.push("岗位关键词（按已确认方向，用什么关键词搜）");
        }
        if (criteria?.maxResults === null || criteria?.maxResults === undefined) {
          missing.push("本轮数量上限（最多想看几个岗位）");
        }
        if (!missing.length) return result.llmSummary || "岗位发现条件还不完整，请补充缺少的字段。";
        return `要生成岗位发现条件确认卡，还差：${missing.join("；")}。其他条件（城市、薪资、雇佣形式、排除项）我会保留。`;
      }
      return result.llmSummary || "岗位发现已更新。";
    },
  },
  description: "通过岗位发现系统创建或恢复真实扫描任务，并返回结构化岗位发现状态。",
  category: "action",
  matchHints: ["岗位发现", "开始岗位发现", "帮我找岗位", "搜职位", "扫一批 JD", "换一批"],
  parameters: {
    query: { type: "string", required: false, description: "用户的岗位发现目标或岗位关键词。" },
    titleKeywords: { type: "array", required: false, description: "岗位关键词列表，例如 AI 产品经理、数据产品经理。" },
    excludeKeywords: { type: "array", required: false, description: "排除关键词列表，例如 实习、外包、销售。" },
    location: { type: "string", required: false, description: "城市或地点偏好。" },
    locations: { type: "array", required: false, description: "城市及优先级列表，name为原城市，priority为preferred优先/fallback备选/acceptable同等接受；不得丢失备选城市。" },
    employment: { type: "object", required: false, description: "用户雇佣条件：type为full_time/part_time/internship/contract或null；formal为是否明确要求正式雇佣，未知为null。" },
    operationConstraints: { type: "array", required: false, description: "用户明确的操作禁令，如禁止投递、禁止保存画像；与岗位排除项分开，不代表允许其他写入。" },
    maxResults: { type: "number", required: false, description: "本轮最多发现的岗位机会数量。" },
    companies: { type: "array", required: false, description: "用户明确限定的公司集合；未指定时不填，空集合不能开始扫描。" },
    salary: { type: "object", required: false, description: "薪资 min/max（原币种基本单位）、currency、period（月 month/年 year）、taxBasis（税前pre_tax/税后post_tax）；未知字段为null。" },
    criteriaHash: { type: "string", required: false, description: "用户确认卡的条件凭据，确认时原样传回。" },
    confirmed: { type: "boolean", required: false, description: "用户是否已经确认开始岗位发现。" },
  },
  async handler(params, context?: ToolExecutionContext) {
    const resolved = await resolveJobDiscoveryToolInput(params, context);
    const criteria = normalizeJobDiscoveryCriteria(resolved);
    const criteriaHash = jobDiscoveryCriteriaHash(criteria);
    const confirmed = resolved.confirmed === true;
    const changeBatch = /换一批|再来一批|下一批|换几个|换一组/i.test(String(params.query || ""));
    const profileDerived = normalizeProfileDerived(params.profileDerived);

    if (changeBatch && !confirmed) {
      const offset = Math.max(Number(params.offset || 0), 0);
      const jobs = Array.isArray(params.existingJobs) ? params.existingJobs.slice(offset, offset + 5) : [];
      return {
        success: true,
        data: {
          createdScan: false,
          offset,
          returned: jobs.length,
          hasMore: Array.isArray(params.existingJobs) && params.existingJobs.length > offset + jobs.length,
        },
        errorCategory: "ok",
        llmSummary: jobs.length > 0
          ? "换一批已从当前岗位机会池返回下一组结果；不要创建新的 scan_queue。"
          : "用户想换一批时，应先读取当前 scan/opportunity pool 的下一批；没有可用机会前不要创建新的 scan_queue。",
        uiPayload: {
          type: "job_discovery_batch",
          jobs,
          offset,
          nextOffset: offset + jobs.length,
          source: "current_opportunity_pool",
        },
        rawData: { createdScan: false, criteria, offset, jobs },
      };
    }

    if (!confirmed) {
      // An incomplete criteria set must never masquerade as a complete confirmation card.
      const criteriaError = jobDiscoveryCriteriaError(criteria);
      if (criteriaError) {
        return {
          success: true,
          data: { needsInput: true, criteria, criteriaHash, error: criteriaError },
          errorCategory: "ok",
          llmSummary: `岗位发现条件还不完整：${criteriaError} 请只向用户询问缺少的字段（岗位关键词、数量上限），已有条件保留；不要展示“完整”确认卡，也不要创建扫描。`,
          uiPayload: { type: "job_discovery_error", error: criteriaError, criteria },
          rawData: { criteria, criteriaHash, createdScan: false, needsInput: true },
        };
      }
      return {
        success: true,
        data: { needsConfirmation: true, criteria, criteriaHash },
        errorCategory: "ok",
        llmSummary: "岗位发现需要用户先确认条件；不要创建 scan_queue，也不要声称已经开始扫描。",
        uiPayload: {
          type: "job_discovery_confirmation",
          criteria,
          criteriaHash,
          profileDerived,
          primaryAction: { id: "start_job_discovery", label: "开始岗位发现" },
        },
        rawData: { criteria, criteriaHash, createdScan: false, profileDerived },
      };
    }

    try {
      if (context?.principal.userId) {
        const { startJobDiscoveryRunForUser } = await import("@/lib/job-discovery-run");
        const run = await startJobDiscoveryRunForUser(context.principal.userId, { ...jobDiscoveryInputFromCriteria(criteria), criteriaHash });
        if (!run.success) throw new Error(run.message);
        const readBack = run.readBack;
        return {
          success: true,
          data: {
            scanId: run.scanId,
            conflict: run.conflict,
            readBack,
            readBackVerified: true,
          },
          errorCategory: "ok",
          llmSummary: run.conflict
            ? `已恢复正在进行的岗位发现任务 ${run.scanId}，当前状态 ${readBack.status}。`
            : `已开始岗位发现任务 ${run.scanId}，已读回状态 ${readBack.status}，公司数 ${readBack.companiesTotal}。`,
          uiPayload: {
            type: "job_discovery_run",
            scanId: run.scanId,
            status: readBack.status,
            companiesDone: readBack.companiesDone,
            companiesTotal: readBack.companiesTotal,
            jobsFound: readBack.jobsFound,
            jobsNew: readBack.jobsNew,
            criteria: readBack.criteria ?? null,
            criteriaHash: readBack.criteriaHash ?? null,
            recoveredExistingScan: run.conflict,
            readBackVerified: true,
            readBackEvidence: {
              scanId: readBack.scanId,
              status: readBack.status,
              createdAt: readBack.createdAt,
            },
          },
          rawData: { scanId: run.scanId, criteria: readBack.criteria ?? null, criteriaHash: readBack.criteriaHash ?? null,
            readBack, readBackVerified: true },
        };
      }
      const createResponse = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...jobDiscoveryInputFromCriteria(criteria), criteriaHash, confirmed: true }),
      });
      const created = await createResponse.json().catch(() => ({}));
      const scanId = createResponse.status === 409 ? created.existingScanId : created.scanId;
      if (!createResponse.ok && createResponse.status !== 409) {
        throw new Error(created.message || created.error || "岗位发现扫描创建失败");
      }
      if (!scanId) throw new Error("岗位发现扫描创建后没有返回 scanId");

      const statusResponse = await fetch(`/api/scan/status?scanId=${encodeURIComponent(String(scanId))}`);
      const statusJson = await statusResponse.json().catch(() => ({}));
      const readBack = statusJson.data;
      if (!statusResponse.ok || !readBack?.scanId) throw new Error(statusJson.error || "岗位发现扫描读回失败");

      return {
        success: true,
        data: {
          scanId,
          conflict: createResponse.status === 409,
          readBack,
          readBackVerified: true,
        },
        errorCategory: "ok",
        llmSummary: createResponse.status === 409
          ? `已恢复正在进行的岗位发现任务 ${scanId}，当前状态 ${readBack.status}。`
          : `已开始岗位发现任务 ${scanId}，已读回状态 ${readBack.status}，公司数 ${readBack.companiesTotal}。`,
        uiPayload: {
          type: "job_discovery_run",
          scanId,
          status: readBack.status,
          companiesDone: readBack.companiesDone,
          companiesTotal: readBack.companiesTotal,
          jobsFound: readBack.jobsFound,
          jobsNew: readBack.jobsNew,
          criteria: readBack.criteria ?? null,
          criteriaHash: readBack.criteriaHash ?? null,
          recoveredExistingScan: createResponse.status === 409,
          readBackVerified: true,
          readBackEvidence: {
            scanId: readBack.scanId,
            status: readBack.status,
            createdAt: readBack.createdAt,
          },
        },
        rawData: { scanId, criteria: readBack.criteria ?? null, criteriaHash: readBack.criteriaHash ?? null, readBack, readBackVerified: true },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "岗位发现扫描创建失败";
      return {
        success: false,
        data: { error: message, criteria },
        error: message,
        errorCategory: "transient",
        recoverable: true,
        retryHint: "稍后重试岗位发现扫描创建。",
        llmSummary: `岗位发现未开始：${message}`,
        uiPayload: {
          type: "job_discovery_error",
          error: message,
          criteria,
        },
        rawData: { error: message, criteria },
      };
    }
  },
  formatResult(result: ToolResult) {
    return result.llmSummary || JSON.stringify(result.data).slice(0, 500);
  },
};

function normalizeProfileDerived(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is { field: string; label?: string; value?: unknown } => typeof item === "object" && item !== null && "field" in item)
    .map((item) => ({
      field: String(item.field || ""),
      label: item.label ? String(item.label) : String(item.field || ""),
      value: item.value,
    }))
    .filter((item) => item.field);
}
