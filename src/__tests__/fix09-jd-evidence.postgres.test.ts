import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX09_DATABASE_URL;
const databaseName = `fix09_evidence_${randomUUID().replaceAll("-", "")}`;
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let repositories: import("@/lib/data-repositories").DataRepositories;
let rootDir = "";
let created = false;
let cleaned = false;
let modelText = "简历已经记载SQL；复杂查询深度证据不足。Python尚未掌握。";
const jdText = "公司：纸鸢测试公司\n岗位：数据分析师\n杭州，薪资24–42K。负责经营分析、SQL查询、数据治理、数据清洗和跨团队合作，要求说明分析过程并用真实证据支持业务建议。";

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  vi.restoreAllMocks();
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
  } finally {
    try {
      if (created && /^fix09_evidence_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      if (rootDir) await rm(rootDir, { recursive: true, force: true });
    } finally { await admin?.end(); vi.unstubAllEnvs(); }
  }
}

describe.skipIf(!connectionString)("FIX-09 selected CV to persisted report and PDF", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") throw new Error("FIX-09 requires the dedicated PostgreSQL fixture on 45441");
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 3 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      rootDir = await mkdtemp(path.join(tmpdir(), "zhiyuan-fix09-"));
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix09-provider");
      vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres"); vi.stubEnv("AGENT_ARTIFACT_DIR", rootDir);
      application = await import("@/lib/postgres");
      repositories = (await import("@/lib/data-repositories")).getDataRepositories();
      const chromiumExecutable = process.env.FIX09_CHROMIUM_EXECUTABLE;
      if (chromiumExecutable) {
        if (!existsSync(chromiumExecutable)) throw new Error("FIX09_CHROMIUM_EXECUTABLE must point to an installed Chromium browser");
        vi.spyOn(await import("@/lib/server/chromium"), "findChromiumOptional").mockReturnValue(chromiumExecutable);
      }
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-09 fixture");
        const input = JSON.parse(String(init?.body));
        if (!String(input.messages?.[0]?.content).includes("求职评估引擎")) return Response.json({ choices: [{ message: { content: "{}" } }] });
        expect(input.messages[1].content).toContain("SQL查询和数据复核");
        expect(input.messages[1].content).not.toContain("v2只使用Excel");
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          company: "纸鸢测试公司", role: "数据分析师", overallScore: 4,
          scores: { a: 4, b: 4, c: 4, d: 4, e: 4, f: 4, g: "待核对" },
          blocks: { a: "岗位要求数据分析。", b: modelText, e: "保留个人协助边界，补充SQL复杂查询实例。" },
        }) } }] });
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  afterAll(cleanup);

  async function owner(withCv = true) {
    const principal = { userId: `fix09-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-09','active')", [principal.userId]);
    if (withCv) await repositories.cv.upsert(principal.userId, { activeVersion: "v2", versions: {
      v1: { id: "v1", label: "原始版", sections: [{ id: "skills", title: "技能", content: "本科毕业；SQL查询和数据复核；React正在学习；不会Python。只协助数据清洗，团队从5天降到2天。" }] },
      v2: { id: "v2", label: "新版", sections: [{ id: "skills", title: "技能", content: "v2只使用Excel" }] },
    } });
    return principal;
  }

  it("reads v1 while v2 is active, persists the source and exports the same facts in a real PDF", async () => {
    const principal = await owner();
    const { runDurableJDEvaluation } = await import("@/lib/server/durable-jd-evaluation");
    const result = await runDurableJDEvaluation(principal, { jdText, cvVersion: "v1", cvText: "篡改文本：没有SQL" });
    const read = await (await import("@/lib/agent/runtime/agent-read-service")).getAgentReadService().getReport(principal, result.reportNum);
    const persisted = JSON.parse(read!.blocks_json);
    expect(persisted.b.content).toContain("本人简历 v1");
    expect(persisted.b.content).toContain("SQL");
    expect(persisted.b.content).not.toMatch(/没有SQL|缺少SQL|精通Python/);
    expect(persisted.d.content).toContain("24000–42000 元/月");
    expect(persisted.d.content).toContain("33000");
    const artifact = await (await import("@/lib/server/report-pdf-service")).createReportPdfArtifact(principal, result.reportNum);
    const downloaded = await (await import("@/lib/server/export-artifact-service")).readExportArtifact(principal, artifact.artifactId);
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: downloaded!.bytes });
    try {
      const text = (await parser.getText()).text.replace(/\s/g, "");
      expect(text).toContain("本人简历v1");
      expect(text).toContain("Python尚未掌握");
      expect(text).toContain("33000");
      expect(text).not.toMatch(/没有SQL|精通Python/);
    } finally { await parser.destroy(); }
  }, 45_000);

  it("rejects missing or other-owner CV versions without writing a report or JD", async () => {
    const principal = await owner(false);
    const { runDurableJDEvaluation } = await import("@/lib/server/durable-jd-evaluation");
    await expect(runDurableJDEvaluation(principal, { jdText, cvVersion: "v1" })).rejects.toThrow("指定简历版本不存在");
    expect(await repositories.reports.list(principal.userId)).toHaveLength(0);
    expect(await repositories.jds.list(principal.userId)).toHaveLength(0);
  });

  it("rejects a repeatedly contradictory provider before persistence", async () => {
    const principal = await owner();
    modelText = "候选人没有SQL技能，精通Python。";
    const { runDurableJDEvaluation } = await import("@/lib/server/durable-jd-evaluation");
    await expect(runDurableJDEvaluation(principal, { jdText, cvVersion: "v1" })).rejects.toThrow("事实核对失败");
    expect(await repositories.reports.list(principal.userId)).toHaveLength(0);
    expect(await repositories.jds.list(principal.userId)).toHaveLength(0);
  });
});
