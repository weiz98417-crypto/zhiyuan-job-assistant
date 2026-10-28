import { randomUUID } from "crypto";
import { getDatabaseDriver, withPostgresClient } from "./postgres";
import { getDb } from "./server-db";
import { assertAgentWriteAllowed } from "./server/agent-write-authorization";
import type { JobDiscoveryCriteria } from "./job-discovery-criteria";
import { createCompanyScope } from "../../lib/scan/company-scope.mjs";
import { hashScanCriteriaSnapshot } from "../../lib/scan/criteria-snapshot.mjs";
import {
  cancelActiveScan,
  cancelScan,
  getActiveScan,
  getScanHistory,
  getScanJobs,
  getScanStatus,
  makeDedupKey,
  updateJobStatus,
} from "../../lib/scan/orchestrator.mjs";

type AnyRow = Record<string, unknown>;
type ScanIssue = { company?: string; error?: string; level?: string };
type ScanSourceRun = {
  source_name?: string;
  source_type?: string;
  status?: string;
  attempted?: number;
  parsed?: number;
  matched?: number;
  inserted?: number;
  deduped?: number;
  blocked_reason?: string;
  error?: string;
  metrics_json?: unknown;
};
type ScanCompany = { name: string; careers_url?: string; ats_type?: string; [key: string]: unknown };
type ScanJobFilters = {
  status?: string;
  page?: number;
  limit?: number;
  scanId?: string;
  after?: string;
  since?: string;
};

export async function createScanEntryForUser(
  userId: string,
  companies: ScanCompany[],
  companyFilter?: string[],
  titleFilter?: { positive?: string[]; negative?: string[] },
  scanOptions?: { location?: string; maxResults?: number; criteria?: JobDiscoveryCriteria; criteriaHash?: string },
) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") {
    throw new Error("岗位发现扫描要求 DB_DRIVER=postgres，请配置 PostgreSQL 后重试。");
  }

  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const existing = await client.query(
        "SELECT id FROM scan_queue WHERE user_id = $1 AND status IN ('pending','running') LIMIT 1",
        [userId],
      );
      if (existing.rowCount) {
        await client.query("COMMIT");
        return { scanId: existing.rows[0].id, conflict: true };
      }

      const scope = createCompanyScope(companies, companyFilter);
      const scanId = randomUUID();
      const positive = titleFilter?.positive || [];
      const negative = titleFilter?.negative || [];
      const location = (scanOptions?.location || "").trim();
      const maxResults = Math.min(Math.max(Number(scanOptions?.maxResults || 50), 1), 200);
      await client.query(`
        INSERT INTO scan_queue
          (id, user_id, status, title_positive_json, title_negative_json, location_filter, max_results, companies_total, companies_done, jobs_found, jobs_new, error_log, criteria_json, criteria_hash, company_scope_json, company_scope_hash)
        VALUES ($1, $2, 'pending', $3::jsonb, $4::jsonb, $5, $6, $7, 0, 0, 0, '[]'::jsonb, $8::jsonb, $9, $10::jsonb, $11)
      `, [scanId, userId, JSON.stringify(positive), JSON.stringify(negative), location, maxResults, scope.companies.length,
        JSON.stringify(scanOptions?.criteria ?? null), scanOptions?.criteriaHash ?? null, JSON.stringify(scope), hashScanCriteriaSnapshot(scope)]);

      await client.query("COMMIT");
      return { scanId, conflict: false, companiesTotal: scope.companies.length };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export async function getScanJobsForUser(userId: string, filters: ScanJobFilters) {
  if (getDatabaseDriver() !== "postgres") return getScanJobs(getDb(), userId, filters);

  const status = filters.status || "new";
  return queryPostgresScanJobs(userId, { ...filters, status });
}

export async function getScanJobsForRun(
  userId: string,
  scanId: string,
  opts: Omit<ScanJobFilters, "scanId"> = {},
) {
  const filters = { ...opts, scanId };
  if (getDatabaseDriver() !== "postgres") return querySqliteScanJobsForRun(userId, scanId, opts);

  const result = await queryPostgresScanJobs(userId, filters);
  return { ...result, scanId };
}

export async function getScanJobForUser(jobId: number, userId: string) {
  if (getDatabaseDriver() !== "postgres") {
    return getDb().prepare("SELECT * FROM scan_jobs WHERE id = ? AND user_id = ?").get(jobId, userId) as AnyRow | undefined;
  }

  return withPostgresClient(async (client) => {
    const result = await client.query("SELECT * FROM scan_jobs WHERE id = $1 AND user_id = $2 LIMIT 1", [jobId, userId]);
    return normalizeRows(result.rows)[0] as AnyRow | undefined;
  });
}

export async function markScanJobViewedForUser(jobId: number, userId: string, updates: { snippet?: string; error?: string }) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") {
    getDb().prepare("UPDATE scan_jobs SET status = 'viewed', jd_snippet = COALESCE(?, jd_snippet), last_error = ?, last_interaction_at = datetime('now') WHERE id = ? AND user_id = ?")
      .run(updates.snippet ?? null, updates.error || "", jobId, userId);
    return;
  }

  await withPostgresClient((client) => client.query(
    "UPDATE scan_jobs SET status = 'viewed', jd_snippet = COALESCE($1, jd_snippet), last_error = $2, last_interaction_at = now() WHERE id = $3 AND user_id = $4",
    [updates.snippet ?? null, updates.error || "", jobId, userId],
  ));
}

export async function updateScanJobErrorForUser(jobId: number, userId: string, error: string) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") {
    getDb().prepare("UPDATE scan_jobs SET last_error = ?, last_interaction_at = datetime('now') WHERE id = ? AND user_id = ?").run(error, jobId, userId);
    return;
  }

  await withPostgresClient((client) => client.query(
    "UPDATE scan_jobs SET last_error = $1, last_interaction_at = now() WHERE id = $2 AND user_id = $3",
    [error, jobId, userId],
  ));
}

export async function attachJdToScanJobForUser(jobId: number, userId: string, jdId: number, status: string) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") {
    getDb().prepare("UPDATE scan_jobs SET jd_id = ?, status = ?, last_error = '', last_interaction_at = datetime('now') WHERE id = ? AND user_id = ?")
      .run(jdId, status, jobId, userId);
    return;
  }

  await withPostgresClient((client) => client.query(
    "UPDATE scan_jobs SET jd_id = $1, status = $2, last_error = '', last_interaction_at = now() WHERE id = $3 AND user_id = $4",
    [jdId, status, jobId, userId],
  ));
}

export async function markScanJobsEvaluatedForJdForUser(jdId: number, userId: string) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (!Number.isInteger(jdId) || jdId <= 0) return { updated: 0 };

  if (getDatabaseDriver() !== "postgres") {
    const result = getDb().prepare(`
      UPDATE scan_jobs
      SET status = 'evaluated', last_error = '', last_interaction_at = datetime('now')
      WHERE jd_id = ? AND user_id = ? AND status IN ('viewed', 'saved', 'evaluating')
    `).run(jdId, userId);
    return { updated: Number(result.changes || 0) };
  }

  return withPostgresClient(async (client) => {
    const result = await client.query(`
      UPDATE scan_jobs
      SET status = 'evaluated', last_error = '', last_interaction_at = now()
      WHERE jd_id = $1 AND user_id = $2 AND status IN ('viewed', 'saved', 'evaluating')
    `, [jdId, userId]);
    return { updated: Number(result.rowCount || 0) };
  });
}

export async function enqueueEvaluatedScanJobForUser(
  userId: string,
  input: { url: string; company?: string; title?: string; jdSnippet?: string },
) {
  if (getDatabaseDriver() !== "postgres") {
    const db = getDb();
    const updated = db.prepare(`
      UPDATE scan_jobs SET status = 'evaluated', last_interaction_at = datetime('now')
      WHERE url = ? AND user_id = ?
    `).run(input.url, userId);

    if (updated.changes === 0) {
      const dedupKey = makeDedupKey(input.url);
      db.prepare(`
        INSERT OR IGNORE INTO scan_queue (id, user_id, status, companies_total, companies_done, jobs_found, jobs_new, error_log)
        VALUES ('manual', ?, 'done', 0, 0, 0, 0, '[]')
      `).run(userId);
      db.prepare(`
        INSERT OR IGNORE INTO scan_jobs (scan_id, user_id, company, title, url, jd_snippet, status, dedup_key)
        VALUES ('manual', ?, ?, ?, ?, ?, 'evaluated', ?)
      `).run(userId, input.company || "未知", input.title || "未知职位", input.url, input.jdSnippet || "", dedupKey);
    }

    return { updated: updated.changes > 0 };
  }

  return withPostgresClient(async (client) => {
    const updated = await client.query(`
      UPDATE scan_jobs SET status = 'evaluated', last_interaction_at = now()
      WHERE url = $1 AND user_id = $2
    `, [input.url, userId]);

    if (!updated.rowCount) {
      const dedupKey = makeDedupKey(input.url);
      const manualScanId = `manual:${userId}`;
      // Spec 28：保存时确定性抽取薪资区间（失败留空不猜，面议单独标记）
      const { extractSalaryFromJD } = await import("./server/salary-extraction");
      const extraction = extractSalaryFromJD(input.jdSnippet || "");
      await client.query(`
        INSERT INTO scan_queue (id, user_id, status, companies_total, companies_done, jobs_found, jobs_new, error_log)
        VALUES ($1, $2, 'done', 0, 0, 0, 0, '[]'::jsonb)
        ON CONFLICT (id) DO NOTHING
      `, [manualScanId, userId]);
      await client.query(`
        INSERT INTO scan_jobs (scan_id, user_id, company, title, url, jd_snippet, status, dedup_key,
          salary_min, salary_max, salary_unit, salary_negotiable, salary_extracted_at)
        VALUES ($1, $2, $3, $4, $5, $6, 'evaluated', $7, $8, $9, $10, $11, now())
        ON CONFLICT (dedup_key) DO NOTHING
      `, [manualScanId, userId, input.company || "未知", input.title || "未知职位", input.url, input.jdSnippet || "", dedupKey,
        extraction?.minMonthly ?? null, extraction?.maxMonthly ?? null,
        extraction && extraction.minMonthly !== null ? "CNY/month" : null, extraction?.negotiable ? 1 : 0]);
    }

    return { updated: Boolean(updated.rowCount) };
  });
}

export async function getScanStatusForUser(scanId: string, userId: string) {
  if (getDatabaseDriver() !== "postgres") return getScanStatus(getDb(), scanId, userId);

  // Spec 28：读取路径惰性触发薪资抽取+聚合管线（模块级 1 小时节流；失败不影响状态返回）
  void import("./server/salary-pipeline")
    .then(({ runSalaryPipeline }) => runSalaryPipeline())
    .catch(() => undefined);

  return withPostgresClient(async (client) => {
    const scanResult = await client.query("SELECT * FROM scan_queue WHERE id = $1 AND user_id = $2 LIMIT 1", [scanId, userId]);
    const scan = scanResult.rows[0];
    if (!scan) return null;

    const companies = await client.query(`
      SELECT COALESCE(NULLIF(source_name, ''), company) AS company, COUNT(*)::int AS jobs_found
      FROM scan_jobs WHERE scan_id = $1
      GROUP BY COALESCE(NULLIF(source_name, ''), company)
    `, [scanId]);
    const sourceRuns = await client.query(`
      SELECT source_name, source_type, status, attempted, parsed, matched, inserted, deduped, blocked_reason, error, metrics_json
      FROM scan_source_runs WHERE scan_id = $1 ORDER BY id ASC
    `, [scanId]);
    return formatScanStatus(scan, companies.rows, sourceRuns.rows);
  });
}

export async function getActiveScanForUser(userId: string) {
  if (getDatabaseDriver() !== "postgres") return getActiveScan(getDb(), userId);

  return withPostgresClient(async (client) => {
    const result = await client.query(
      "SELECT id FROM scan_queue WHERE user_id = $1 AND status IN ('pending','running') ORDER BY updated_at DESC LIMIT 1",
      [userId],
    );
    const scanId = result.rows[0]?.id;
    if (!scanId) return null;
    const scanResult = await client.query("SELECT * FROM scan_queue WHERE id = $1 AND user_id = $2 LIMIT 1", [scanId, userId]);
    const companies = await client.query(`
      SELECT COALESCE(NULLIF(source_name, ''), company) AS company, COUNT(*)::int AS jobs_found
      FROM scan_jobs WHERE scan_id = $1
      GROUP BY COALESCE(NULLIF(source_name, ''), company)
    `, [scanId]);
    const sourceRuns = await client.query(`
      SELECT source_name, source_type, status, attempted, parsed, matched, inserted, deduped, blocked_reason, error, metrics_json
      FROM scan_source_runs WHERE scan_id = $1 ORDER BY id ASC
    `, [scanId]);
    return formatScanStatus(scanResult.rows[0], companies.rows, sourceRuns.rows);
  });
}

export async function updateScanJobStatusForUser(jobId: number, userId: string, newStatus: string) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") return updateJobStatus(getDb(), jobId, userId, newStatus);

  const validStatuses = ["new", "viewed", "saved", "evaluating", "evaluated", "dismissed"];
  if (!validStatuses.includes(newStatus)) return { success: false, error: `Invalid status: ${newStatus}` };
  return withPostgresClient(async (client) => {
    const result = await client.query(
      "UPDATE scan_jobs SET status = $1, last_interaction_at = now() WHERE id = $2 AND user_id = $3",
      [newStatus, jobId, userId],
    );
    return { success: Boolean(result.rowCount) };
  });
}

export async function cancelScanForUser(scanId: string | null, userId: string) {
  await assertAgentWriteAllowed("job_search", "scan", userId);
  if (getDatabaseDriver() !== "postgres") {
    return scanId ? cancelScan(getDb(), scanId, userId) : cancelActiveScan(getDb(), userId);
  }

  const errorLog = JSON.stringify([{ company: "scan", error: "user canceled scan", level: "INFO" }]);
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const active = await client.query(`SELECT id FROM scan_queue
        WHERE user_id = $1 AND ($2::text IS NULL OR id = $2) AND status IN ('pending','running') ORDER BY id FOR UPDATE`, [userId, scanId]);
      const ids = active.rows.map((row) => String(row.id));
      const result = await client.query(`UPDATE scan_queue AS scan SET status = 'canceled',
        error_log = COALESCE(error_log, '[]'::jsonb) || $1::jsonb, updated_at = now(),
        jobs_found = (SELECT count(*) FROM scan_jobs WHERE scan_id = scan.id AND user_id = $2),
        jobs_new = (SELECT count(*) FROM scan_jobs WHERE scan_id = scan.id AND user_id = $2)
        WHERE id = ANY($3::text[]) AND user_id = $2 AND status IN ('pending','running')`, [errorLog, userId, ids]);
      await client.query("COMMIT");
      return { success: Boolean(result.rowCount) };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export async function getScanHistoryForUser(userId: string, opts: { page?: number; limit?: number }) {
  if (getDatabaseDriver() !== "postgres") return getScanHistory(getDb(), userId, opts);

  const limit = opts.limit || 10;
  const page = opts.page || 1;
  const offset = (page - 1) * limit;
  return withPostgresClient(async (client) => {
    const total = await client.query("SELECT COUNT(*) AS count FROM scan_queue WHERE user_id = $1", [userId]);
    const scans = await client.query(`
        SELECT sq.id, sq.created_at, sq.status, sq.companies_total, sq.company_scope_json, sq.company_scope_hash,
               sq.companies_done, sq.jobs_found, sq.jobs_new, sq.error_log,
               sq.title_positive_json, sq.title_negative_json, sq.location_filter, sq.max_results,
               (SELECT COUNT(*) FROM scan_jobs WHERE scan_id = sq.id)::int AS total_jobs
        FROM scan_queue sq WHERE sq.user_id = $1
        ORDER BY sq.created_at DESC LIMIT $2 OFFSET $3
      `, [userId, limit, offset]);

    return {
      history: scans.rows.map(formatHistoryScan),
      total: Number(total.rows[0]?.count || 0),
      page,
    };
  });
}

function formatScanStatus(scan: AnyRow, companies: AnyRow[], sourceRuns: ScanSourceRun[] = []) {
  const errorLog = parseArray<ScanIssue>(scan.error_log);
  const issueMap = new Map(errorLog.map((entry) => [entry.company, entry]));
  const sourceStatus = sourceRuns.map((run) => ({
    name: String(run.source_name || ""),
    sourceType: String(run.source_type || ""),
    status: String(run.status || "done"),
    jobsFound: Number(run.inserted || 0),
    attempted: Number(run.attempted || 0),
    parsed: Number(run.parsed || 0),
    matched: Number(run.matched || 0),
    inserted: Number(run.inserted || 0),
    deduped: Number(run.deduped || 0),
    error: run.error || run.blocked_reason || null,
    level: run.status === "blocked" ? "WARN" : run.status === "failed" ? "ERROR" : ["empty", "skipped"].includes(run.status || "") ? "INFO" : null,
    metrics: typeof run.metrics_json === "string" ? parseObject(run.metrics_json) : run.metrics_json || {},
  }));
  const companyStatus = sourceStatus.length ? sourceStatus : companies.map((company) => {
    const name = String(company.company || "");
    const issue = issueMap.get(name);
    return {
      name,
      status: issue && issue.level !== "INFO" ? "error" : "success",
      jobsFound: Number(company.jobs_found || 0),
      error: issue?.error || null,
      level: issue?.level || null,
    };
  });
  for (const issue of errorLog) {
    if (!companyStatus.some((company) => company.name === issue.company)) {
      companyStatus.push({
        name: issue.company || "scan",
        status: issue.level === "INFO" ? "empty" : "error",
        jobsFound: 0,
        error: issue.error || null,
        level: issue.level || null,
      });
    }
  }

  const requiresReconfirmation = scan.status === "failed"
    && companyStatus.some((company) => String(company.error || "").includes("重新确认"));
  return {
    scanId: scan.id,
    status: scan.status,
    requiresReconfirmation,
    companiesDone: Number(scan.companies_done || 0),
    companiesTotal: Number(scan.companies_total || 0),
    jobsFound: Number(scan.jobs_found || 0),
    jobsNew: Number(scan.jobs_new || 0),
    companies: companyStatus,
    titleFilter: {
      positive: parseArray(scan.title_positive_json),
      negative: parseArray(scan.title_negative_json),
    },
    locationFilter: scan.location_filter || "",
    maxResults: Number(scan.max_results || 50),
    criteria: scan.criteria_json ? typeof scan.criteria_json === "string" ? JSON.parse(scan.criteria_json) : scan.criteria_json : null,
    criteriaHash: scan.criteria_hash ?? null,
    companyScope: parseObject(scan.company_scope_json),
    companyScopeHash: scan.company_scope_hash ?? null,
    createdAt: normalizeDate(scan.created_at),
  };
}

function formatHistoryScan(scan: AnyRow) {
  const issues = parseArray<ScanIssue>(scan.error_log);
  return {
    scanId: scan.id,
    status: scan.status,
    requiresReconfirmation: scan.status === "failed"
      && issues.some((issue) => String(issue.error || "").includes("重新确认")),
    companiesTotal: Number(scan.companies_total || 0),
    companyScope: parseObject(scan.company_scope_json),
    companyScopeHash: scan.company_scope_hash ?? null,
    createdAt: normalizeDate(scan.created_at),
    companiesDone: Number(scan.companies_done || 0),
    jobsFound: Number(scan.jobs_found || 0),
    jobsNew: Number(scan.jobs_new || 0),
    totalJobs: Number(scan.total_jobs || 0),
    failedCompanies: issues.filter((issue) => issue.level !== "INFO"),
    emptyCompanies: issues.filter((issue) => issue.level === "INFO"),
    titleFilter: {
      positive: parseArray(scan.title_positive_json),
      negative: parseArray(scan.title_negative_json),
    },
    locationFilter: scan.location_filter || "",
    maxResults: Number(scan.max_results || 50),
  };
}

function parseArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (!value) return [];
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (!value) return {};
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function normalizeRows(rows: AnyRow[]) {
  return rows.map((row) => {
    const out: AnyRow = {};
    for (const [key, value] of Object.entries(row)) out[key] = normalizeDate(value);
    return out;
  });
}

function normalizeDate(value: unknown) {
  return value instanceof Date ? value.toISOString() : value;
}

function normalizePagination(filters: ScanJobFilters) {
  const limit = Math.min(Math.max(Number(filters.limit || 20), 1), 100);
  const page = Math.max(Number(filters.page || 1), 1);
  return { limit, page, offset: (page - 1) * limit };
}

function querySqliteScanJobsForRun(userId: string, scanId: string, filters: Omit<ScanJobFilters, "scanId"> = {}) {
  const { limit, page, offset } = normalizePagination(filters);
  const clauses = ["user_id = @userId", "scan_id = @scanId"];
  const params: Record<string, unknown> = { userId, scanId, limit, offset };
  if (filters.status) {
    clauses.push("status = @status");
    params.status = filters.status;
  }
  if (filters.after) {
    clauses.push("discovered_at > @after");
    params.after = filters.after;
  } else if (filters.since) {
    clauses.push("discovered_at >= @since");
    params.since = filters.since;
  }
  const where = clauses.join(" AND ");
  const total = getDb().prepare(`SELECT COUNT(*) AS count FROM scan_jobs WHERE ${where}`).get(params) as { count: number };
  const jobs = getDb().prepare(`
    SELECT * FROM scan_jobs WHERE ${where}
    ORDER BY discovered_at DESC LIMIT @limit OFFSET @offset
  `).all(params) as AnyRow[];
  return { jobs, total: Number(total.count || 0), page, scanId };
}

async function queryPostgresScanJobs(userId: string, filters: ScanJobFilters) {
  const { limit, page, offset } = normalizePagination(filters);
  const clauses = ["user_id = $1"];
  const values: unknown[] = [userId];

  if (filters.scanId) {
    values.push(filters.scanId);
    clauses.push(`scan_id = $${values.length}`);
  }
  if (filters.status) {
    values.push(filters.status);
    clauses.push(`status = $${values.length}`);
  }
  if (filters.after) {
    values.push(filters.after);
    clauses.push(`discovered_at > $${values.length}`);
  } else if (filters.since) {
    values.push(filters.since);
    clauses.push(`discovered_at >= $${values.length}`);
  }

  const where = clauses.join(" AND ");
  return withPostgresClient(async (client) => {
    const total = await client.query(`SELECT COUNT(*) AS count FROM scan_jobs WHERE ${where}`, values);
    const jobs = await client.query(
      `SELECT * FROM scan_jobs WHERE ${where} ORDER BY discovered_at DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return { jobs: normalizeRows(jobs.rows), total: Number(total.rows[0]?.count || 0), page };
  });
}

/** Spec 20: 批量读取 scan_queue 终态（卡片对账的事实源）。
 *  返回 { scanId -> { status, updatedAt } }，仅限请求用户自己的行；入参按 50 一批
 *  分批查询——直接截断会让「记录其实存在」的卡被误判 unknown。 */
export async function getScanStatusesForUser(
  userId: string,
  scanIds: string[],
): Promise<Record<string, { status: string; updatedAt: string | null }>> {
  const ids = scanIds.map((id) => String(id).trim()).filter(Boolean);
  const statuses: Record<string, { status: string; updatedAt: string | null }> = {};
  if (!ids.length) return statuses;

  if (getDatabaseDriver() !== "postgres") {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const placeholders = batch.map(() => "?").join(",");
      const rows = getDb().prepare(
        `SELECT id, status, updated_at FROM scan_queue WHERE user_id = ? AND id IN (${placeholders})`,
      ).all(userId, ...batch) as AnyRow[];
      for (const row of rows) {
        statuses[String(row.id)] = { status: String(row.status || ""), updatedAt: row.updated_at ? String(row.updated_at) : null };
      }
    }
    return statuses;
  }

  return withPostgresClient(async (client) => {
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const result = await client.query(
        "SELECT id, status, updated_at FROM scan_queue WHERE user_id = $1 AND id = ANY($2::text[])",
        [userId, batch],
      );
      for (const row of result.rows) {
        statuses[String(row.id)] = { status: String(row.status || ""), updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null };
      }
    }
    return statuses;
  });
}
