import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
const NOW = new Date("2027-01-04T04:00:00.000Z");
let fixture: PostgresFixture;
let GET: typeof import("@/app/api/analytics/route").GET;
async function app(num: number, status: string, date: string, owner = "owner") {
  return Number((await fixture.database.query("INSERT INTO applications(user_id,num,company,role,status,date) VALUES($1,$2,$3,'PM',$4,$5) RETURNING id", [owner, num, `Company ${num}`, status, date])).rows[0].id);
}
async function event(id: number, stage: string, at: string, owner = "owner", type = "status_changed", metadata = {}) {
  return Number((await fixture.database.query("INSERT INTO application_events(user_id,application_id,event_type,to_status,created_at,source,metadata_json) VALUES($1,$2,$3,$4,$5,'user',$6) RETURNING id", [owner, id, type, stage, at, JSON.stringify(metadata)])).rows[0].id);
}
async function read(range = "all") {
  const response = await GET(new Request(`http://localhost/api/analytics?range=${range}`));
  return { status: response.status, ...(await response.json()) };
}
beforeEach(async () => {
  vi.resetModules();
  // The service's default new Date() must share the same fixed clock.
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES('owner','owner','x','Owner','member','active'),('other','other','x','Other','member','active')");
  auth.getCurrentUser.mockResolvedValue({ userId: "owner" });
  ({ GET } = await import("@/app/api/analytics/route"));
});
afterEach(async () => { vi.useRealTimers(); await fixture?.close(); vi.restoreAllMocks(); });

describe("FIX20 analytics HTTP and PostgreSQL facts", () => {
  it("counts each of eight current statuses once and never infers historical Offer from terminal states", async () => {
    for (const [i, status] of ["evaluated", "applied", "responded", "interview", "offer", "rejected", "discarded", "skip"].entries()) await app(i + 1, status, "2027-01-03");
    const foreign = await app(99, "offer", "2027-01-03", "other");
    await event(foreign, "offer", NOW.toISOString(), "other");
    const data = await read();
    expect(data.status).toBe(200);
    expect(data.data.totalApplications).toBe(8);
    expect(data.data.currentDistribution.map((s: { count: number }) => s.count)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(data.data.historicalReach.unknownApplications).toBe(8);
    expect(data.data.historicalReach.stages.every((s: { count: number }) => s.count === 0)).toBe(true);
    expect(data.data.rejections).toEqual({ total: 1, unknown: 1, reasons: [] });
    expect(JSON.stringify(data)).not.toContain("Company 99");
  });

  it("deduplicates observed stage events, ignores note statuses and foreign-owner links, and retains missing history", async () => {
    const old = await app(1, "rejected", "2026-10-26");
    const legacy = await app(2, "offer", "2026-10-26");
    await event(old, "applied", "2027-01-02T04:00:00Z");
    await event(old, "applied", "2027-01-03T04:00:00Z");
    await event(old, "offer", "2027-01-03T04:00:00Z", "owner", "note");
    await event(legacy, "offer", "2027-01-03T04:00:00Z", "other");
    await event(legacy, "__proto__", "2027-01-03T04:00:00Z");
    const data = (await read("8w")).data;
    expect(data.totalApplications).toBe(0);
    expect(data.historicalReach).toMatchObject({ population: 2, unknownApplications: 1 });
    expect(data.historicalReach.stages.find((s: { stage: string }) => s.stage === "applied")).toEqual({ stage: "applied", count: 1, share: 50 });
    expect(data.historicalReach.stages.find((s: { stage: string }) => s.stage === "offer").count).toBe(0);
    expect(data.week.stats).toEqual({ totalApplications: 0, applicationsSent: 1, responsesReceived: 0, interviewsReached: 0, interviewsScheduled: 0, offersReceived: 0 });
    expect(data.week.applications).toEqual([]);
    expect(data.week.events).toHaveLength(2);
  });

  it("uses disjoint millisecond boundaries, excludes future rows, and buckets across the year boundary", async () => {
    const before = await app(1, "applied", "2026-12-28T03:59:59.999Z");
    const start = await app(2, "responded", "2026-12-28T04:00:00.000Z");
    const end = await app(3, "offer", NOW.toISOString());
    await app(4, "offer", "2027-01-04T04:00:00.001Z");
    await event(before, "applied", "2026-12-28T03:59:59.999Z");
    await event(start, "responded", "2026-12-28T04:00:00.000Z");
    await event(end, "offer", NOW.toISOString());
    await event(end, "interview", "2027-01-04T04:00:00.001Z");
    const data = (await read("4w")).data;
    expect(data.totalApplications).toBe(3);
    expect(data.week.stats).toEqual({ totalApplications: 2, applicationsSent: 0, responsesReceived: 1, interviewsReached: 0, interviewsScheduled: 0, offersReceived: 1 });
    expect(data.previousWeek.stats.totalApplications).toBe(1);
    expect(data.previousWeek.stats.applicationsSent).toBe(1);
    expect(data.weeklyTrend).toHaveLength(4);
    expect(data.weeklyTrend.at(-1)).toMatchObject({ label: "2026-12-28 – 2027-01-04", newApplications: 2, applied: 0, responded: 1, interview: 0, offer: 1 });
    expect(data.weeklyTrend.at(-2)).toMatchObject({ newApplications: 1, applied: 1, responded: 0 });
  });

  it("all includes seventy-day history while four and eight weeks use their own cohorts", async () => {
    await app(1, "applied", "2027-01-04");
    await app(2, "interview", "2026-12-27");
    await app(3, "offer", "2026-10-26");
    const all = (await read()).data, eight = (await read("8w")).data, four = (await read("4w")).data;
    expect(all.totalApplications).toBe(3);
    expect(eight.totalApplications).toBe(2);
    expect(four.totalApplications).toBe(2);
    expect(all.weeklyTrend).toHaveLength(11);
    expect(all.weeklyTrend[0].newApplications).toBe(1);
    expect(all.currentDistribution.find((s: { stage: string }) => s.stage === "offer").count).toBe(1);
    expect(eight.currentDistribution.find((s: { stage: string }) => s.stage === "offer").count).toBe(0);
    expect(eight.weeklyTrend).toHaveLength(8);
    expect(four.weeklyTrend).toHaveLength(4);
  });

  it("treats date-only as Shanghai midnight and invalid dates/status as unknown without inventing today", async () => {
    await app(1, "constructor", "2026-02-30");
    await app(2, "applied", "2026-12-29");
    await app(3, "applied", "2026-12-28");
    const all = (await read()).data;
    expect(all.totalApplications).toBe(3);
    expect(all.unknownDates).toBe(1);
    expect(all.unknownStatuses).toBe(1);
    expect(all.currentDistribution[0].count).toBe(0);
    expect(all.week.stats.totalApplications).toBe(1);
    expect(all.previousWeek.stats.totalApplications).toBe(1);
    expect((await read("8w")).data.totalApplications).toBe(2);
  });

  it("never treats unconfirmed or model-supplied rejection metadata as a confirmed reason", async () => {
    const sourced = await app(1, "rejected", "2027-01-01");
    const missing = await app(2, "rejected", "2027-01-01");
    await app(3, "rejected", "2027-01-01");
    await event(sourced, "rejected", "2027-01-02T04:00:00Z", "owner", "status_changed", { rejection: { reason: "岗位已招满", quote: "本岗位目前已完成招聘", source: "用户提供的HR消息", pendingUserConfirmation: true } });
    await event(sourced, "rejected", "2027-01-01T04:00:00Z", "owner", "status_changed", { rejection: { reason: "经验不足", quote: "经验暂时不符", source: "旧消息" } });
    await event(missing, "rejected", "2027-01-02T04:00:00Z", "owner", "status_changed", { rejection: { reason: "技能不匹配", source: "猜测" } });
    expect((await read()).data.rejections).toEqual({ total: 3, unknown: 3, reasons: [] });
  });

  it("reads independent persisted interview schedules from the future seven-day window", async () => {
    const old = await app(1, "discarded", "2026-10-26");
    await fixture.database.query("INSERT INTO application_interviews(user_id,application_id,round,scheduled_at) VALUES('owner',$1,1,'2027-01-02T04:00:00Z'),('owner',$1,2,'2027-01-04T04:00:00Z'),('owner',$1,3,'2027-01-05T04:00:00Z'),('owner',$1,4,'2027-01-11T04:00:00Z'),('owner',$1,5,'2027-01-11T04:00:00.001Z')", [old]);
    const data = (await read("8w")).data;
    expect(data.week.stats.interviewsScheduled).toBe(3);
    expect(data.week.stats.interviewsReached).toBe(0);
    expect(data.week.interviews.map((interview: { date: string }) => interview.date)).toEqual([
      "2027-01-04T04:00:00.000Z", "2027-01-05T04:00:00.000Z", "2027-01-11T04:00:00.000Z",
    ]);
    expect(Number((await fixture.database.query("SELECT count(*) FROM application_interviews")).rows[0].count)).toBe(5);
  });

  it("does not truncate beyond one thousand applications", async () => {
    await fixture.database.query("INSERT INTO applications(user_id,num,company,role,status,date) SELECT 'owner',n,'Bulk '||n,'PM','offer','2027-01-01' FROM generate_series(1,1101) n");
    const data = (await read()).data;
    expect(data.totalApplications).toBe(1101);
    expect(data.currentDistribution.find((s: { stage: string }) => s.stage === "offer").count).toBe(1101);
    expect(data.historicalReach.unknownApplications).toBe(1101);
  });

  it("distinguishes unavailable storage from an empty account and recovers on retry", async () => {
    await fixture.database.query("ALTER TABLE application_events RENAME TO unavailable_events");
    const failed = await read();
    expect(failed.status).toBe(503);
    expect(failed.success).toBe(false);
    expect(failed.data).toBeUndefined();
    expect(failed.error).not.toMatch(/postgres|SELECT|relation|unavailable_events/i);
    await fixture.database.query("ALTER TABLE unavailable_events RENAME TO application_events");
    const empty = await read();
    expect(empty.status).toBe(200);
    expect(empty.data.totalApplications).toBe(0);
  });

  it("rejects invalid range and unauthenticated requests without exposing statistics", async () => {
    expect((await read("1w")).status).toBe(400);
    auth.getCurrentUser.mockRejectedValue(new Error("Unauthorized"));
    expect((await read()).status).toBe(401);
    auth.getCurrentUser.mockResolvedValue(null);
    expect((await read()).status).toBe(401);
  });
});
