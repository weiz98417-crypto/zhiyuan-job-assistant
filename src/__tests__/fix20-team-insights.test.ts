import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/security/auth-guards", () => ({ requireAdmin: auth.requireAdmin }));

let fixture: PostgresFixture;
let GET: typeof import("@/app/api/admin/insights/route").GET;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-03T04:00:00.000Z"));
  fixture = await createPostgresFixture();
  auth.requireAdmin.mockResolvedValue({ userId: "team-admin", role: "admin" });
  await fixture.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ('team-admin','team-admin','hash','Admin','admin','active')");
  ({ GET } = await import("@/app/api/admin/insights/route"));
});

afterEach(async () => {
  await fixture?.close();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("FIX-20 team analytics HTTP boundary", () => {
  it("keeps terminal statuses separate and counts historical reach only from owned transition events", async () => {
    await fixture.database.query("INSERT INTO users (id,username,password_hash,display_name,status) VALUES ('other-owner','other-owner','hash','Other','active')");
    await fixture.database.query(`
      INSERT INTO applications (id,user_id,num,date,company,role,status)
      VALUES (1,'team-admin',1,'2027-01-02','Evaluated','PM','evaluated'),
        (2,'team-admin',2,'2027-01-02','Applied','PM','applied'),
        (3,'team-admin',3,'2027-01-02','Responded','PM','responded'),
        (4,'team-admin',4,'2027-01-02','Interview','PM','interview'),
        (5,'team-admin',5,'2027-01-02','Offer','PM','offer'),
        (6,'team-admin',6,'2027-01-02','Rejected','PM','rejected'),
        (7,'team-admin',7,'2027-01-02','Discarded','PM','discarded'),
        (8,'team-admin',8,'2027-01-02','Skip','PM','skip')
    `);
    await fixture.database.query(`
      INSERT INTO application_events (user_id,application_id,event_type,to_status,source,created_at)
      VALUES ('team-admin',2,'status_changed','applied','tracker','2027-01-01T00:00:00Z'),
        ('team-admin',2,'status_changed','applied','tracker','2027-01-02T00:00:00Z'),
        ('team-admin',5,'status_changed','offer','tracker','2027-01-02T00:00:00Z'),
        ('team-admin',6,'note','offer','tracker','2027-01-02T00:00:00Z'),
        ('other-owner',8,'status_changed','offer','tracker','2027-01-02T00:00:00Z')
    `);
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.currentDistribution.map((item: { stage: string; count: number }) => [item.stage, item.count])).toEqual([
      ["evaluated", 1], ["applied", 1], ["responded", 1], ["interview", 1],
      ["offer", 1], ["rejected", 1], ["discarded", 1], ["skip", 1],
    ]);
    expect(body.historicalReach).toMatchObject({ population: 8, unknownApplications: 6 });
    expect(body.historicalReach.stages.find((item: { stage: string }) => item.stage === "applied").count).toBe(1);
    expect(body.historicalReach.stages.find((item: { stage: string }) => item.stage === "offer").count).toBe(1);
    expect(body.historicalReach.stages.find((item: { stage: string }) => item.stage === "interview").count).toBe(0);
    expect(body.pipelineFunnel.find((item: { stage: string }) => item.stage === "evaluated").count).toBe(1);
    expect(body.pipelineFunnel.find((item: { stage: string }) => item.stage === "responded").count).toBe(1);
    expect(body.pipelineFunnel.every((item: { rateFromPrevious: unknown }) => item.rateFromPrevious === null)).toBe(true);
  });

  it("does not reveal aggregate data when the caller lacks team permission", async () => {
    auth.requireAdmin.mockRejectedValueOnce(new Error("Forbidden"));
    const response = await GET();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
  });

  it("excludes future applications and leaves unknown status and date information explicit", async () => {
    await fixture.database.query(`
      INSERT INTO applications (user_id,num,date,company,role,status)
      VALUES ('team-admin',1,'2027-01-02','known','PM','offer'),
        ('team-admin',2,'2027-01-04','future','PM','offer'),
        ('team-admin',3,'2027-01-02','unknown-status','PM','teleport'),
        ('team-admin',4,'not-a-date','unknown-date','PM','evaluated')
    `);
    const response = await GET();
    const body = await response.json();
    expect(body.overview.totalApplications).toBe(3);
    expect(body).toMatchObject({ unknownStatuses: 1, unknownDates: 1 });
    expect(body.currentDistribution.find((item: { stage: string }) => item.stage === "offer").count).toBe(1);
    expect(body.currentDistribution.find((item: { stage: string }) => item.stage === "evaluated").count).toBe(1);
    expect(body.historicalReach).toMatchObject({ population: 3, unknownApplications: 3 });
  });

  it("returns a retryable error rather than zero achievements when a required data table is unavailable", async () => {
    await fixture.database.query("DROP TABLE applications CASCADE");
    const response = await GET();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error).toBe("团队洞察暂时不可用，请重试");
    expect(body).not.toHaveProperty("overview");
    expect(body).not.toHaveProperty("pipelineFunnel");
  });

  it("uses four nonoverlapping seven-day report buckets across New Year and excludes future activity", async () => {
    await fixture.database.query(`
      INSERT INTO reports (user_id,report_num,date,company,role,overall_score)
      VALUES ('team-admin',1,'2026-12-06T03:59:59.999Z','too-old','PM',80),
        ('team-admin',2,'2026-12-06T04:00:00.000Z','first-start','PM',80),
        ('team-admin',3,'2026-12-13T04:00:00.000Z','second-start','PM',80),
        ('team-admin',4,'2026-12-27T04:00:00.000Z','fourth-start','PM',80),
        ('team-admin',5,'2027-01-03T04:00:00.000Z','now','PM',80),
        ('team-admin',6,'2027-01-03T04:00:00.001Z','future','PM',80)
    `);
    const response = await GET();
    const body = await response.json();
    expect(body.weeklyTrend).toEqual([
      { week: "2026-12-06 – 2026-12-13", start: "2026-12-06T04:00:00.000Z", end: "2026-12-13T04:00:00.000Z", count: 1 },
      { week: "2026-12-13 – 2026-12-20", start: "2026-12-13T04:00:00.000Z", end: "2026-12-20T04:00:00.000Z", count: 1 },
      { week: "2026-12-20 – 2026-12-27", start: "2026-12-20T04:00:00.000Z", end: "2026-12-27T04:00:00.000Z", count: 0 },
      { week: "2026-12-27 – 2027-01-03", start: "2026-12-27T04:00:00.000Z", end: "2027-01-03T04:00:00.000Z", count: 2 },
    ]);
    expect(body.weeklyActivity).toEqual([{ displayName: "Admin", count: 2 }]);
  });
});
