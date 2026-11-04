import { afterEach, vi } from "vitest";
import { chromium } from "playwright";
import { createPostgresFixture } from "./postgres-fixture";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

export async function createScanWorkerFixture(jobs: Array<Record<string, unknown>> = []) {
  vi.resetModules();
  const fixture = await createPostgresFixture();
  cleanup.push(() => fixture.close());
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  const userId = "worker-fixture-owner";
  await repositories.users.create({ id: userId, username: userId, passwordHash: "synthetic", displayName: "Worker", email: "", role: "member", status: "active" });
  const contexts: Record<string, unknown>[] = [];
  const cookies: unknown[] = [];
  const browser = {
    newContext: async (options: Record<string, unknown>) => {
      contexts.push(options);
      return { newPage: async () => ({ close: async () => undefined }), close: async () => undefined,
        addCookies: async (values: unknown) => { cookies.push(values); } };
    },
    close: async () => undefined,
  };
  vi.spyOn(chromium, "launch").mockResolvedValue(browser as unknown as Awaited<ReturnType<typeof chromium.launch>>);
  const adapterPath = "../../../lib/scan/adapters/router.mjs";
  const boardPath = "../../../lib/scan/job-board-fallback.mjs";
  const { getAdapter } = await import(adapterPath);
  const boards = await import(boardPath);
  vi.spyOn(getAdapter("custom"), "fetchJobsPlaywright").mockResolvedValue(jobs);
  const fallback = vi.spyOn(boards, "scanJobBoards").mockResolvedValue({ jobs: [], errors: [], sourceRuns: [
    { sourceName: "BOSS直聘", sourceType: "job_board", status: "empty", attempted: 1, parsed: 0 },
  ] });
  const scans = await import("@/lib/scan-data");
  const worker = await import("../../../scripts/scan-worker.mjs");
  const store = worker.createScanStore();
  cleanup.push(() => store.close());
  const companies = [
    { name: "授权公司", careers_url: "https://careers.example.com", ats_type: "custom" },
    { name: "其他公司", careers_url: "https://other.example.com", ats_type: "custom" },
  ];
  return {
    fallback, contexts, cookies, database: fixture.database,
    async run(options: Partial<Parameters<typeof worker.executeScan>[1]> = {}) {
      const entry = await scans.createScanEntryForUser(userId, companies, ["授权公司"], { positive: ["AI产品经理"] }, { maxResults: 5 });
      await worker.executeScan(entry.scanId, { store, minResultsBeforeFallback: 3, ...options });
      return { status: await scans.getScanStatusForUser(entry.scanId, userId), jobs: (await scans.getScanJobsForRun(userId, entry.scanId)).jobs };
    },
  };
}
