import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
let fixture: PostgresFixture | null = null;
let dataDir: string | null = null;
let POST: typeof import("@/app/api/report/save/route").POST;

async function load() {
  vi.resetModules();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "report-save-tx-"));
  process.env.DATA_DIR = dataDir;
  process.env.DB_DRIVER = "postgres";
  auth.getCurrentUser.mockResolvedValue({ userId: "report-owner", username: "report-owner", role: "member", tokenVersion: 0 });
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES('report-owner','report-owner','x','Owner','member','active')");
  POST = (await import("@/app/api/report/save/route")).POST;
}

function request(company = "Report Co") {
  return new Request("http://localhost/api/report/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    company, role: "PM", overallScore: 4, archetype: "Builder", legitimacy: "未知", blocks: {},
    jdText: "岗位职责：负责AI产品规划、需求分析与跨团队落地。任职要求：五年产品经验，熟悉数据产品和大模型应用，有完整项目推进经验。",
    keywords: ["AI"], actions: { saveJD: true, addToTracker: true },
  }) });
}

afterEach(async () => {
  await fixture?.close(); fixture = null; vi.resetModules();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = null; delete process.env.DATA_DIR; delete process.env.DB_DRIVER;
});

describe("JD report save transaction", () => {
  it("links the application to the inserted JD and allocates collision-free report numbers", async () => {
    await load();
    const firstResponse = await POST(request());
    expect(firstResponse.status).toBe(200);
    const firstBody = await firstResponse.json();
    const second = await POST(request("Report Co 2"));
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.data.reportNum).toBe(firstBody.data.reportNum + 1);
    const rows = await fixture!.database.query("SELECT a.company, a.jd_id AS application_jd_id, j.id AS linked_jd_id FROM applications a JOIN jds j ON j.company=a.company AND j.role=a.role WHERE a.user_id='report-owner'");
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((row: { application_jd_id: number | null; linked_jd_id: number }) => Number(row.application_jd_id) === Number(row.linked_jd_id))).toBe(true);
    const firstRow = rows.rows[0];
    const { getDataRepositories } = await import("@/lib/data-repositories");
    await getDataRepositories().jds.delete(Number(firstRow.linked_jd_id), "report-owner");
    const detached = await fixture!.database.query("SELECT jd_id FROM applications WHERE user_id='report-owner' AND company=$1", [firstRow.company]);
    expect(detached.rows[0].jd_id).toBeNull();
    const rebuilt = await POST(request(firstRow.company));
    expect(rebuilt.status).toBe(200);
    const relinked = await fixture!.database.query("SELECT a.jd_id, j.id AS linked_jd_id FROM applications a JOIN jds j ON j.company=a.company AND j.role=a.role WHERE a.user_id='report-owner' AND a.company=$1 ORDER BY j.id DESC LIMIT 1", [firstRow.company]);
    expect(Number(relinked.rows[0].jd_id)).toBe(Number(relinked.rows[0].linked_jd_id));
  });
});
