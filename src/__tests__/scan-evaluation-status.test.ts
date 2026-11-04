import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_USER_ID = "scan-evaluation-status-user";
let dataDir: string | null = null;
let serverDb: PostgresFixture | null = null;

async function loadHarness() {
  vi.resetModules();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyuan-scan-evaluation-status-"));
  process.env.DATA_DIR = dataDir;
  process.env.DB_DRIVER = "postgres";

  serverDb = await createPostgresFixture();
  const scanData = await import("@/lib/scan-data");
  const db = serverDb.database;
  (await db.query("INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)", [TEST_USER_ID, "scan-evaluation-status-user", "hash", "Scan Evaluation Status User", "member", "active"]));
  (await db.query("INSERT INTO scan_queue (id, user_id, status) VALUES ($1, $2, $3)", ["scan-status-1", TEST_USER_ID, "done"]));
  return { db, scanData };
}

afterEach(async () => {
  if (serverDb) {
    await serverDb.close();
    serverDb = null;
  }
  vi.resetModules();
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  }
  delete process.env.DATA_DIR;
  delete process.env.DB_DRIVER;
});

describe("discovery evaluation status write-back", () => {
  it("marks linked saved/evaluating jobs evaluated after a successful evaluation", async () => {
    const { db, scanData } = await loadHarness();
    const jdId = Number((await db.query(`
      INSERT INTO jds (user_id, company, role, source_type, source_url, body, keywords_json)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`, [TEST_USER_ID, "纸鸢科技", "AI 产品经理", "discovery", "https://jobs.example.com/ai-pm", "岗位职责：负责 AI 产品规划、用户研究、Agent 场景落地和跨团队交付。任职要求：熟悉 LLM 应用。", "[]"])).rows[0].id);
    const insertJob = async (status: string, suffix: string) => (await db.query(`
      INSERT INTO scan_jobs (scan_id, user_id, company, title, url, jd_id, status, dedup_key)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, ["scan-status-1", TEST_USER_ID, "纸鸢科技", "AI 产品经理", `https://jobs.example.com/ai-pm/${suffix}`, jdId, status, `status-${suffix}`]));

    await insertJob("evaluating", "evaluating");
    await insertJob("saved", "saved");
    await insertJob("dismissed", "dismissed");

    const result = await scanData.markScanJobsEvaluatedForJdForUser(jdId, TEST_USER_ID);
    expect(result.updated).toBe(2);

    const rows = (await db.query("SELECT status FROM scan_jobs WHERE jd_id = $1 ORDER BY id", [jdId])).rows as Array<{ status: string }>;
    expect(rows.map((row) => row.status)).toEqual(["evaluated", "evaluated", "dismissed"]);
  });

  it("does not mutate a job when the source JD id is invalid", async () => {
    const { scanData } = await loadHarness();
    await expect(scanData.markScanJobsEvaluatedForJdForUser(0, TEST_USER_ID)).resolves.toEqual({ updated: 0 });
  });
});
