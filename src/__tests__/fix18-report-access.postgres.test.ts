import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: auth.getCurrentUser }));
let fixture: PostgresFixture;
let root = "";
const owner = "fix18-" + randomUUID();
beforeAll(async () => {
  fixture = await createPostgresFixture();
  root = await mkdtemp(path.join(tmpdir(), "zhiyuan-fix18-"));
  vi.stubEnv("AGENT_ARTIFACT_DIR", root);
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','FIX18','active')", [owner]);
  auth.getCurrentUser.mockResolvedValue({ userId: owner });
  await report(12, { a: "ORIGINAL" });
  const chromiumLocator = await import("@/lib/server/chromium");
  const executable = process.env.FIX18_CHROMIUM_EXECUTABLE || process.env.FIX09_CHROMIUM_EXECUTABLE || chromiumLocator.findChromiumOptional();
  if (!executable) throw new Error("真实 PDF 回归需要 Chromium；请设置 FIX18_CHROMIUM_EXECUTABLE 或安装 Playwright Chromium。");
  vi.spyOn(chromiumLocator, "findChromiumOptional").mockReturnValue(executable);
}, 40_000);
afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await fixture?.close(); if (root) await rm(root, { recursive: true, force: true }); });
async function report(num: number, blocks: unknown) {
  await fixture.database.query("INSERT INTO reports(user_id,report_num,date,company,role,archetype,overall_score,legitimacy,blocks_json,keywords_json) VALUES($1,$2,'2026-10-29','Same Company',$3,'builder',4,'normal',$4,'[]')", [owner, num, "Role " + num, JSON.stringify(blocks)]);
}
async function request(num: string, method = "GET", pdf = false) {
  const route = pdf ? await import("@/app/api/reports/[reportNum]/pdf/route") : await import("@/app/api/data/reports/[reportNum]/route");
  const handler = route[method as "GET"];
  return handler(new Request("http://localhost/api/data/reports/" + num, { method, ...(method === "PATCH" ? { body: JSON.stringify({ company: "MUST NOT CHANGE" }) } : {}) }), { params: Promise.resolve({ reportNum: num }) });
}

describe("FIX-18 exact report identity and readable PDF", () => {
  it.each(["12abc", "12.5", "0", "-1", "2147483648", "9007199254740992", " 12", "012"])("rejects malformed report identity %s on read, write, delete and download", async (num) => {
    for (const method of ["GET", "PATCH", "DELETE"]) expect((await request(num, method)).status).toBe(400);
    expect((await request(num, "GET", true)).status).toBe(400);
    const rows = (await fixture.database.query("SELECT company FROM reports WHERE user_id=$1", [owner])).rows;
    expect(rows.every((row) => row.company === "Same Company")).toBe(true);
  });
  it("returns a classified unreadable error and creates no artifact for empty or corrupt report bodies", async () => {
    const { createReportPdfArtifact } = await import("@/lib/server/report-pdf-service");
    for (const [index, blocks] of [{}, [], "{broken", { a: { content: 42 } }, { a: "  " }].entries()) {
      const num = 100 + index;
      await report(num, blocks);
      const detail = await request(String(num));
      expect(detail.status).toBe(422);
      expect(await detail.json()).toMatchObject({ success: false, code: "REPORT_UNREADABLE" });
      await expect(createReportPdfArtifact({ userId: owner }, num)).rejects.toMatchObject({ code: "REPORT_UNREADABLE" });
      expect((await request(String(num), "GET", true)).status).toBe(422);
    }
    expect(await readdir(root)).toEqual([]);
  });
  it("rejects raw malformed JSON from storage before generating any PDF artifact", async () => {
    await report(109, { a: "valid before corruption" });
    // Normal PG JSONB rejects invalid JSON. Inject a legacy/corrupt text envelope
    // only in this disposable database, then restore the original schema.
    await expect(fixture.database.query("UPDATE reports SET blocks_json=$1 WHERE user_id=$2 AND report_num=109", ["{broken", owner])).rejects.toMatchObject({ code: "22P02" });
    await fixture.database.query("ALTER TABLE reports ALTER COLUMN blocks_json TYPE TEXT USING blocks_json::text");
    try {
      await fixture.database.query("UPDATE reports SET blocks_json=$1 WHERE user_id=$2 AND report_num=109", ["{broken", owner]);
      for (const pdf of [false, true]) {
        const response = await request("109", "GET", pdf);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ success: false, code: "REPORT_UNREADABLE" });
      }
    } finally {
      await fixture.database.query("UPDATE reports SET blocks_json='{}' WHERE user_id=$1 AND report_num=109", [owner]);
      await fixture.database.query("ALTER TABLE reports ALTER COLUMN blocks_json TYPE JSONB USING blocks_json::jsonb");
    }
    expect(await readdir(root)).toEqual([]);
  });
  it("keeps authentication failures separate from internal read failures without leaking details", async () => {
    for (const message of ["Not authenticated", "Invalid or expired token", "Token has been revoked"]) {
      for (const pdf of [false, true]) {
        auth.getCurrentUser.mockRejectedValueOnce(new Error(message));
        expect((await request("12", "GET", pdf)).status).toBe(401);
      }
    }
    await fixture.database.query("ALTER TABLE reports RENAME TO fix18_reports_unavailable");
    try {
      for (const pdf of [false, true]) {
        const response = await request("12", "GET", pdf);
        expect(response.status).toBe(500);
        const payload = await response.text();
        expect(payload).not.toMatch(/relation|SELECT|fix18_reports|42P01|stack/i);
      }
    } finally { await fixture.database.query("ALTER TABLE fix18_reports_unavailable RENAME TO reports"); }
  });
  it("reads and downloads the precise same-company report, preserving legacy and object bodies", async () => {
    await report(201, { a: "FIRST_BODY", b: { content: "SQL 已记载，不会 Python", score: 3 }, d: "24000–42000 元/月；中位 33000" });
    await report(202, { a: { content: "SECOND_BODY", score: 4 }, b: "SQL evidence unique second" });
    await fixture.database.query("UPDATE reports SET keywords_json=$1 WHERE user_id=$2 AND report_num=201", [JSON.stringify("bad historical keywords"), owner]);
    await fixture.database.query("UPDATE reports SET keywords_json=$1 WHERE user_id=$2 AND report_num=202", [JSON.stringify(["SQL", null, 42]), owner]);
    const first = await (await request("201")).json();
    expect(first.data.role).toBe("Role 201");
    expect(first.contentState).toBe("partial");
    const firstPdf = await request("201", "GET", true);
    expect(firstPdf.status).toBe(200);
    const { PDFParse } = await import("pdf-parse");
    const firstParser = new PDFParse({ data: Buffer.from(await firstPdf.arrayBuffer()) });
    try {
      const text = (await firstParser.getText()).text.replace(/\s/g, "");
      expect(text).toContain("FIRST_BODY");
      expect(text).toContain("SQL已记载，不会Python");
      expect(text).toContain("24000–42000元/月；中位33000");
      expect(text).not.toContain("SECOND_BODY");
    } finally { await firstParser.destroy(); }
    const response = await request("202", "GET", true);
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(response.headers.get("x-content-sha256"));
    const parser = new PDFParse({ data: bytes });
    try {
      const text = (await parser.getText()).text.replace(/\s/g, "");
      expect(text).toContain("SECOND_BODY");
      expect(text).toContain("SQLevidenceuniquesecond");
      expect(text).not.toContain("FIRST_BODY");
      expect(text).toContain("正文不完整");
    } finally { await parser.destroy(); }
    auth.getCurrentUser.mockResolvedValueOnce({ userId: "other-owner" });
    expect((await request("202")).status).toBe(404);
    auth.getCurrentUser.mockResolvedValueOnce({ userId: "other-owner" });
    expect((await request("202", "GET", true)).status).toBe(404);
    expect((await request("9999")).status).toBe(404);
    expect((await request("2147483647")).status).toBe(404);
  }, 45_000);
  it("exports every A–G block from a complete report with matching artifact bytes and source receipt", async () => {
    const blocks = {
      a: "FULL_REPORT_A_203 职位概览",
      b: { content: "FULL_REPORT_B_203 SQL 已记载，不会 Python", score: 4 },
      c: "FULL_REPORT_C_203 职级策略",
      d: { content: "FULL_REPORT_D_203 24000–42000 元/月；中位 33000", score: 3 },
      e: "FULL_REPORT_E_203 定制方案",
      f: "FULL_REPORT_F_203 面试准备",
      g: "FULL_REPORT_G_203 合法性风险",
    };
    await report(203, blocks);
    const detail = await (await request("203")).json();
    expect(detail).toMatchObject({ success: true, contentState: "complete", missingBlocks: [] });
    expect(JSON.parse(detail.data.blocks_json)).toEqual(blocks);
    const response = await request("203", "GET", true);
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(response.headers.get("x-content-sha256"));
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: bytes });
    try {
      const text = (await parser.getText()).text.replace(/\s/g, "");
      for (const key of ["A", "B", "C", "D", "E", "F", "G"]) expect(text).toContain(`FULL_REPORT_${key}_203`);
      expect(text).toContain("SQL已记载，不会Python");
      expect(text).toContain("24000–42000元/月；中位33000");
      expect(text).not.toContain("正文不完整");
      expect(text).not.toContain("FIRST_BODY");
      expect(text).not.toContain("SECOND_BODY");
    } finally { await parser.destroy(); }
    const { readExportArtifact } = await import("@/lib/server/export-artifact-service");
    const artifactId = response.headers.get("x-agent-artifact-id");
    expect(artifactId).toBeTruthy();
    const artifact = await readExportArtifact({ userId: owner }, artifactId!);
    expect(artifact?.bytes).toEqual(bytes);
    expect(artifact?.record.source).toMatchObject({ type: "jd_report", reportNum: 203 });
  }, 45_000);
});
