import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const root = path.resolve(import.meta.dirname, "..");
const fixture = JSON.parse(fs.readFileSync(path.join(root, ".private", "qa-pm-lifecycle-20261127", "pg-f1-fixture.json"), "utf8"));
const url = new URL(fixture.connectionString);
if (url.hostname !== "127.0.0.1" || url.port !== "45441" || !url.pathname.startsWith("/qa_pg_f1_")) {
  throw new Error("Refusing to verify outside the dedicated PG-F1 fixture database.");
}
const db = new pg.Client({ connectionString: fixture.connectionString });
await db.connect();
const checks = [];
const offsetDays = fixture.calendarOffsetDays ?? Math.round((Date.parse(fixture.clock) - Date.parse("2026-10-12T10:00:00+08:00")) / 86_400_000);
const shiftDate = (date) => new Date(Date.parse(`${date}T12:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);
const atShanghai = (date) => `${shiftDate(date)}T10:00:00+08:00`;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  checks.push({ name, ok, actual, expected });
  if (!ok) throw new Error(`Fixture check failed: ${name}`);
}

try {
  const f0 = fixture.users.f0;
  const f1 = fixture.users.f1;
  const f1r = fixture.users["f1-r"];
  const f1i = fixture.users["f1-i"];
  const appCounts = async (userId) => (await db.query("SELECT status,count(*)::int AS count FROM applications WHERE user_id=$1 GROUP BY status ORDER BY status", [userId])).rows;
  const authUsers = ["auth-admin", "auth-member", "auth-pending", "auth-rejected", "auth-disabled", "auth-forced", "auth-reset"].map((alias) => fixture.users[alias]);
  const authState = (await db.query("SELECT username,role,status,must_change_password FROM users WHERE id = ANY($1::text[])", [authUsers.map((user) => user.id)])).rows;
  const authByUsername = new Map(authState.map((row) => [row.username, row]));
  check("PG-AUTH fixture users", authUsers.map((user) => {
    const row = authByUsername.get(user.username);
    return { role: row.role, status: row.status, mustChangePassword: row.must_change_password };
  }), [
    { role: "superadmin", status: "active", mustChangePassword: false },
    { role: "member", status: "active", mustChangePassword: false },
    { role: "member", status: "pending", mustChangePassword: false },
    { role: "member", status: "rejected", mustChangePassword: false },
    { role: "member", status: "disabled", mustChangePassword: false },
    { role: "member", status: "active", mustChangePassword: true },
    { role: "member", status: "active", mustChangePassword: false },
  ]);
  check("PG-F0 empty business state", {
    applications: Number((await db.query("SELECT count(*)::int AS count FROM applications WHERE user_id=$1", [f0.id])).rows[0].count),
    reports: Number((await db.query("SELECT count(*)::int AS count FROM reports WHERE user_id=$1", [f0.id])).rows[0].count),
    offers: Number((await db.query("SELECT count(*)::int AS count FROM offers WHERE user_id=$1", [f0.id])).rows[0].count),
  }, { applications: 0, reports: 0, offers: 0 });
  check("PG-F1 application count", Number((await db.query("SELECT count(*)::int AS count FROM applications WHERE user_id=$1", [f1.id])).rows[0].count), 16);
  const canonicalStatuses = ["evaluated", "applied", "responded", "interview", "offer", "rejected", "discarded", "skip"];
  const f1Counts = await appCounts(f1.id);
  f1Counts.sort((a, b) => canonicalStatuses.indexOf(a.status) - canonicalStatuses.indexOf(b.status));
  check("PG-F1 two per canonical status", f1Counts, canonicalStatuses.map((status) => ({ status, count: 2 })));
  check("PG-F1 all scores are 4", Number((await db.query("SELECT count(*)::int AS count FROM applications WHERE user_id=$1 AND score=4", [f1.id])).rows[0].count), 16);
  check("PG-F1 evaluated old date", (await db.query("SELECT date FROM applications WHERE user_id=$1 AND status='evaluated' ORDER BY date DESC", [f1.id])).rows.map((row) => row.date), [shiftDate("2026-10-12"), shiftDate("2026-10-04")]);
  check("PG-F1-R report count", Number((await db.query("SELECT count(*)::int AS count FROM reports WHERE user_id=$1", [f1r.id])).rows[0].count), 10);
  const reportScores = (await db.query("SELECT report_num,overall_score FROM reports WHERE user_id=$1 ORDER BY report_num", [f1r.id])).rows;
  check("PG-F1-R score sequence", reportScores.map((row) => Number.isNaN(Number(row.overall_score)) ? null : Number(row.overall_score)), [0, 3.49, 3.5, 3.99, 4, 4.49, 4.5, 4.99, 5, null]);
  check("PG-F1-R offer count", Number((await db.query("SELECT count(*)::int AS count FROM offers WHERE user_id=$1", [f1r.id])).rows[0].count), 4);
  check("PG-F1-I interview count", Number((await db.query("SELECT count(*)::int AS count FROM application_interviews WHERE user_id=$1", [f1i.id])).rows[0].count), 4);
  const interviewDates = (await db.query("SELECT to_char(scheduled_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS date FROM application_interviews WHERE user_id=$1 ORDER BY scheduled_at", [f1i.id])).rows.map((row) => row.date);
  check("PG-F1-I interview dates", interviewDates, [shiftDate("2026-10-12"), shiftDate("2026-10-13"), shiftDate("2026-10-19"), shiftDate("2026-10-20")]);
  const staleInterview = (await db.query("SELECT company FROM applications WHERE user_id=$1 AND status='interview' AND updated_at < $2 ORDER BY company", [f1i.id, atShanghai("2026-10-09")])).rows.map((row) => row.company);
  check("PG-F1-I stale interview", staleInterview, ["PG-F1-I Interview A"]);
  const staleEvaluated = (await db.query("SELECT company FROM applications WHERE user_id=$1 AND status='evaluated' AND updated_at < $2 ORDER BY company", [f1i.id, atShanghai("2026-10-05")])).rows.map((row) => row.company);
  check("PG-F1-I stale evaluated", staleEvaluated, ["PG-F1-I Evaluated E"]);

  const result = { verifiedAt: new Date().toISOString(), batch: fixture.batch, databaseName: fixture.databaseName, status: "passed", checks };
  fs.writeFileSync(path.join(root, "docs", "testing", "full-browser", "pg-f1-verification.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(result, null, 2));
} finally {
  await db.end();
}
