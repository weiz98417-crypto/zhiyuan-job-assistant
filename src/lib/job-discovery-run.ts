import { spawn } from "child_process";
import path from "path";
import { createScanEntryForUser, getScanStatusForUser } from "@/lib/scan-data";
import { loadPortals } from "../../lib/scan/orchestrator.mjs";
import { normalizeJobDiscoveryCriteria, jobDiscoveryCriteriaError, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";
import { jobDiscoveryCriteriaHash } from "@/lib/server/job-discovery-confirmation";
import { ScanCompanyScopeError } from "../../lib/scan/company-scope.mjs";
export { normalizeJobDiscoveryCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";

/**
 * 只创建 scan_queue 并读回，不启动后台扫描进程。
 * 需要确定性收据的调用方（测试、以后可能的“先建后启动”UI）用它，避免创建后状态被 worker 抢先改掉。
 */
export async function createJobDiscoveryRunForUser(userId: string, input: JobDiscoveryRunInput) {
  const criteria = normalizeJobDiscoveryCriteria(input);
  const criteriaHash = jobDiscoveryCriteriaHash(criteria);
  const validationError = jobDiscoveryCriteriaError(criteria);
  if (validationError || input.criteriaHash && input.criteriaHash !== criteriaHash) {
    return {
      success: false as const,
      error: criteria.titlePositive.length === 0 ? "missing_title_keywords" : "invalid_criteria",
      message: validationError || "岗位发现条件已改变，请重新确认。",
      criteria,
    };
  }

  const companies = await loadPortals();
  const result = await createScanEntryForUser(
    userId,
    companies,
    criteria.companies ?? undefined,
    { positive: criteria.titlePositive, negative: criteria.titleNegative },
    { location: criteria.location, maxResults: criteria.maxResults ?? 50, criteria, criteriaHash },
  ).catch((error: unknown) => {
    if (error instanceof ScanCompanyScopeError) return { invalidScope: true as const, message: error.message };
    throw error;
  });
  if ("invalidScope" in result) {
    return { success: false as const, error: "invalid_criteria", message: result.message, criteria };
  }

  const readBack = await getScanStatusForUser(result.scanId, userId);
  if (!readBack) {
    return {
      success: false as const,
      error: "scan_read_back_failed",
      message: "岗位发现任务创建后未能读回校验，请稍后重试。",
      scanId: result.scanId,
      criteria,
    };
  }

  return {
    success: true as const,
    scanId: result.scanId,
    conflict: result.conflict,
    companiesTotal: result.companiesTotal ?? readBack.companiesTotal,
    criteria,
    readBack,
  };
}

/** 创建岗位发现任务，并按需启动后台扫描进程（默认启动）。 */
export async function startJobDiscoveryRunForUser(
  userId: string,
  input: JobDiscoveryRunInput,
  options: { autoStart?: boolean } = {},
) {
  const run = await createJobDiscoveryRunForUser(userId, input);
  if (run.success && !run.conflict && options.autoStart !== false) kickScanWorker();
  return run;
}

function kickScanWorker() {
  // 测试会直接检查创建后的 scan_queue 状态；后台扫描进程会把它从 pending 改成 running，
  // 造成与被测逻辑无关的竞态。测试显式关闭这个后台进程。
  if (process.env.ZHIYUAN_DISABLE_SCAN_WORKER === "1") return;
  const child = spawn(
    process.execPath,
    [path.join(process.cwd(), "scripts", "scan-worker.mjs"), "--once"],
    {
      cwd: process.cwd(),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: process.env,
    },
  );
  child.unref();
}
