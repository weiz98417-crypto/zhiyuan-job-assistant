import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const USER_ID = "offer-contract-owner";
let fixture: PostgresFixture | null = null;
let dataDir: string | null = null;
let offersRoute: typeof import("@/app/api/offers/route") | null = null;
let detailRoute: typeof import("@/app/api/offers/[id]/route") | null = null;

async function load() {
  vi.resetModules();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "offer-contract-"));
  process.env.DATA_DIR = dataDir;
  process.env.DB_DRIVER = "postgres";
  vi.doMock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: USER_ID, username: "offer-contract", role: "member", tokenVersion: 0 }) }));
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1,$2,$3,$4,$5,$6,0)", [USER_ID, "offer-contract", "hash", "Offer Contract", "member", "active"]);
  offersRoute = await import("@/app/api/offers/route");
  detailRoute = await import("@/app/api/offers/[id]/route");
}

async function post(body: Record<string, unknown>) {
  return offersRoute!.POST(new Request("http://localhost/api/offers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

afterEach(async () => {
  vi.doUnmock("@/lib/auth");
  await fixture?.close();
  fixture = null;
  vi.resetModules();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
  delete process.env.DATA_DIR;
  delete process.env.DB_DRIVER;
});

describe("Offer input contract", () => {
  it("rejects invalid numbers and unknown fields with 400 and zero writes", async () => {
    await load();
    const invalid = [
      { monthly_salary: -1 },
      { monthly_salary: 0 },
      { monthly_salary: 1_000_001 },
      { months_per_year: 0 },
      { months_per_year: 25 },
      { annual_bonus: -5 },
      { annual_bonus: 25, annual_bonus_unit: "months" },
      { monthlySalary: 20 },
      { months_per_year: "12" },
    ];
    for (const patch of invalid) {
      const response = await post({ company: "Invalid", role: "PM", monthly_salary: 20, ...patch });
      expect(response.status, JSON.stringify(patch)).toBe(400);
    }
    const count = await fixture!.database.query("SELECT count(*)::int AS count FROM offers WHERE user_id=$1", [USER_ID]);
    expect(count.rows[0].count).toBe(0);
  });

  it("accepts the full snake_case payload including known camelCase benefits keys", async () => {
    await load();
    const response = await post({ company: "Valid", role: "PM", monthly_salary: 20, months_per_year: 18,
      annual_bonus: 2, annual_bonus_unit: "months", annual_bonus_included_in_salary: false,
      social_insurance_base_type: "full_salary", social_insurance_base_k: 20, has_social_insurance: true,
      housing_fund_rate: 7, options: "RSU", probation_months: 3, start_date: "2026-12-01",
      other_benefits: "餐补", location: "上海", level: "P6", benefits: { probationPayRate: 80, meal: true },
      employment_form: "direct_hire", employer_name: "Valid", contract_months: 36, overtime_policy: "occasional",
      bonus_guarantee: "guaranteed", equity_type: "RSU", equity_vesting: "4 years", commute_minutes: 30,
      city_cost_level: "high", job_nature: "core", application_id: null });
    expect(response.status).toBe(201);
    expect((await response.json()).data.readBackVerified).toBe(true);
  });

  it("applies the same strict contract to PUT without changing the stored row", async () => {
    await load();
    const created = await (await post({ company: "Stable", role: "PM", monthly_salary: 20, annual_bonus: 2 })).json();
    const id = String(created.data.id);
    const context = { params: Promise.resolve({ id }) };
    const response = await detailRoute!.PUT(new Request(`http://localhost/api/offers/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ company: "Stable", role: "PM", monthly_salary: 25, annualBonus: 9 }),
    }), context);
    expect(response.status).toBe(400);
    const row = await fixture!.database.query("SELECT monthly_salary, annual_bonus FROM offers WHERE id=$1", [created.data.id]);
    expect(row.rows[0]).toMatchObject({ monthly_salary: 20, annual_bonus: 2 });
  });
});
