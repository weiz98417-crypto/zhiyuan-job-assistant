import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

// 这些用例串行做多次真实 PostgreSQL 往返；全量并行跑时容易超过默认 10s，放宽单测上限但不改断言。
vi.setConfig({ testTimeout: 30_000 });
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_USER_ID = "user-application-pipeline-evals";

let dataDir: string | null = null;
let serverDb: PostgresFixture | null = null;
let dataRepositories: typeof import("@/lib/data-repositories") | null = null;
let workflow: typeof import("@/lib/application-workflow") | null = null;
let insights: typeof import("@/lib/team-insights") | null = null;

async function loadHarness() {
  vi.resetModules();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyuan-pipeline-evals-"));
  process.env.DATA_DIR = dataDir;
  process.env.DB_DRIVER = "postgres";
  serverDb = await createPostgresFixture();
  dataRepositories = await import("@/lib/data-repositories");
  workflow = await import("@/lib/application-workflow");
  insights = await import("@/lib/team-insights");
  const db = serverDb.database;
  (await db.query("INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)", [TEST_USER_ID, "pipeline-eval-user", "hash", "Pipeline Eval User", "admin", "active"]));
  return { db, workflow, insights };
}

beforeEach(async () => {
  await loadHarness();
});

afterEach(async () => {
  if (serverDb) {
    await serverDb.close();
    serverDb = null;
  }
  workflow = null;
  insights = null;
  dataRepositories = null;
  vi.resetModules();
  if (dataDir) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  }
  delete process.env.DATA_DIR;
  delete process.env.DB_DRIVER;
});

describe("application Pipeline evals - baseline", () => {
  it("B1 trackApplication creates a server application with read-back event evidence", async () => {
    const result = await workflow!.trackApplication({
      company: "Acme AI",
      role: "AI Product Manager",
      score: 82,
      reportNum: 7,
      jdId: 4,
      sourceUrl: "https://jobs.example.com/acme-ai-pm",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(result).toMatchObject({ success: true, created: true });
    expect(result.data).toMatchObject({
      company: "Acme AI",
      role: "AI Product Manager",
      status: "evaluated",
      jd_id: 4,
      source_url: "https://jobs.example.com/acme-ai-pm",
    });
    expect(result.event).toMatchObject({ event_type: "tracked", to_status: "evaluated", source: "agent_chat" });
  });

  it("N-38 rejects an instruction fragment as company/role and creates no application", async () => {
    const before = await dataRepositories!.getDataRepositories().applications.list({ limit: 200 }, TEST_USER_ID);
    const result = await workflow!.trackApplication({
      company: "把刚才两轮面试的反馈写回投递",
      role: "数据分析师",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(result).toMatchObject({ success: false, created: false, updated: false, errorCategory: "need_user_input" });
    expect(result.data).toBeUndefined();
    const after = await dataRepositories!.getDataRepositories().applications.list({ limit: 200 }, TEST_USER_ID);
    expect(after.length).toBe(before.length);
  });

  it("F2-01 resolves the canonical application by normalized company + role, preferring the advanced record", async () => {
    const db = serverDb!.database;
    const insert = async (company: string, role: string, status: string) => Number((await db.query(
      "INSERT INTO applications(user_id,company,role,status) VALUES($1,$2,$3,$4) RETURNING id",
      [TEST_USER_ID, company, role, status],
    )).rows[0].id);
    const canonical = await insert("星澜网络科技有限公司", "电商数据分析师", "offer");
    await insert("星澜网络科技", "电商数据分析师", "evaluated");
    await insert("星澜", "数据分析师", "discarded");

    const resolved = await workflow!.resolveCanonicalApplication({
      company: "星澜网络科技",
      role: "电商数据分析师",
    }, TEST_USER_ID);
    expect(resolved.ambiguous).toBe(false);
    expect(resolved.application?.id).toBe(canonical);

    // 同级多候选必须返回 ambiguous，不能静默挑一条。
    await db.query("UPDATE applications SET status='evaluated' WHERE id=$1", [canonical]);
    const ambiguous = await workflow!.resolveCanonicalApplication({ company: "星澜网络科技" }, TEST_USER_ID);
    expect(ambiguous.ambiguous).toBe(true);
    expect(ambiguous.candidates.length).toBeGreaterThan(1);
  });

  it("B2 updateApplicationStatus records applied status plus transition event", async () => {
    const tracked = await workflow!.trackApplication({ company: "Byte Lake", role: "AI PM" }, TEST_USER_ID);
    const updated = await workflow!.updateApplicationStatus({
      id: tracked.data!.id,
      status: "applied",
      note: "Applied from AgentChat",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(updated).toMatchObject({ success: true });
    expect(updated.data).toMatchObject({ id: tracked.data!.id, status: "applied" });
    expect(updated.event).toMatchObject({ event_type: "status_changed", from_status: "evaluated", to_status: "applied" });
  });

  it("B2b links a reportNum-only application to the saved JD", async () => {
    const db = serverDb!.database;
    const jd = (await db.query(
      "INSERT INTO jds (user_id, company, role, source_type, source_url, body, keywords_json, report_id) VALUES ($1,$2,$3,'paste','','JD body','[]'::jsonb,7) RETURNING id",
      [TEST_USER_ID, "Report Link Co", "Data Analyst"],
    )).rows[0];
    const tracked = await workflow!.trackApplication({ company: "Report Link Co", role: "Data Analyst", reportNum: 7 }, TEST_USER_ID);
    expect(tracked.success).toBe(true);
    expect(tracked.data?.jd_id).toBe(jd.id);
  });

  it("N-40 appends a decision note without restating the status", async () => {
    const tracked = await workflow!.trackApplication({ company: "Decision Co", role: "Data Analyst", status: "offer", notes: "原备注" }, TEST_USER_ID);
    const updated = await workflow!.updateApplicationStatus({
      id: tracked.data!.id,
      appendNote: "本人最终决定：接受星澜 #7（19K×13），放弃麦禾 #8",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(updated).toMatchObject({ success: true });
    expect(updated.data).toMatchObject({ id: tracked.data!.id, status: "offer" });
    expect(updated.data!.notes).toContain("原备注");
    expect(updated.data!.notes).toContain("本人最终决定");
    expect(updated.event).toMatchObject({ event_type: "updated", from_status: "offer", to_status: "offer" });
  });

  it("keeps the previous notes when a status transition supplies a replacement-looking note", async () => {
    const tracked = await workflow!.trackApplication({
      company: "Note Preserve Co",
      role: "Data Analyst",
      status: "offer",
      notes: "原备注：冲刺投递、异地待确认、使用简历 v4",
    }, TEST_USER_ID);
    const updated = await workflow!.updateApplicationStatus({
      id: tracked.data!.id,
      status: "discarded",
      note: "本人放弃（非公司拒绝）",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(updated).toMatchObject({ success: true });
    expect(updated.data).toMatchObject({ id: tracked.data!.id, status: "discarded" });
    expect(updated.data!.notes).toContain("原备注：冲刺投递、异地待确认、使用简历 v4");
    expect(updated.data!.notes).toContain("本人放弃（非公司拒绝）");
    const metadata = JSON.parse(String(updated.event?.metadata_json || "{}"));
    expect(metadata).toMatchObject({
      previousNotes: "原备注：冲刺投递、异地待确认、使用简历 v4",
      noteMode: "append",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  it("only replaces notes when replaceNote is explicitly true", async () => {
    const tracked = await workflow!.trackApplication({
      company: "Note Replace Co",
      role: "Data Analyst",
      status: "offer",
      notes: "旧备注",
    }, TEST_USER_ID);
    const updated = await workflow!.updateApplicationStatus({
      id: tracked.data!.id,
      status: "discarded",
      note: "新备注",
      replaceNote: true,
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(updated.data!.notes).toBe("新备注");
    const metadata = JSON.parse(String(updated.event?.metadata_json || "{}"));
    expect(metadata).toMatchObject({ previousNotes: "旧备注", noteMode: "replace" });
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  it("updates notes even when the status does not change (F-10)", async () => {
    const tracked = await workflow!.trackApplication({ company: "Note Co", role: "PM", status: "offer", notes: "旧备注" }, TEST_USER_ID);
    const updated = await workflow!.updateApplicationStatus({
      id: tracked.data!.id,
      status: "offer",
      appendNote: "2026-12-09 已接受 Offer（补备注）",
      source: "agent_chat",
    }, TEST_USER_ID);

    expect(updated).toMatchObject({ success: true });
    expect(updated.data).toMatchObject({ id: tracked.data!.id, status: "offer" });
    expect(updated.data!.notes).toContain("旧备注");
    expect(updated.data!.notes).toContain("2026-12-09 已接受 Offer（补备注）");
    expect(updated.event).toMatchObject({ event_type: "updated", from_status: "offer", to_status: "offer" });

    // 相同追加再写一次仍是幂等，不新增事件。
    const again = await workflow!.updateApplicationStatus({ id: tracked.data!.id, status: "offer", appendNote: "2026-12-09 已接受 Offer（补备注）" }, TEST_USER_ID);
    expect(again.event).toBeUndefined();
    expect(again.data!.notes).toContain("旧备注");
    expect(again.data!.notes).toContain("2026-12-09 已接受 Offer（补备注）");
  });

  it("N-15 merges an Offer-accept shorthand into the existing application instead of creating a duplicate", async () => {
    const tracked = await workflow!.trackApplication({
      company: "星澜网络科技有限公司",
      role: "电商数据分析师",
      jdId: 11,
      status: "applied",
    }, TEST_USER_ID);

    const accepted = await workflow!.trackApplication({
      company: "星澜",
      role: "数据分析师",
      status: "offer",
      notes: "已接受 Offer",
    }, TEST_USER_ID);

    expect(accepted).toMatchObject({ success: true, created: false, updated: true });
    expect(accepted.data).toMatchObject({ id: tracked.data!.id, status: "offer", jd_id: 11 });
    const rows = await dataRepositories!.getDataRepositories().applications.list({}, TEST_USER_ID);
    expect(rows).toHaveLength(1);
    expect(accepted.event).toMatchObject({ event_type: "updated", to_status: "offer" });
  });

  it("N-15 asks for clarification when several similar applications match", async () => {
    // 直接落两行相似记录，避免 trackApplication 自身的合并逻辑把预置数据合成一条。
    const applications = dataRepositories!.getDataRepositories().applications;
    for (const [company, role] of [["星澜", "数据分析师"], ["星澜网络科技有限公司", "电商数据分析师"]]) {
      await applications.upsert({ num: 0, date: "2026-12-09", company, role, score: 0, status: "applied",
        pdf_generated: 0, report_path: "", notes: "", jd_id: null, metadata_json: "{}" }, TEST_USER_ID);
    }

    const ambiguous = await workflow!.trackApplication({ company: "星澜网络科技", role: "数据分析师", status: "offer" }, TEST_USER_ID);
    expect(ambiguous).toMatchObject({ success: false, ambiguous: true, errorCategory: "need_user_input" });
    const rows = await applications.list({}, TEST_USER_ID);
    expect(rows).toHaveLength(2);
  });

  it("N-15 does not merge a different company that only contains the short name", async () => {
    await workflow!.trackApplication({ company: "Concurrent identity", role: "PM" }, TEST_USER_ID);
    const created = await workflow!.trackApplication({ company: "Identity", role: "PM", status: "interview" }, TEST_USER_ID);
    expect(created).toMatchObject({ success: true, created: true });
    expect(created.data).toMatchObject({ company: "Identity", status: "interview" });
  });

  it("B3 team insights separates current distribution from event-backed history and independent business counts", async () => {
    await workflow!.trackApplication({ company: "Acme AI", role: "AI PM", score: 88 }, TEST_USER_ID);
    await workflow!.trackApplication({ company: "Data Harbor", role: "Data PM", score: 72 }, TEST_USER_ID);
    await workflow!.updateApplicationStatus({ company: "Acme AI", role: "AI PM", status: "applied" }, TEST_USER_ID);
    const data = await insights!.getTeamInsightsForSelectedDatabase();

    expect(data.pipelineFunnel.map((stage) => stage.stage)).toEqual([
      "discovered",
      "saved_jd",
      "evaluated",
      "tracked",
      "applied",
      "responded",
      "interview",
      "offer",
    ]);
    expect(data.pipelineFunnel.find((stage) => stage.stage === "tracked")?.count).toBe(2);
    expect(data.pipelineFunnel.find((stage) => stage.stage === "applied")?.count).toBe(1);
    expect(data.pipelineFunnel.every((stage) => stage.rateFromPrevious === null)).toBe(true);
    expect(data.currentDistribution.find((stage) => stage.stage === "evaluated")?.count).toBe(1);
    expect(data.currentDistribution.find((stage) => stage.stage === "applied")?.count).toBe(1);
    expect(data.historicalReach.stages.find((stage) => stage.stage === "evaluated")?.count).toBe(2);
    expect(data.historicalReach.stages.find((stage) => stage.stage === "applied")?.count).toBe(1);
  });

  it("B4 tracker reload sees an application created through the AgentChat Pipeline path", async () => {
    const tracked = await workflow!.trackApplication({
      company: "Hangzhou Agent Co",
      role: "AI Product Manager",
      score: 91,
      jdId: 44,
      sourceUrl: "https://jobs.example.cn/hangzhou-agent-ai-pm",
      source: "agent_chat",
    }, TEST_USER_ID);
    const rows = await dataRepositories!.getDataRepositories().applications.list({ limit: 50 }, TEST_USER_ID);

    expect(tracked.success).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: tracked.data!.id,
      company: "Hangzhou Agent Co",
      role: "AI Product Manager",
      jd_id: 44,
      source_url: "https://jobs.example.cn/hangzhou-agent-ai-pm",
    });
  });

  it("B5 evaluation report add-to-tracker creates or updates the same server application record", async () => {
    const first = await workflow!.trackApplication({
      company: "Report Bridge",
      role: "AI PM",
      score: 78,
      reportNum: 9001,
      source: "reports_page",
    }, TEST_USER_ID);
    const second = await workflow!.trackApplication({
      company: "report bridge",
      role: "AI PM",
      score: 85,
      reportNum: 9001,
      source: "report_save",
    }, TEST_USER_ID);
    const rows = await dataRepositories!.getDataRepositories().applications.list({ reportNum: 9001 }, TEST_USER_ID);

    expect(first.success).toBe(true);
    expect(second).toMatchObject({ success: true, updated: true });
    expect(second.data?.id).toBe(first.data?.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.data!.id, score: 85, num: first.data!.num, report_path: "/evaluate/reports?report=9001" });
    expect(rows[0].num).not.toBe(9001);
  });
});

describe("application Pipeline evals - boundary", () => {
  it("E1 missing company or role asks for clarification and does not create an empty application", async () => {
    const result = await workflow!.trackApplication({ company: "Acme AI" }, TEST_USER_ID);
    const count = (await serverDb!.database.query("SELECT COUNT(*) AS count FROM applications", [])).rows[0] as { count: number };

    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(count.count).toBe(0);
  });

  it("E2 duplicate company and role updates the existing application instead of creating duplicates", async () => {
    const first = await workflow!.trackApplication({ company: "Acme AI", role: "AI PM", score: 75 }, TEST_USER_ID);
    const second = await workflow!.trackApplication({ company: "acme ai", role: "AI PM", score: 86, jdId: 9 }, TEST_USER_ID);
    const rows = (await serverDb!.database.query("SELECT * FROM applications WHERE user_id = $1", [TEST_USER_ID])).rows as unknown[];

    expect(first.success).toBe(true);
    expect(second).toMatchObject({ success: true, updated: true });
    expect(second.data?.id).toBe(first.data?.id);
    expect(second.data).toMatchObject({ score: 86, jd_id: 9 });
    expect(rows).toHaveLength(1);
  });

  it("E3 ambiguous status update returns candidates and does not mutate a random record", async () => {
    await workflow!.trackApplication({ company: "Acme AI", role: "AI PM" }, TEST_USER_ID);
    await workflow!.trackApplication({ company: "Acme AI", role: "AI Platform PM" }, TEST_USER_ID);
    const result = await workflow!.updateApplicationStatus({ company: "Acme AI", status: "applied" }, TEST_USER_ID);
    const statuses = (await serverDb!.database.query("SELECT status FROM applications ORDER BY id", [])).rows as { status: string }[];

    expect(result).toMatchObject({ success: false, ambiguous: true, errorCategory: "need_user_input" });
    expect(result.candidates).toHaveLength(2);
    expect(statuses.map((row) => row.status)).toEqual(["evaluated", "evaluated"]);
  });

  it("E4 a legacy Evaluated current status does not invent a historical arrival event", async () => {
    (await serverDb!.database.query(`
      INSERT INTO applications (user_id, num, date, company, role, score, status, pdf_generated, report_path, notes)
      VALUES ($1, 1, date('now'), 'Legacy Co', 'PM', 80, 'Evaluated', 0, '', '')
    `, [TEST_USER_ID]));
    const data = await insights!.getTeamInsightsForSelectedDatabase();

    expect(data.pipelineFunnel.find((stage) => stage.stage === "tracked")?.count).toBe(1);
    expect(data.pipelineFunnel.find((stage) => stage.stage === "evaluated")?.count).toBe(1);
    expect(data.currentDistribution.find((stage) => stage.stage === "evaluated")?.count).toBe(1);
    expect(data.historicalReach.stages.find((stage) => stage.stage === "evaluated")?.count).toBe(0);
    expect(data.historicalReach.unknownApplications).toBe(1);
  });

  it("E5 team insights empty state uses zeros rather than mock data", async () => {
    const data = await insights!.getTeamInsightsForSelectedDatabase();

    expect(data.pipelineFunnel.every((stage) => stage.count === 0)).toBe(true);
    expect(data.marketSignals.directions).toEqual([]);
    expect(data.actionRecommendations[0].priority).toBe("low");
  });
});

describe("application Pipeline evals - regression", () => {
  it("R1 getApplicationContext returns events and next actions for a tracked application", async () => {
    const tracked = await workflow!.trackApplication({ company: "Acme AI", role: "AI PM" }, TEST_USER_ID);
    const context = await workflow!.getApplicationContext({ id: tracked.data!.id }, TEST_USER_ID);

    expect(context.application).toMatchObject({ id: tracked.data!.id, company: "Acme AI" });
    expect(context.events.length).toBeGreaterThan(0);
    expect(context.nextActions.map((action) => action.id)).toContain("apply");
  });

  it("R2 user isolation prevents another user from seeing or mutating applications", async () => {
    const otherUserId = "user-application-pipeline-other";
    (await serverDb!.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)", [otherUserId, "pipeline-other-user", "hash", "Pipeline Other User", "member", "active"]));
    const tracked = await workflow!.trackApplication({ company: "Private Co", role: "AI PM" }, TEST_USER_ID);
    const context = await workflow!.getApplicationContext({ id: tracked.data!.id }, otherUserId);
    const updated = await workflow!.updateApplicationStatus({ id: tracked.data!.id, status: "applied" }, otherUserId);

    expect(context.application).toBeUndefined();
    expect(context.needsClarification).toBe(true);
    expect(updated).toMatchObject({ success: false, errorCategory: "need_user_input" });
  });

  it("R3 JD evaluation persistence keeps read-back identifiers usable by Pipeline tracking", async () => {
    const repos = dataRepositories!.getDataRepositories();
    await repos.reports.upsert({
      report_num: 12345,
      date: "2026-07-07",
      company: "Persist Eval Co",
      role: "AI Product Manager",
      archetype: "AI产品",
      overall_score: 87,
      legitimacy: "credible",
      blocks_json: "{}",
      keywords_json: "[]",
    }, TEST_USER_ID);
    const report = await repos.reports.get(12345, TEST_USER_ID);
    const jdId = await repos.jds.insert({
      company: "Persist Eval Co",
      role: "AI Product Manager",
      source_type: "agent",
      source_url: "https://jobs.example.cn/persist-eval",
      body: "Persist Eval Co AI Product Manager ".repeat(20),
      keywords_json: "[]",
      report_id: 12345,
    }, TEST_USER_ID);
    const jd = await repos.jds.get(jdId, TEST_USER_ID);
    const tracked = await workflow!.trackApplication({
      company: report!.company,
      role: report!.role,
      score: report!.overall_score,
      reportNum: report!.report_num,
      jdId,
      sourceUrl: jd!.source_url,
      source: "persist_eval_regression",
    }, TEST_USER_ID);

    expect(report).toMatchObject({ report_num: 12345, company: "Persist Eval Co" });
    expect(jd).toMatchObject({ id: jdId, report_id: 12345 });
    expect(tracked).toMatchObject({ success: true, created: true });
    expect(tracked.data).toMatchObject({ num: 1, report_path: "/evaluate/reports?report=12345", jd_id: jdId, source_url: "https://jobs.example.cn/persist-eval" });
  });

  it("R4 job discovery evaluation path can save or reuse JD and add to Pipeline without duplicates", async () => {
    const repos = dataRepositories!.getDataRepositories();
    const jdBody = "Discovery AI Product Manager Hangzhou ".repeat(20);
    const sourceUrl = "https://search.example.cn/jobs/hz-ai-pm";
    const firstJdId = await repos.jds.insert({
      company: "Discovery Co",
      role: "AI Product Manager",
      source_type: "discovery",
      source_url: sourceUrl,
      body: jdBody,
      keywords_json: "[\"AI 产品经理\"]",
      report_id: undefined,
    }, TEST_USER_ID);
    const reusable = await repos.jds.findReusable({ source_url: sourceUrl, body: jdBody }, TEST_USER_ID);
    const firstTrack = await workflow!.trackApplication({
      company: "Discovery Co",
      role: "AI Product Manager",
      jdId: Number(reusable!.id),
      sourceUrl,
      source: "job_discovery",
      metadata: { scanJobId: 77 },
    }, TEST_USER_ID);
    const secondTrack = await workflow!.trackApplication({
      company: "discovery co",
      role: "AI Product Manager",
      jdId: Number(reusable!.id),
      sourceUrl,
      source: "job_discovery",
      metadata: { scanJobId: 77 },
    }, TEST_USER_ID);
    const rows = await repos.applications.list({ jdId: firstJdId }, TEST_USER_ID);

    expect(reusable?.id).toBe(firstJdId);
    expect(firstTrack).toMatchObject({ success: true, created: true });
    expect(secondTrack).toMatchObject({ success: true, updated: true });
    expect(secondTrack.data?.id).toBe(firstTrack.data?.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ jd_id: firstJdId, source_url: sourceUrl });
    expect(JSON.parse(rows[0].metadata_json || "{}")).toMatchObject({ scanJobId: 77 });
  });
});
