import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { Pool } from "pg";
import { NextRequest } from "next/server";
import { chromium } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX13_DATABASE_URL;
const databaseName = `fix13_scope_${randomUUID().replaceAll("-", "")}`;
let admin: Pool;
let independent: Pool;
let application: typeof import("@/lib/postgres");
let scans: typeof import("@/lib/scan-data");
let created = false;
let server: Server;
let portalUrl: string;
const requested: string[] = [];
const auth = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/scan-auth", () => ({ getCurrentScanUserId: async () => auth.userId, isScanAuthError: () => false }));
vi.mock("child_process", () => ({ spawn: vi.fn(() => ({ unref: vi.fn() })) }));

describe.skipIf(!connectionString)("FIX-13 company scope through the scan queue", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") throw new Error("FIX-13 requires dedicated PostgreSQL on 45441");
    admin = new Pool({ connectionString: target.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    target.pathname = `/${databaseName}`;
    independent = new Pool({ connectionString: target.toString(), max: 2 });
    await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    vi.stubEnv("DB_DRIVER", "postgres");
    vi.stubEnv("DATABASE_URL", target.toString());
    application = await import("@/lib/postgres");
    scans = await import("@/lib/scan-data");
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    vi.stubEnv("SCAN_MIN_RESULTS_BEFORE_FALLBACK", "0");
    vi.stubEnv("SCAN_BROWSER_CHANNEL", "chrome");
    server = createServer((request, response) => {
      requested.push(request.url || "");
      if (request.url?.includes("/broken")) { request.socket.destroy(); return; }
      if (request.url?.includes("/timeout")) {
        setTimeout(() => response.end("late"), 8000).unref();
        return;
      }
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(request.url?.includes("/empty") ? "<p>没有岗位</p>" : `<a href="/job${request.url}">AI产品经理</a>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    portalUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }, 30_000);

  afterEach(async () => {
    if (independent) await independent.query("UPDATE scan_queue SET status='canceled' WHERE status IN ('pending','running')");
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await independent?.end();
    await application?.getPostgresPool().end();
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin?.end();
    vi.unstubAllEnvs();
  });

  async function owner() {
    const userId = `fix13-${randomUUID()}`;
    await independent.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX13','active')", [userId]);
    return userId;
  }

  async function runWorker(scanId: string, options: Partial<import("../../scripts/scan-worker.mjs").ScanWorkerOptions> = {}) {
    const worker = await import("../../scripts/scan-worker.mjs");
    const store = worker.createScanStore();
    try { await worker.executeScan(scanId, { store, ...options }); } finally { await store.close(); }
  }

  const source = (name: string, suffix = randomUUID()) => ({ name, careers_url: `${portalUrl}/${suffix}`, ats_type: "custom" });

  it("freezes the selected company and its source configuration, resolves exact aliases and survives refresh", async () => {
    const userId = await owner();
    const companies = [
      { name: "腾讯", aliases: ["Tencent"], careers_url: "https://careers.tencent.com", ats_type: "custom" },
      { name: "网易", careers_url: "https://hr.163.com", ats_type: "custom" },
    ];
    const run = await scans.createScanEntryForUser(userId, companies, ["Tencent"], { positive: ["产品经理"] });
    expect(run).toMatchObject({ conflict: false, companiesTotal: 1 });
    const stored = (await independent.query("SELECT * FROM scan_queue WHERE id=$1", [run.scanId])).rows[0];
    expect(stored.company_scope_json).toMatchObject({ version: 1, selection: "explicit", companies: [companies[0]] });
    const refreshed = await scans.getScanStatusForUser(run.scanId, userId);
    expect(refreshed).toMatchObject({ companiesTotal: 1, companyScope: { companies: [companies[0]] } });
    expect(await scans.getScanStatusForUser(run.scanId, "other-owner")).toBeNull();
    expect((await scans.getScanHistoryForUser(userId, {})).history).toContainEqual(expect.objectContaining({
      scanId: run.scanId, companiesTotal: 1, companyScope: { version: 1, selection: "explicit", requestedNames: ["Tencent"],
        companies: [expect.objectContaining(companies[0])] },
    }));
  });

  it("runs only the persisted source through the real Worker and delivers matching jobs and a terminal status", async () => {
    const userId = await owner();
    const run = await scans.createScanEntryForUser(userId, [
      { name: "授权公司", careers_url: `${portalUrl}/authorized`, ats_type: "custom" },
      { name: "其他公司", careers_url: `${portalUrl}/forbidden`, ats_type: "custom" },
    ], ["授权公司"], { positive: ["AI产品经理"] });
    const worker = await import("../../scripts/scan-worker.mjs");
    const store = worker.createScanStore();
    try {
      await worker.executeScan(run.scanId, { store });
      expect(requested).toContain("/authorized");
      expect(requested).not.toContain("/forbidden");
      const status = await scans.getScanStatusForUser(run.scanId, userId);
      expect(status).toMatchObject({ status: "done", companiesTotal: 1, companiesDone: 1, jobsNew: 1,
        companies: [expect.objectContaining({ name: "授权公司", status: "done", inserted: 1 })] });
      const jobs = await scans.getScanJobsForRun(userId, run.scanId);
      expect(jobs.jobs).toEqual([expect.objectContaining({ company: "授权公司", title: "AI产品经理", source_name: "授权公司" })]);
    } finally { await store.close(); }
  }, 30_000);

  it("distinguishes an empty selection from an omitted selection and rejects unknown or ambiguous aliases without a queue row", async () => {
    const userId = await owner();
    const companies = [source("甲公司"), source("乙公司")];
    for (const names of [[], ["未知公司"], ["甲"]]) {
      await expect(scans.createScanEntryForUser(userId, companies, names)).rejects.toThrow(/公司/);
    }
    await expect(scans.createScanEntryForUser(userId, companies.map((company) => ({ ...company, aliases: ["重名"] })), ["重名"]))
      .rejects.toThrow(/唯一/);
    expect((await independent.query("SELECT id FROM scan_queue WHERE user_id=$1", [userId])).rowCount).toBe(0);
    const run = await scans.createScanEntryForUser(userId, companies, undefined, { positive: ["AI产品经理"] });
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ companiesTotal: 2, companyScope: { selection: "configured", companies } });
    await scans.cancelScanForUser(run.scanId, userId);
  });

  it("keeps repeated and concurrent requests on the same task and returns HTTP 409 with that task id", async () => {
    const userId = await owner();
    const companies = [source("腾讯"), source("网易")];
    const runs = await Promise.all([scans.createScanEntryForUser(userId, companies, ["腾讯"]), scans.createScanEntryForUser(userId, companies, ["网易"])]);
    expect(new Set(runs.map((run) => run.scanId)).size).toBe(1);
    expect(runs.filter((run) => !run.conflict)).toHaveLength(1);
    auth.userId = userId;
    const { POST } = await import("@/app/api/scan/route");
    const response = await POST(new NextRequest("http://localhost/api/scan", { method: "POST", body: JSON.stringify({ titleKeywords: ["产品经理"] }) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ existingScanId: runs[0].scanId });
    await scans.cancelScanForUser(runs[0].scanId, userId);
  });

  it("preserves the original requested total when the result cap stops further company work", async () => {
    const userId = await owner();
    const companies = [source("甲公司"), source("乙公司")];
    const run = await scans.createScanEntryForUser(userId, companies, ["甲公司", "乙公司"], { positive: ["AI产品经理"] }, { maxResults: 1 });
    await runWorker(run.scanId);
    const status = await scans.getScanStatusForUser(run.scanId, userId);
    expect(status).toMatchObject({ status: "done", companiesTotal: 2, companiesDone: 1, jobsNew: 1 });
    expect(status?.companies).toContainEqual(expect.objectContaining({ name: "乙公司", status: "skipped" }));
    expect(requested).not.toContain(new URL(companies[1].careers_url).pathname);
  }, 30_000);

  it("finishes a multi-company run despite a source timeout, delivers the successful source and records both outcomes", async () => {
    const userId = await owner();
    const companies = [source("超时公司", `timeout/${randomUUID()}`), source("成功公司")];
    const run = await scans.createScanEntryForUser(userId, companies, companies.map((company) => company.name), { positive: ["AI产品经理"] });
    await runWorker(run.scanId, { companyTimeoutMs: 4500 });
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "done", companiesTotal: 2, companiesDone: 2, jobsNew: 1,
      companies: [expect.objectContaining({ name: "超时公司", status: "failed" }), expect.objectContaining({ name: "成功公司", status: "done" })] });
    expect((await scans.getScanJobsForRun(userId, run.scanId)).jobs).toEqual([expect.objectContaining({ company: "成功公司" })]);
  }, 30_000);

  it("reports a failed terminal status when all sources fail instead of reporting completion", async () => {
    const userId = await owner();
    const run = await scans.createScanEntryForUser(userId, [source("损坏来源", `broken/${randomUUID()}`)]);
    await runWorker(run.scanId);
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "failed", companiesTotal: 1, companiesDone: 1, jobsNew: 0 });
  }, 30_000);

  it("refuses a legacy or damaged scope before any network request and does not affect another running task", async () => {
    const userId = await owner();
    const legacy = randomUUID();
    await independent.query("INSERT INTO scan_queue(id,user_id,status,companies_total) VALUES($1,$2,'pending',1)", [legacy, userId]);
    const other = randomUUID();
    await independent.query("INSERT INTO scan_queue(id,user_id,status,worker_token) VALUES($1,$2,'running','other-token')", [other, userId]);
    const before = requested.length;
    await runWorker(legacy);
    expect(requested.length).toBe(before);
    expect(await scans.getScanStatusForUser(legacy, userId)).toMatchObject({ status: "failed", companies: [expect.objectContaining({ error: expect.stringContaining("重新确认") })] });
    expect((await independent.query("SELECT status FROM scan_queue WHERE id=$1", [other])).rows[0].status).toBe("running");
    await scans.cancelScanForUser(other, userId);
    const run = await scans.createScanEntryForUser(userId, [source("甲公司")]);
    await independent.query("UPDATE scan_queue SET company_scope_hash='damaged' WHERE id=$1", [run.scanId]);
    await runWorker(run.scanId);
    expect(requested.length).toBe(before);
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "failed" });
  });

  it("does not create a default scan when --once finds no pending task", async () => {
    const worker = await import("../../scripts/scan-worker.mjs");
    const store = worker.createScanStore();
    const before = await independent.query("SELECT count(*) FROM scan_queue");
    try { await worker.runWorkerOnce(store); } finally { await store.close(); }
    expect((await independent.query("SELECT count(*) FROM scan_queue")).rows).toEqual(before.rows);
  });

  it("prevents another owner from canceling, then drops late source output after the owner cancels", async () => {
    const userId = await owner();
    const company = source("取消测试");
    const run = await scans.createScanEntryForUser(userId, [company], undefined, { positive: ["AI产品经理"] });
    const pending = runWorker(run.scanId);
    for (let attempt = 0; attempt < 200 && !requested.includes(new URL(company.careers_url).pathname); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(requested).toContain(new URL(company.careers_url).pathname);
    expect(await scans.cancelScanForUser(run.scanId, "other-owner")).toEqual({ success: false });
    expect(await scans.cancelScanForUser(run.scanId, userId)).toEqual({ success: true });
    await pending;
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "canceled", jobsNew: 0 });
    expect((await scans.getScanJobsForRun(userId, run.scanId)).jobs).toEqual([]);
  }, 30_000);

  it("reconciles committed results when cancellation wins before the next progress update and rejects every late write", async () => {
    const userId = await owner();
    const company = source("取消竞态");
    const run = await scans.createScanEntryForUser(userId, [company]);
    const worker = await import("../../scripts/scan-worker.mjs");
    const store = worker.createScanStore();
    try {
      await store.claimScan(run.scanId, "cancel-race");
      expect(await store.insertScanJob(run.scanId, "cancel-race", userId,
        { company: company.name, title: "已落库岗位", url: `${portalUrl}/${randomUUID()}` }, randomUUID())).toBe(true);
      await scans.cancelScanForUser(run.scanId, userId);
      expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "canceled", jobsNew: 1, jobsFound: 1 });
      expect(await store.insertScanJob(run.scanId, "cancel-race", userId,
        { company: company.name, title: "迟到岗位", url: `${portalUrl}/${randomUUID()}` }, randomUUID())).toBe(false);
      expect(await store.recordSourceRun(run.scanId, "cancel-race", userId, { sourceName: company.name, status: "done" })).toBe(false);
      expect(await store.finish(run.scanId, "cancel-race", "done", { companiesDone: 1, jobsFound: 2, jobsNew: 2, errorLog: [] })).toBe(false);
      expect((await scans.getScanJobsForRun(userId, run.scanId)).jobs).toEqual([expect.objectContaining({ title: "已落库岗位" })]);
    } finally { await store.close(); }
  });

  it("recovers interrupted work to an explicit failure, fences the previous worker and leaves its original scope intact", async () => {
    const userId = await owner();
    const company = source("重启测试");
    const run = await scans.createScanEntryForUser(userId, [company]);
    const worker = await import("../../scripts/scan-worker.mjs");
    const store = worker.createScanStore();
    try {
      expect(await store.claimScan(run.scanId, "old-worker")).toBe(true);
      expect(await store.claimScan(run.scanId, "new-worker")).toBe(false);
      await independent.query("UPDATE scan_queue SET updated_at=now()-interval '2 minutes' WHERE id=$1", [run.scanId]);
      expect(await store.recoverStaleScans()).toBe(1);
      expect(await store.heartbeat(run.scanId, "old-worker")).toBe(false);
      expect(await store.insertScanJob(run.scanId, "old-worker", userId,
        { company: company.name, title: "迟到岗位", url: `${portalUrl}/late` }, randomUUID())).toBe(false);
      expect(await store.recordSourceRun(run.scanId, "old-worker", userId, { sourceName: company.name, status: "done" })).toBe(false);
      expect(await store.finish(run.scanId, "old-worker", "done", { companiesDone: 1, jobsFound: 1, jobsNew: 1, errorLog: [] })).toBe(false);
      await worker.executeScan(run.scanId, { store });
      expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "failed", companyScope: { companies: [company] } });
      expect(requested).not.toContain(new URL(company.careers_url).pathname);
    } finally { await store.close(); }
  });

  it("limits a CLI restriction to the original scope and explicitly records companies not executed", async () => {
    const userId = await owner();
    const companies = [source("甲公司"), source("乙公司")];
    const run = await scans.createScanEntryForUser(userId, companies, undefined, { positive: ["AI产品经理"] });
    await runWorker(run.scanId, { companyFilter: "乙公司" });
    expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "done", companiesTotal: 2, companiesDone: 1, jobsNew: 1 });
    expect((await scans.getScanJobsForRun(userId, run.scanId)).jobs).toEqual([expect.objectContaining({ company: "乙公司" })]);
    expect(requested).not.toContain(new URL(companies[0].careers_url).pathname);
    const rejected = await scans.createScanEntryForUser(userId, companies, ["甲公司"]);
    await runWorker(rejected.scanId, { companyFilter: "乙公司" });
    expect(await scans.getScanStatusForUser(rejected.scanId, userId)).toMatchObject({ status: "failed", companiesTotal: 1, companiesDone: 0 });
  }, 30_000);

  it("uses company-specific fallback queries and delivers only authorized companies before applying the result cap", async () => {
    const launch = chromium.launch.bind(chromium);
    const queries: string[] = [];
    const userId = await owner();
    const company = { ...source("授权公司", `empty/${randomUUID()}`), aliases: ["Authorized Inc"] };
    const jobPath = `/job_detail/${randomUUID()}`;
    const jobUrl = `https://www.zhipin.com${jobPath}`;
    const spy = vi.spyOn(chromium, "launch").mockImplementation(async (options) => {
      const browser = await launch(options);
      const newContext = browser.newContext.bind(browser);
      vi.spyOn(browser, "newContext").mockImplementation(async (contextOptions) => {
        const context = await newContext(contextOptions);
        await context.route("**/*", async (route) => {
          const url = route.request().url();
          if (url.startsWith(portalUrl)) return route.continue();
          queries.push(decodeURIComponent(url));
          await route.fulfill({ contentType: "text/html; charset=utf-8", body: `
            <div class="job-card-wrapper"><a href="/job_detail/forbidden"><b class="job-name">AI产品经理</b></a><b class="company-name">未授权公司</b><b class="job-area">杭州</b></div>
            <div class="job-card-wrapper"><a href="${jobPath}"><b class="job-name">AI产品经理</b></a><b class="company-name">Authorized Inc</b><b class="job-area">杭州</b></div>` });
        });
        return context;
      });
      return browser;
    });
    try {
      const run = await scans.createScanEntryForUser(userId, [company], ["授权公司"], { positive: ["AI产品经理"] }, { maxResults: 1, location: "杭州" });
      await runWorker(run.scanId, { minResultsBeforeFallback: 3, fallbackTimeoutMs: 12_000 });
      expect(queries[0]).toContain("授权公司");
      expect((await scans.getScanJobsForRun(userId, run.scanId)).jobs).toEqual([
        expect.objectContaining({ company: "授权公司", url: jobUrl, source_name: "BOSS直聘" }),
      ]);
      expect(await scans.getScanStatusForUser(run.scanId, userId)).toMatchObject({ status: "done", companiesTotal: 1, companiesDone: 1, jobsNew: 1 });
    } finally { spy.mockRestore(); }
  }, 30_000);
});
