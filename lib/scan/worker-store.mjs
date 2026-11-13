import pg from 'pg';

/** 票33 F11：来源运行的开始时间与耗时（插入 source_runs 时一并落库）。 */
export function withSourceRunTiming(run, now = Date.now()) {
  const startedMs = run?.startedAt ? Date.parse(String(run.startedAt)) : NaN;
  const metrics = { ...(run?.metrics || {}) };
  if (!Number.isFinite(startedMs)) return { startedAt: null, metrics };
  const startedAt = new Date(startedMs).toISOString();
  metrics.durationMs = Math.max(0, now - startedMs);
  return { startedAt, metrics };
}

export function createScanStore({ driver = process.env.DB_DRIVER || 'postgres', connectionString = process.env.DATABASE_URL, leaseMs = 60_000 } = {}) {
  if (String(driver || '').trim().toLowerCase() !== 'postgres') throw new Error('Scan Worker requires DB_DRIVER=postgres');
  if (!String(connectionString || '').trim()) throw new Error('Scan Worker requires DATABASE_URL');
  const pool = new pg.Pool({ connectionString, max: 3, connectionTimeoutMillis: 10_000 });

  return {
    async getScanRow(scanId) {
      return (await pool.query('SELECT * FROM scan_queue WHERE id = $1', [scanId])).rows[0] || null;
    },
    async claimScan(scanId, token) {
      return Boolean((await pool.query(`UPDATE scan_queue SET status = 'running', worker_token = $1, updated_at = now()
        WHERE id = $2 AND status = 'pending'`, [token, scanId])).rowCount);
    },
    async heartbeat(scanId, token) {
      return Boolean((await pool.query(`UPDATE scan_queue SET updated_at = now()
        WHERE id = $1 AND status = 'running' AND worker_token = $2`, [scanId, token])).rowCount);
    },
    async recoverStaleScans() {
      return (await pool.query(`UPDATE scan_queue SET status = 'failed', worker_token = NULL,
        error_log = COALESCE(error_log, '[]'::jsonb) || $1::jsonb, updated_at = now()
        WHERE status = 'running' AND updated_at < now() - ($2 * interval '1 millisecond')`,
      [JSON.stringify([{ company: 'worker', level: 'ERROR', error: '扫描 Worker 中断，任务未完成；已保留原范围和已有结果，请确认后重试。' }]), leaseMs])).rowCount;
    },
    async getNextPendingScan() {
      return (await pool.query("SELECT id FROM scan_queue WHERE status = 'pending' ORDER BY created_at ASC LIMIT 1")).rows[0] || null;
    },
    async insertScanJob(scanId, token, userId, job, dedupKey) {
      const result = await pool.query(`WITH active AS (
          SELECT id FROM scan_queue WHERE id = $1 AND status = 'running' AND worker_token = $2 AND user_id = $3 FOR UPDATE
        ) INSERT INTO scan_jobs (scan_id, user_id, company, title, url, location, department, jd_snippet, status, dedup_key,
          source_name, source_type, source_url, verification_status, match_confidence, source_metadata_json)
        SELECT $1, $3, $4, $5, $6, $7, $8, $9, 'new', $10, $11, $12, $13, $14, $15, $16::jsonb FROM active
        ON CONFLICT (dedup_key) DO NOTHING`, [scanId, token, userId, job.company, job.title, job.url,
        job.location || '', job.department || '', job.jd_snippet || '', dedupKey, job.source_name || job.company, job.source_type || '',
        job.source_url || job.url, job.verification_status || 'verified_jd', job.match_confidence || 'medium', JSON.stringify(job.source_metadata || {})]);
      return Boolean(result.rowCount);
    },
    async recordSourceRun(scanId, token, userId, run) {
      const timing = withSourceRunTiming(run);
      return Boolean((await pool.query(`WITH active AS (
          SELECT id FROM scan_queue WHERE id = $1 AND status = 'running' AND worker_token = $2 AND user_id = $3 FOR UPDATE
        ) INSERT INTO scan_source_runs (scan_id, user_id, source_name, source_type, status, attempted, parsed, matched, inserted, deduped,
          blocked_reason, error, metrics_json, started_at, finished_at)
        SELECT $1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb,
          COALESCE(LEAST($15::timestamptz, now()), now()), now() FROM active`,
      [scanId, token, userId, run.sourceName, run.sourceType || 'company_portal', run.status,
        run.attempted ?? 1, run.parsed || 0, run.matched || 0, run.inserted || 0, run.deduped || 0,
        run.blockedReason || '', run.error || '', JSON.stringify(timing.metrics), timing.startedAt])).rowCount);
    },
    async updateProgress(scanId, token, progress) {
      return Boolean((await pool.query(`UPDATE scan_queue SET companies_done = $1, jobs_found = $2, jobs_new = $3,
        error_log = $4::jsonb, updated_at = now() WHERE id = $5 AND status = 'running' AND worker_token = $6`,
      [progress.companiesDone, progress.jobsFound, progress.jobsNew, JSON.stringify(progress.errorLog), scanId, token])).rowCount);
    },
    async finish(scanId, token, status, progress) {
      return Boolean((await pool.query(`UPDATE scan_queue SET status = $1, companies_done = $2, jobs_found = $3, jobs_new = $4,
        error_log = $5::jsonb, updated_at = now() WHERE id = $6 AND status = 'running' AND worker_token = $7`,
      [status, progress.companiesDone, progress.jobsFound, progress.jobsNew, JSON.stringify(progress.errorLog), scanId, token])).rowCount);
    },
    async close() { await pool.end(); },
  };
}
