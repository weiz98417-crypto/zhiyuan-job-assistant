import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const connectionString = process.env.FIX10_DATABASE_URL;
const databaseName = `fix10_cash_${randomUUID().replaceAll("-", "")}`;
const principal = { userId: `fix10-${randomUUID()}` };
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let repositories: import("@/lib/data-repositories").DataRepositories;
let created = false;

async function cleanup() {
  await independent?.end();
  await application?.getPostgresPool().end();
  if (created && /^fix10_cash_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  await admin?.end();
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/auth");
}

describe.skipIf(!connectionString)("FIX-10 persisted Offer cash", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") throw new Error("FIX-10 requires dedicated PostgreSQL on 45441");
    admin = new Pool({ connectionString: target.toString(), max: 1 });
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    target.pathname = `/${databaseName}`;
    independent = new Pool({ connectionString: target.toString(), max: 2 });
    await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
    vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "3");
    application = await import("@/lib/postgres");
    repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    await independent.query("INSERT INTO users(id,username,password_hash,display_name) VALUES($1,$2,'synthetic','FIX-10')", [principal.userId, principal.userId]);
    vi.doMock("@/lib/auth", () => ({ getCurrentUser: async () => principal }));
  }, 40000);
  afterAll(cleanup);

  it("persists fixed CNY through service, API GET, independent SQL, saved report and comparison", async () => {
    const { evaluateOfferForAgent, compareOffersForAgent } = await import("@/lib/server/offer-agent-service");
    const { calculateOfferCash } = await import("@/lib/offer-evaluation");
    const adapters = { repositories, inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }), getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }) };
    const report = await evaluateOfferForAgent(principal, {
      offerText: "公司：CNY测试公司\n岗位：PM\n月薪20K×13，额外保证奖金10000元。",
    }, { adapters });
    const { GET } = await import("@/app/api/offers/route");
    const rows = (await (await GET()).json()).data;
    expect(rows.find((row: { id: number }) => Number(row.id) === report.offerId)).toMatchObject({
      annual_bonus: 10000, annual_bonus_unit: "cny", employment_form: "unknown",
    });
    const stored = await independent!.query("SELECT annual_bonus,annual_bonus_unit FROM offers WHERE id=$1", [report.offerId]);
    expect(stored.rows[0]).toEqual({ annual_bonus: 10000, annual_bonus_unit: "cny" });
    const saved = (await independent!.query("SELECT * FROM offer_reports WHERE id=$1", [report.id])).rows[0];
    expect(saved.offer_snapshot_json).toMatchObject({ annualBonus: 10000, annualBonusUnit: "cny" });
    expect(saved.report_markdown).toContain("确定年现金 270K");
    expect(saved.report_markdown).toContain("确定现金月均 22.5K");
    const second = await evaluateOfferForAgent(principal, { company: "15薪测试", role: "PM", monthlySalary: 20, monthsPerYear: 15 }, { adapters });
    const comparison = await compareOffersForAgent(principal, { offerIds: [report.offerId, second.offerId] });
    expect(comparison.reports.map(item => calculateOfferCash(item.offerSnapshot).guaranteedAnnualK)).toEqual([270, 300]);
    const reloaded = await evaluateOfferForAgent(principal, { offerId: report.offerId }, { adapters });
    expect(calculateOfferCash(reloaded.offerSnapshot).guaranteedAnnualK).toBe(270);
  });

  it("uses server calculations for single-report API writes and retains bonus units on partial edits", async () => {
    const offersRoute = await import("@/app/api/offers/route");
    const detail = await import("@/app/api/offers/[id]/route");
    const reportsRoute = await import("@/app/api/offer-reports/route");
    const request = (body: Record<string, unknown>, method = "POST") => new Request("http://localhost/api/offers", {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const created = await (await offersRoute.POST(request({ company: "API公司", role: "PM", monthly_salary: 20,
      months_per_year: 13, annual_bonus: 10000, annual_bonus_unit: "cny", bonus_guarantee: "guaranteed" }))).json();
    expect(created.data.readBackVerified).toBe(true);
    const context = { params: Promise.resolve({ id: String(created.data.id) }) };
    expect((await detail.PUT(request({ company: "API公司", role: "PM", location: "杭州" }, "PUT"), context)).status).toBe(200);
    const read = await (await detail.GET(request({}), context)).json();
    expect(read.data).toMatchObject({ annual_bonus: 10000, annual_bonus_unit: "cny", location: "杭州" });
    const saved = await (await reportsRoute.POST(request({ offer_id: created.data.id,
      offer_snapshot: { company: "API公司", role: "PM", monthlySalary: 20, monthsPerYear: 13,
        annualBonus: 10000, annualBonusUnit: "cny", bonusGuarantee: "guaranteed", location: "杭州" },
      modules_json: [{ id: "cash", evidence: ["确定年现金 200260K"] }],
      report_markdown: "错误年现金200260K，月均20.8K", take_home_json: { monthlyNetMin: 999999 },
    }))).json();
    expect(saved.success).toBe(true);
    const report = (await independent!.query("SELECT * FROM offer_reports WHERE id=$1", [saved.data.id])).rows[0];
    expect(report.modules_json.find((module: { id: string }) => module.id === "cash").evidence).toContain("确定年现金 270K");
    expect(report.report_markdown).toContain("确定现金月均 22.5K");
    expect(report.report_markdown).not.toContain("200260");
    expect(report.take_home_json).toMatchObject({ city: "杭州", policyVerified: false, policyVersion: "generic-cn-estimate-v1-unverified" });
  });

  it("retains the supplied contribution basis when reloading and re-evaluating the same Offer", async () => {
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    const adapters = { repositories, inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }), getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }) };
    const original = await evaluateOfferForAgent(principal, { company: "基数测试", role: "PM", monthlySalary: 20,
      monthsPerYear: 13, socialInsuranceBaseType: "minimum_base", socialInsuranceBaseK: 5, housingFundRate: 12 }, { adapters });
    const reread = await evaluateOfferForAgent(principal, { offerId: original.offerId }, { adapters });
    expect(reread.offerSnapshot).toMatchObject({ socialInsuranceBaseType: "minimum_base", socialInsuranceBaseK: 5 });
    expect(reread.takeHomeEstimate).toEqual(original.takeHomeEstimate);
  });

  it.each([
    ["保证奖金1个月", 280, 0],
    ["年终奖10000元不保证", 260, 10],
    ["年终奖2个月不保证", 260, 40],
    ["奖金未明确", 260, null],
    ["没有奖金，没有股票", 260, 0],
    ["保证奖金0元", 260, 0],
    ["年终奖1个月已包含在13薪内，保证发放", 260, 0],
    ["年终奖1个月已包含在13薪内但不保证", 240, 20],
  ])("keeps persisted facts, report and reload consistent: %s", async (terms, annual, variable) => {
    const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
    const { calculateOfferCash } = await import("@/lib/offer-evaluation");
    const adapters = { repositories, inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }), getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }) };
    const initial = await evaluateOfferForAgent(principal, { offerText: `公司：矩阵${terms}\n岗位：PM\n月薪20K×13，${terms}。` }, { adapters });
    const reload = await evaluateOfferForAgent(principal, { offerId: initial.offerId }, { adapters });
    expect(calculateOfferCash(reload.offerSnapshot)).toEqual({ guaranteedAnnualK: annual, variableBonusK: variable });
    const stored = (await independent!.query("SELECT offer_snapshot_json,modules_json FROM offer_reports WHERE id=$1", [reload.id])).rows[0];
    expect(stored.offer_snapshot_json).toMatchObject({ annualBonus: initial.offerSnapshot.annualBonus,
      annualBonusUnit: initial.offerSnapshot.annualBonusUnit, bonusGuarantee: initial.offerSnapshot.bonusGuarantee,
      employmentForm: "unknown", hasSocialInsurance: null, housingFundRate: null, probationMonths: null });
    expect(stored.modules_json.find((module: { id: string }) => module.id === "cash").evidence).toContain(`确定年现金 ${annual}K`);
  });

  it("leaves legacy untagged numbers unchanged after idempotent schema migration", async () => {
    const row = (await independent!.query("INSERT INTO offers(user_id,company,role,monthly_salary,annual_bonus) VALUES($1,'历史合成','PM',20,10000) RETURNING id", [principal.userId])).rows[0];
    await independent!.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
    const legacy = (await independent!.query("SELECT annual_bonus,annual_bonus_unit FROM offers WHERE id=$1", [row.id])).rows[0];
    expect(legacy).toEqual({ annual_bonus: 10000, annual_bonus_unit: "unknown" });
  });

  it("binds the saved report to authoritative Offer facts when client snapshot conflicts", async () => {
    const saved = await repositories.offers.upsert({ company: "冲突测试", role: "PM", monthly_salary: 20, months_per_year: 13 }, principal.userId);
    const { saveOfferReportForUser } = await import("@/lib/server/offer-agent-service");
    const report = await saveOfferReportForUser(principal, { offer_id: saved.id,
      offer_snapshot: { company: "冲突测试", role: "PM", monthlySalary: 30, monthsPerYear: 13 }, report_markdown: "390K" });
    const row = (await independent!.query("SELECT offer_snapshot_json,report_markdown FROM offer_reports WHERE id=$1", [report.id])).rows[0];
    expect(row.offer_snapshot_json).toMatchObject({ offerId: saved.id, monthlySalary: 20, monthsPerYear: 13 });
    expect(row.report_markdown).toContain("确定年现金 260K");
    expect((await repositories.offers.get(saved.id, principal.userId))?.monthly_salary).toBe(20);
  });

  it("leaves no Offer or report when different bonus terms require clarification", async () => {
    const { evaluateOfferForAgent, OfferAgentInputError } = await import("@/lib/server/offer-agent-service");
    const before = await repositories.offers.list(principal.userId);
    const reportsBefore = await repositories.offerReports.list(principal.userId);
    await expect(evaluateOfferForAgent(principal, {
      offerText: "公司：混合奖金公司\n岗位：PM\n月薪20K×13，年终奖1个月已包含在13薪内，不另发。额外保证奖金10000元。",
    }, { adapters: { repositories, inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }), getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }) } })).rejects.toThrow(OfferAgentInputError);
    expect(await repositories.offers.list(principal.userId)).toHaveLength(before.length);
    expect(await repositories.offerReports.list(principal.userId)).toHaveLength(reportsBefore.length);
  });
});
