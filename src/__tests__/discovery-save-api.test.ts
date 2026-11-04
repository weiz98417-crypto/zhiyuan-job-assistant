import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

type ServerDbModule = PostgresFixture;
type DiscoveryJdRoute = typeof import("@/app/api/scan/jobs/[id]/jd/route");
type DataJdsRoute = typeof import("@/app/api/data/jds/route");

const TEST_USER_ID = "user-discovery-save";

let dataDir: string | null = null;
let serverDb: ServerDbModule | null = null;

async function loadRouteHarness() {
  vi.resetModules();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyuan-discovery-save-"));
  process.env.DATA_DIR = dataDir;
  process.env.DB_DRIVER = "postgres";

  vi.doMock("@/lib/auth", () => ({
    getCurrentUser: async () => ({
      userId: TEST_USER_ID,
      username: "discovery-save-user",
      role: "member",
      tokenVersion: 0,
    }),
  }));

  serverDb = await createPostgresFixture();
  const route = await import("@/app/api/scan/jobs/[id]/jd/route");
  const dataJdsRoute = await import("@/app/api/data/jds/route");
  const db = serverDb.database;
  (await db.query("INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0) RETURNING id", [TEST_USER_ID, "discovery-save-user", "hash", "Discovery Save User", "member", "active"]));
  (await db.query("INSERT INTO scan_queue (id, user_id, status) VALUES ($1, $2, $3) RETURNING id", ["scan-save-1", TEST_USER_ID, "done"]));
  return { db, route, dataJdsRoute };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/auth");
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

async function insertScanJob(db: PostgresFixture["database"], overrides: Partial<{
  company: string;
  title: string;
  url: string;
  dedupKey: string;
}> = {}) {
  const company = overrides.company || "深圳样例科技";
  const title = overrides.title || "AI 产品经理";
  const url = overrides.url || "https://jobs.example.com/detail/ai-product-manager";
  const dedupKey = overrides.dedupKey || `scan-job-${Date.now()}-${Math.random()}`;
  const result = (await db.query(`
    INSERT INTO scan_jobs (scan_id, user_id, company, title, url, location, department, jd_snippet, status, dedup_key)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
   RETURNING id`, ["scan-save-1", TEST_USER_ID, company, title, url, "深圳", "产品部", "", "viewed", dedupKey]));
  return Number(result.rows[0].id);
}

async function postSave(route: DiscoveryJdRoute, jobId: number, body: Record<string, unknown>) {
  const request = new Request(`http://localhost/api/scan/jobs/${jobId}/jd`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return route.POST(request as never, { params: Promise.resolve({ id: String(jobId) }) });
}

describe("Discovery save-from-JD API", () => {
  it("does not offer or save a 51job verification page as JD body", async () => {
    const { db, route } = await loadRouteHarness();
    const jobId = await insertScanJob(db, { url: "https://jobs.51job.com/example/123" });
    const challengeHtml = `<html><head><title>滑动验证页面</title></head><body><main>请完成滑动验证，拖动滑块到最右侧后继续访问。${"验证后即可查看职位详情。".repeat(20)}</main></body></html>`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(challengeHtml, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    })));

    const preview = await route.GET(new Request(`http://localhost/api/scan/jobs/${jobId}/jd`) as never, {
      params: Promise.resolve({ id: String(jobId) }),
    });
    const previewJson = await preview.json();
    expect(previewJson.success).toBe(true);
    expect(previewJson.data.fetched).toBeNull();
    expect(previewJson.data.error).toContain("人机验证");

    const save = await postSave(route, jobId, {});
    const saveJson = await save.json();
    expect(save.status).toBe(422);
    expect(saveJson.error).toContain("人机验证");

    const stalePreviewSave = await postSave(route, jobId, { jdBody: "请完成滑动验证，拖动滑块到最右侧后继续访问。".repeat(5) });
    expect(stalePreviewSave.status).toBe(422);
    const stored = (await db.query("SELECT COUNT(*) AS count FROM jds WHERE user_id = $1", [TEST_USER_ID])).rows[0] as { count: number };
    expect(stored.count).toBe(0);
  });

  it("verifies read-back after direct JD create and update", async () => {
    const { db, dataJdsRoute } = await loadRouteHarness();
    const jdBody = "岗位职责：负责 AI 产品规划、需求分析、Agent 场景落地、数据指标建设和跨团队项目推进。任职要求：熟悉 LLM 应用和产品交付。";

    const createResponse = await dataJdsRoute.POST(new Request("http://localhost/api/data/jds", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        company: "深圳验证科技",
        role: "AI 产品经理",
        sourceType: "ocr",
        body: jdBody,
        keywords: ["AI产品", "Agent"],
      }),
    }));
    const createJson = await createResponse.json();

    expect(createResponse.status).toBe(200);
    expect(createJson.success).toBe(true);
    expect(createJson.jdReadBackVerified).toBe(true);
    expect(createJson.id).toBeGreaterThan(0);

    const updateResponse = await dataJdsRoute.PATCH(new Request("http://localhost/api/data/jds", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: createJson.id,
        company: "深圳验证科技",
        role: "高级 AI 产品经理",
        body: `${jdBody}\n加分项：有 RAG、评测体系或多智能体经验。`,
        keywords: ["AI产品", "Agent", "RAG"],
      }),
    }));
    const updateJson = await updateResponse.json();

    expect(updateResponse.status).toBe(200);
    expect(updateJson.success).toBe(true);
    expect(updateJson.jdReadBackVerified).toBe(true);
    expect(updateJson.data.role).toBe("高级 AI 产品经理");

    const jd = (await db.query("SELECT * FROM jds WHERE id = $1", [createJson.id])).rows[0] as { role: string; body: string } | undefined;
    expect(jd?.role).toBe("高级 AI 产品经理");
    expect(jd?.body).toContain("多智能体经验");
  });

  it("creates a discovery-sourced JD and marks the scan job saved", async () => {
    const { db, route, dataJdsRoute } = await loadRouteHarness();
    const jobId = await insertScanJob(db);
    const jdBody = "岗位职责：负责 AI 产品规划、需求拆解、Agent 场景落地和跨团队项目推进。任职要求：熟悉 LLM 应用、数据分析和产品交付。";

    const response = await postSave(route, jobId, {
      jdBody,
      company: "深圳样例科技",
      role: "AI 产品经理",
      evaluate: false,
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.reused).toBe(false);
    expect(json.jdId).toBeGreaterThan(0);

    const jd = (await db.query("SELECT * FROM jds WHERE id = $1", [json.jdId])).rows[0] as { source_type: string; source_url: string; body: string } | undefined;
    const job = (await db.query("SELECT jd_id, status, last_error FROM scan_jobs WHERE id = $1", [jobId])).rows[0] as { jd_id: number; status: string; last_error: string };
    expect(jd?.source_type).toBe("discovery");
    expect(jd?.source_url).toBe("https://jobs.example.com/detail/ai-product-manager");
    expect(jd?.body).toBe(jdBody);
    expect(job.jd_id).toBe(json.jdId);
    expect(job.status).toBe("saved");
    expect(job.last_error).toBe("");

    const listResponse = await dataJdsRoute.GET(new Request("http://localhost/api/data/jds"));
    const listJson = await listResponse.json();
    expect(listResponse.status).toBe(200);
    expect(listJson.data.some((item: { id: number; sourceType: string }) => item.id === json.jdId && item.sourceType === "discovery")).toBe(true);
  });

  it("reuses an existing discovery JD and marks the scan job evaluating", async () => {
    const { db, route } = await loadRouteHarness();
    const url = "https://jobs.example.com/detail/agent-product-manager";
    const existingJdId = (await db.query(`
      INSERT INTO jds (company, role, source_type, source_url, body, keywords_json)
      VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`, ["杭州样例智能", "Agent 产品经理", "discovery", url, "已有 JD 正文：负责 Agent 产品规划、LLM 应用落地和数据分析。", "[]"])).rows[0].id;
    const jobId = await insertScanJob(db, {
      company: "杭州样例智能",
      title: "Agent 产品经理",
      url,
      dedupKey: "agent-product-manager-url",
    });

    const response = await postSave(route, jobId, {
      jdBody: "新的粘贴正文不同，但 URL 已经存在，应复用已有 JD，避免 Discovery 重复沉淀同一个岗位。",
      company: "杭州样例智能",
      role: "Agent 产品经理",
      evaluate: true,
    });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.reused).toBe(true);
    expect(json.jdId).toBe(Number(existingJdId));

    const job = (await db.query("SELECT jd_id, status, last_error FROM scan_jobs WHERE id = $1", [jobId])).rows[0] as { jd_id: number; status: string; last_error: string };
    expect(job.jd_id).toBe(Number(existingJdId));
    expect(job.status).toBe("evaluating");
    expect(job.last_error).toBe("");
  });
});
