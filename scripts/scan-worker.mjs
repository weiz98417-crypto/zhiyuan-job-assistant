#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { getAdapter } from '../lib/scan/adapters/router.mjs';
import { applyTitleFilter, applyLocationFilter, applyDomesticLocationGuard, makeDedupKey } from '../lib/scan/orchestrator.mjs';
import { scanJobBoards } from '../lib/scan/job-board-fallback.mjs';
import { classifyJobMatch } from '../lib/scan/query-expansion.mjs';
import { readScanCriteriaSnapshot } from '../lib/scan/criteria-snapshot.mjs';
import { readCompanyScope, resolveCompany } from '../lib/scan/company-scope.mjs';
import { createScanStore as openScanStore } from '../lib/scan/worker-store.mjs';
import { fallbackTimeoutMessage, isFallbackTimeoutError, resolveFallbackTimeoutMs } from '../lib/scan/fallback-timeout.mjs';
import { applyEmploymentFormFilter } from '../lib/scan/employment-form-filter.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data');
const log = (message) => console.log(`[worker ${new Date().toISOString()}] ${message}`);
const isBlocked = (message) => /验证码|安全验证|访问异常|访问过于频繁|行为异常|captcha|verify|robot|CF_APP_WAF/i.test(String(message || ''));
const parseArray = (value) => Array.isArray(value) ? value : JSON.parse(value || '[]');

export function createScanStore(options = {}) {
  return openScanStore(options);
}

async function bounded(operation, timeoutMs, onTimeout) {
  let timer;
  try {
    return await Promise.race([operation(), new Promise((resolve, reject) => {
      timer = setTimeout(() => { void onTimeout?.(); reject(new Error(`来源超时（${timeoutMs}ms）`)); }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

async function scanCompany(company, page, saveHtml, searchContext) {
  const adapter = getAdapter(company.ats_type);
  try {
    return adapter.supportsAPI && adapter.fetchJobsAPI
      ? await adapter.fetchJobsAPI(company, searchContext)
      : await adapter.fetchJobsPlaywright(company, page);
  } finally {
    if (saveHtml && page) {
      const html = await page.content().catch(() => '');
      if (html) {
        const debugDir = path.join(DATA_DIR, 'debug');
        mkdirSync(debugDir, { recursive: true });
        writeFileSync(path.join(debugDir, `${company.name.replace(/[^\p{L}\p{N}._-]/gu, '_')}-${Date.now()}.html`), html);
      }
    }
  }
}

async function browserContext(browser) {
  const configured = process.env.SCAN_BROWSER_STORAGE_STATE?.trim();
  const storageState = configured && path.resolve(PROJECT_ROOT, configured);
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    ...(storageState && existsSync(storageState) ? { storageState } : {}),
  });
  if (process.env.SCAN_BROWSER_COOKIES_JSON) await context.addCookies(JSON.parse(process.env.SCAN_BROWSER_COOKIES_JSON));
  return context;
}

export async function executeScan(scanId, { store, companyFilter = null,
  companyTimeoutMs = Number(process.env.SCAN_COMPANY_TIMEOUT_MS || 20_000),
  fallbackTimeoutMs = resolveFallbackTimeoutMs(),
  minResultsBeforeFallback = Number(process.env.SCAN_MIN_RESULTS_BEFORE_FALLBACK ?? 3),
  saveHtml = false } = {}) {
  const token = randomUUID();
  if (!await store.claimScan(scanId, token)) return;
  const progress = { companiesDone: 0, jobsFound: 0, jobsNew: 0, errorLog: [] };
  let browser;
  let successfulSources = 0;
  let heartbeat;
  let stopped = false;
  const active = async () => {
    const scan = await store.getScanRow(scanId);
    return !stopped && scan?.status === 'running' && scan.worker_token === token;
  };
  const heartbeatTick = async () => {
    try {
      if (!await store.heartbeat(scanId, token)) { stopped = true; await browser?.close().catch(() => {}); }
    } catch { stopped = true; await browser?.close().catch(() => {}); }
  };
  try {
    const config = await store.getScanRow(scanId);
    const scope = readCompanyScope(config);
    const criteria = readScanCriteriaSnapshot(config);
    const titleFilter = {
      positive: criteria?.titlePositive ?? parseArray(config.title_positive_json),
      negative: criteria?.titleNegative ?? parseArray(config.title_negative_json),
    };
    const scanScope = { location: criteria?.location ?? config.location_filter ?? '',
      maxResults: criteria?.maxResults ?? Number(config.max_results || 50) };
    const employmentForm = config.employment_form ?? criteria?.employmentForm ?? null;
    const selectedCompany = companyFilter ? resolveCompany(scope.companies, companyFilter) : null;
    if (companyFilter && !selectedCompany) throw new Error('命令行公司不在本次授权范围内，请重新确认。');
    const companies = selectedCompany ? [selectedCompany] : scope.companies;
    log(`scan ${scanId}: ${companies.map((company) => company.name).join(', ')}`);
    heartbeat = setInterval(() => { void heartbeatTick(); }, 1000);
    let context = null;
    const ensureBrowser = async () => {
      if (!browser) {
        browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--no-sandbox'],
          ...(process.env.SCAN_BROWSER_CHANNEL ? { channel: process.env.SCAN_BROWSER_CHANNEL } : {}) });
      }
      return browser;
    };
    const ensureBrowserContext = async () => {
      if (!context) context = await browserContext(await ensureBrowser());
      return context;
    };
    const searchContext = { titleFilter, location: scanScope.location, maxResults: scanScope.maxResults };

    const matchingJobs = (jobs) => applyEmploymentFormFilter(
      applyLocationFilter(applyDomesticLocationGuard(applyTitleFilter(jobs, titleFilter)), scanScope.location),
      employmentForm,
    );
    const insertJobs = async (jobs) => {
      const stats = { inserted: 0, deduped: 0 };
      for (const job of jobs) {
        if (progress.jobsNew >= scanScope.maxResults || !await active()) break;
        if (!job.url || !job.title) continue;
        const safeJob = { ...job, jd_snippet: isBlocked(job.jd_snippet) ? '' : job.jd_snippet,
          verification_status: isBlocked(job.jd_snippet) ? 'blocked_detail' : job.verification_status || 'verified_jd',
          match_confidence: job.match_confidence || classifyJobMatch(job).confidence || 'medium' };
        if (await store.insertScanJob(scanId, token, config.user_id, safeJob, makeDedupKey(job.url))) {
          progress.jobsFound++; progress.jobsNew++; stats.inserted++;
        } else if (await active()) { stats.deduped++; }
      }
      return stats;
    };

    const completedCompanies = new Set();
    for (const company of companies) {
      if (!await active()) return;
      const adapter = getAdapter(company.ats_type);
      const usesApi = Boolean(adapter.supportsAPI && adapter.fetchJobsAPI);
      const page = usesApi ? null : await (await ensureBrowserContext()).newPage();
      try {
        const jobs = await bounded(
          () => scanCompany(company, page, saveHtml, searchContext),
          companyTimeoutMs,
          () => page?.close().catch(() => {}),
        );
        if (!await active()) return;
        const authorizedJobs = jobs.filter((job) => !job.company || resolveCompany([company], job.company));
        const matched = matchingJobs(authorizedJobs).map((job) => ({ ...job, company: company.name,
          source_name: company.name, source_type: company.ats_type === 'custom' ? 'company_portal' : `ats_${company.ats_type}`,
          source_url: company.careers_url,
          source_metadata: { ...(job.source_metadata || {}), source_company: company.name, company_scope_hash: config.company_scope_hash } }));
        const stats = await insertJobs(matched);
        await store.recordSourceRun(scanId, token, config.user_id, { sourceName: company.name,
          sourceType: company.ats_type === 'custom' ? 'company_portal' : `ats_${company.ats_type}`,
          status: matched.length ? 'done' : 'empty', parsed: jobs.length, matched: matched.length, ...stats });
        successfulSources++;
      } catch (error) {
        if (!await active()) return;
        const message = error instanceof Error ? error.message : String(error);
        progress.errorLog.push({ company: company.name, error: message, level: 'ERROR' });
        await store.recordSourceRun(scanId, token, config.user_id, { sourceName: company.name,
          sourceType: company.ats_type === 'custom' ? 'company_portal' : `ats_${company.ats_type}`,
          status: isBlocked(message) ? 'blocked' : 'failed', error: message,
          blockedReason: isBlocked(message) ? message : '' });
      } finally { await page?.close().catch(() => {}); }
      progress.companiesDone++;
      completedCompanies.add(company.name);
      await store.updateProgress(scanId, token, progress);
      if (progress.jobsNew >= scanScope.maxResults) break;
    }
    for (const company of scope.companies) {
      if (completedCompanies.has(company.name)) continue;
      await store.recordSourceRun(scanId, token, config.user_id, { sourceName: company.name,
        sourceType: 'company_portal', status: 'skipped', attempted: 0,
        error: selectedCompany && company.name !== selectedCompany.name ? '命令行限制，本次未执行该公司' : '已达到岗位数量上限，本次未执行该公司' });
    }

    if (await active() && progress.jobsNew < minResultsBeforeFallback && progress.jobsNew < scanScope.maxResults) {
      const fallbackContext = await browserContext(await ensureBrowser());
      try {
        const fallback = await bounded(() => scanJobBoards(fallbackContext, titleFilter, {
          ...scanScope, companies, shouldContinue: active }), fallbackTimeoutMs, () => fallbackContext.close().catch(() => {}));
        if (!await active()) return;
        const authorized = fallback.jobs.flatMap((job) => {
          const company = resolveCompany(companies, job.company);
          return company ? [{ ...job, company: company.name,
            source_metadata: { ...(job.source_metadata || {}), company_scope_hash: config.company_scope_hash } }] : [];
        });
        const matched = matchingJobs(authorized);
        for (const run of fallback.sourceRuns) {
          const jobs = matched.filter((job) => job.source_name === run.sourceName);
          const stats = await insertJobs(jobs);
          await store.recordSourceRun(scanId, token, config.user_id, { ...run, matched: jobs.length, ...stats });
          if (['done', 'empty'].includes(run.status)) successfulSources++;
        }
        progress.errorLog.push(...fallback.errors);
      } catch (error) {
        if (!await active()) return;
        const raw = error instanceof Error ? error.message : String(error);
        const timedOut = isFallbackTimeoutError(error);
        const message = timedOut ? fallbackTimeoutMessage(fallbackTimeoutMs) : raw;
        progress.errorLog.push({ company: '招聘平台', error: message, level: timedOut ? 'WARN' : 'ERROR' });
        await store.recordSourceRun(scanId, token, config.user_id, { sourceName: '招聘平台', sourceType: 'job_board', status: timedOut ? 'timeout' : 'failed', error: message });
      } finally { await fallbackContext.close().catch(() => {}); }
    }
    if (progress.jobsNew === 0) progress.errorLog.push({ company: 'zero_result_strategy', level: 'INFO',
      error: '本次授权公司和已记录来源没有交付新岗位；请查看各来源状态，核对条件后重试。' });
    await store.finish(scanId, token, successfulSources > 0 ? 'done' : 'failed', progress);
  } catch (error) {
    progress.errorLog.push({ company: 'worker', error: error instanceof Error ? error.message : String(error), level: 'ERROR' });
    await store.finish(scanId, token, 'failed', progress);
  } finally {
    clearInterval(heartbeat);
    if (browser) await browser.close().catch(() => {});
  }
}

export async function runWorkerOnce(store, options = {}) {
  await store.recoverStaleScans();
  const pending = await store.getNextPendingScan();
  if (pending) await executeScan(pending.id, { ...options, store });
  return Boolean(pending);
}

async function main() {
  const args = process.argv.slice(2);
  const companyIndex = args.indexOf('--company');
  if (companyIndex >= 0 && !args[companyIndex + 1]) throw new Error('--company requires a company name');
  const options = { companyFilter: companyIndex >= 0 ? args[companyIndex + 1] : null, saveHtml: args.includes('--save-html') };
  const store = createScanStore();
  try {
    if (args.includes('--once')) {
      while (await runWorkerOnce(store, options)) { }
      return;
    }
    do {
      await runWorkerOnce(store, options);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    } while (true);
  } finally { await store.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error('Scan Worker fatal:', error); process.exitCode = 1; });
}
