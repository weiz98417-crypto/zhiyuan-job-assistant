import { spawn } from "child_process";
import path from "path";
import { createScanEntryForUser, getScanStatusForUser } from "@/lib/scan-data";
import { loadPortals } from "../../lib/scan/orchestrator.mjs";
import { normalizeJobDiscoveryCriteria, jobDiscoveryCriteriaError, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";
import { jobDiscoveryCriteriaHash } from "@/lib/server/job-discovery-confirmation";
export { normalizeJobDiscoveryCriteria, type JobDiscoveryRunInput } from "@/lib/job-discovery-criteria";

let workerStartedAt = 0;

export async function startJobDiscoveryRunForUser(userId: string, input: JobDiscoveryRunInput) {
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
  );

  if (!result.conflict) kickScanWorker();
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

function kickScanWorker() {
  const now = Date.now();
  if (now - workerStartedAt < 3000) return;
  workerStartedAt = now;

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
