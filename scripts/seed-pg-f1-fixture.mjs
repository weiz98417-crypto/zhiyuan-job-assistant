import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import pg from "pg";

const root = path.resolve(import.meta.dirname, "..");
const runtimePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", "runtime.env.json");
const runtime = JSON.parse(fs.readFileSync(runtimePath, "utf8"));
const source = new URL(runtime.DATABASE_URL);
if (source.hostname !== "127.0.0.1" || source.port !== "45441" || source.pathname !== "/qa_pm_lifecycle_20261127") {
  throw new Error("Refusing to prepare PG-F1 outside the dedicated QA PostgreSQL instance.");
}

const batch = (process.argv.find((arg) => arg.startsWith("--batch="))?.split("=")[1]
  ?? new Date().toISOString().replace(/\D/g, "") + "_" + randomBytes(3).toString("hex"));
if (!/^[a-z0-9_]+$/.test(batch)) throw new Error("Invalid fixture batch name.");
const calendarDate = process.argv.find((arg) => arg.startsWith("--calendar-date="))?.split("=")[1];
if (calendarDate && !/^\d{4}-\d{2}-\d{2}$/.test(calendarDate)) throw new Error("Invalid calendar date.");
const offsetDays = calendarDate
  ? Math.round((Date.parse(`${calendarDate}T10:00:00+08:00`) - Date.parse("2026-10-12T10:00:00+08:00")) / 86_400_000)
  : 0;
if (!Number.isSafeInteger(offsetDays)) throw new Error("Invalid calendar offset.");
function shiftDate(date) {
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
  return shifted.toISOString().slice(0, 10);
}
const databaseName = `qa_pg_f1_${batch}`;
const adminUrl = new URL(source.toString());
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  await admin.query(`CREATE DATABASE "${databaseName}"`);
} finally {
  await admin.end();
}

const target = new URL(source.toString());
target.pathname = `/${databaseName}`;
const db = new pg.Client({ connectionString: target.toString() });
await db.connect();

const statuses = ["evaluated", "applied", "responded", "interview", "offer", "rejected", "discarded", "skip"];
const fixtureUsers = {};
const applicationMaps = {};
const clock = `${shiftDate("2026-10-12")}T10:00:00+08:00`;

function isoShanghai(date, time = "10:00:00") {
  return `${shiftDate(date)}T${time}+08:00`;
}

async function createUser(alias, displayName, options = {}) {
  const id = `pg-f1-${alias}-${batch}`;
  const username = `qa_pg_${alias.replaceAll("-", "")}_${batch}`;
  const password = randomBytes(24).toString("base64url");
  const role = options.role ?? "member";
  const status = options.status ?? "active";
  const mustChangePassword = options.mustChangePassword ?? false;
  await db.query(
    "INSERT INTO users(id,username,password_hash,display_name,role,status,approved_at,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [id, username, await bcrypt.hash(password, 10), displayName, role, status, status === "active" ? new Date() : null, mustChangePassword],
  );
  await db.query(
    "INSERT INTO profiles(user_id,data_json,goals_json) VALUES($1,$2,$3)",
    [id, JSON.stringify({ fullName: displayName, location: "杭州", salaryMinK: 18, salaryMaxK: 22, source: "pg-f1-fixture" }), JSON.stringify({ targetRole: "产品经理" })],
  );
  fixtureUsers[alias] = { id, username, password };
  return fixtureUsers[alias];
}

async function seedApplications(user, prefix) {
  const rows = [];
  let num = 1;
  for (const status of statuses) {
    for (let variant = 0; variant < 2; variant += 1) {
      const date = shiftDate(status === "evaluated" && variant === 1 ? "2026-10-04" : variant === 0 ? "2026-10-12" : "2026-10-05");
      const updatedAt = status === "interview"
        ? isoShanghai(variant === 0 ? "2026-10-09" : "2026-10-08")
        : isoShanghai(date);
      const company = `${prefix} ${status} ${variant + 1}`;
      const role = `PM ${status} ${variant + 1}`;
      const inserted = await db.query(
        `INSERT INTO applications(user_id,num,date,company,role,score,status,created_at,updated_at,metadata_json)
         VALUES($1,$2,$3,$4,$5,4,$6,$7,$7,$8) RETURNING id,num,status`,
        [user.id, num++, date, company, role, status, updatedAt, JSON.stringify({ fixture: prefix, variant })],
      );
      const app = inserted.rows[0];
      await db.query(
        `INSERT INTO application_events(user_id,application_id,event_type,from_status,to_status,note,source,created_at)
         VALUES($1,$2,'status_changed',NULL,$3,$4,'fixture',$5)`,
        [user.id, app.id, status, `${prefix} deterministic status event`, updatedAt],
      );
      rows.push({ ...app, date, company, role });
    }
  }
  applicationMaps[prefix] = rows;
  return rows;
}

async function seedReportsAndOffers(user) {
  const apps = applicationMaps["PG-F1-R"];
  const scores = [0, 3.49, 3.5, 3.99, 4, 4.49, 4.5, 4.99, 5, null];
  const reports = [];
  for (let index = 0; index < scores.length; index += 1) {
    const reportNum = index + 1;
    const score = scores[index];
    const company = `PG-F1-R Report R${String(reportNum).padStart(2, "0")}`;
    const role = `PM R${String(reportNum).padStart(2, "0")}`;
    const jdText = `${company} ${role} 合成测试 JD。职责：需求访谈、流程梳理、SQL/Excel 口径核对；要求：本科、2 年以上商家服务或产品协作经历。`;
    const blocks = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((key) => [key, {
      content: `${company} ${key.toUpperCase()} 板块：合成验收内容，来源为 PG-F1-R fixture。`,
      score: score ?? null,
    }]));
    const sourceHash = createHash("sha256").update(jdText).digest("hex");
    const report = await db.query(
      `INSERT INTO reports(user_id,report_num,date,company,role,archetype,overall_score,legitimacy,blocks_json,keywords_json,source_hash,created_at)
       VALUES($1,$2,$3,$4,$5,'builder',$6,'normal',$7,$8,$9,$10) RETURNING id,report_num,overall_score`,
      [user.id, reportNum, shiftDate("2026-10-12"), company, role, score === null ? Number.NaN : score, JSON.stringify(blocks), JSON.stringify(["SQL", "Excel", "需求分析"]), sourceHash, isoShanghai("2026-10-12")],
    );
    const jd = await db.query(
      `INSERT INTO jds(user_id,company,role,source_type,source_url,body,keywords_json,report_id,created_at)
       VALUES($1,$2,$3,'paste',$4,$5,$6,$7,$8) RETURNING id`,
      [user.id, company, role, `https://example.invalid/pg-f1-r/${reportNum}`, jdText, JSON.stringify(["SQL", "Excel", "需求分析"]), reportNum, isoShanghai("2026-10-12")],
    );
    if (apps[index]) await db.query("UPDATE applications SET jd_id=$1 WHERE id=$2", [jd.rows[0].id, apps[index].id]);
    reports.push({ ...report.rows[0], jdId: Number(jd.rows[0].id), expectedScore: score });
  }

  const offerApps = apps.filter((app) => app.status === "offer");
  const offers = [
    { company: "PG-F1-R Offer O1", role: "PM O1", monthly_salary: 30000, months_per_year: 14, annual_bonus: 20000, annual_bonus_unit: "cny", other_benefits: "餐补", location: "杭州", application_id: offerApps[0]?.id },
    { company: "PG-F1-R Offer O2", role: "PM O2", monthly_salary: 32000, months_per_year: 12, annual_bonus: 24000, annual_bonus_unit: "cny", other_benefits: "五险一金", location: "上海", application_id: offerApps[1]?.id },
    { company: "PG-F1-R Offer O3", role: "PM O3", monthly_salary: 0, months_per_year: 12, annual_bonus: null, annual_bonus_unit: "unknown", other_benefits: "薪资未知", location: "杭州", application_id: null },
    { company: "PG-F1-R Offer O4", role: "PM O4", monthly_salary: 28000, months_per_year: 12, annual_bonus: null, annual_bonus_unit: "unknown", other_benefits: "餐补、补充医疗", location: "宁波", application_id: null },
  ];
  const offerRows = [];
  for (const offer of offers) {
    const inserted = await db.query(
      `INSERT INTO offers(user_id,company,role,monthly_salary,months_per_year,annual_bonus,annual_bonus_unit,other_benefits,location,application_id,benefits_json)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,company,role,monthly_salary,months_per_year,annual_bonus`,
      [user.id, offer.company, offer.role, offer.monthly_salary, offer.months_per_year, offer.annual_bonus, offer.annual_bonus_unit, offer.other_benefits, offer.location, offer.application_id, JSON.stringify({ salaryUnknown: offer.monthly_salary === 0 })],
    );
    offerRows.push(inserted.rows[0]);
  }
  return { reports, offers: offerRows };
}

async function seedInterviews(user) {
  const definitions = [
    { company: "PG-F1-I Interview A", role: "PM A", date: "2026-10-08", updatedAt: "2026-10-08", scheduledAt: "2026-10-12", round: 1, totalRounds: 3 },
    { company: "PG-F1-I Interview B", role: "PM B", date: "2026-10-09", updatedAt: "2026-10-09", scheduledAt: "2026-10-13", round: 1, totalRounds: 2 },
    { company: "PG-F1-I Interview C", role: "PM C", date: "2026-10-12", updatedAt: "2026-10-12", scheduledAt: "2026-10-19", round: 2, totalRounds: 3 },
    { company: "PG-F1-I Interview D", role: "PM D", date: "2026-10-12", updatedAt: "2026-10-12", scheduledAt: "2026-10-20", round: 3, totalRounds: 3 },
    { company: "PG-F1-I Evaluated E", role: "PM E", date: "2026-10-04", updatedAt: "2026-10-04", scheduledAt: null, round: null, totalRounds: null },
  ];
  const rows = [];
  let num = 1;
  for (const item of definitions) {
    const status = item.scheduledAt ? "interview" : "evaluated";
    const app = await db.query(
      `INSERT INTO applications(user_id,num,date,company,role,score,status,created_at,updated_at,metadata_json)
       VALUES($1,$2,$3,$4,$5,4,$6,$7,$7,$8) RETURNING id,num,status`,
      [user.id, num++, shiftDate(item.date), item.company, item.role, status, isoShanghai(item.updatedAt), JSON.stringify({ fixture: "PG-F1-I" })],
    );
    await db.query(
      `INSERT INTO application_events(user_id,application_id,event_type,to_status,note,source,created_at)
       VALUES($1,$2,'status_changed',$3,'PG-F1-I deterministic status event','fixture',$4)`,
      [user.id, app.rows[0].id, status, isoShanghai(item.updatedAt)],
    );
    let interview = null;
    if (item.scheduledAt) {
      interview = await db.query(
        `INSERT INTO application_interviews(user_id,application_id,round,total_rounds,scheduled_at,contact,location,notes,updated_at)
         VALUES($1,$2,$3,$4,$5,'合成 HR','合成线上会议','PG-F1-I fixture',$6) RETURNING id,round,scheduled_at`,
        [user.id, app.rows[0].id, item.round, item.totalRounds, isoShanghai(item.scheduledAt), isoShanghai(item.updatedAt)],
      );
    }
    rows.push({ ...app.rows[0], date: shiftDate(item.date), company: item.company, role: item.role, interview: interview?.rows[0] ?? null });
  }
  applicationMaps["PG-F1-I"] = rows;
  return rows;
}

try {
  await db.query("BEGIN");
  await db.query(fs.readFileSync(path.join(root, "src", "lib", "postgres-schema.sql"), "utf8"));
  await createUser("f0", "PG-F0 空候选人");
  await createUser("auth-admin", "PG-AUTH 管理员", { role: "superadmin" });
  await createUser("auth-member", "PG-AUTH 成员");
  await createUser("auth-pending", "PG-AUTH 待审批", { status: "pending" });
  await createUser("auth-rejected", "PG-AUTH 已拒绝", { status: "rejected" });
  await createUser("auth-disabled", "PG-AUTH 已停用", { status: "disabled" });
  await createUser("auth-forced", "PG-AUTH 强制改密", { mustChangePassword: true });
  await createUser("auth-reset", "PG-AUTH 重置密码");
  const f1 = await createUser("f1", "PG-F1 合成候选人");
  await seedApplications(f1, "PG-F1");
  const f1r = await createUser("f1-r", "PG-F1-R 合成候选人");
  await seedApplications(f1r, "PG-F1-R");
  const reportOfferData = await seedReportsAndOffers(f1r);
  const f1i = await createUser("f1-i", "PG-F1-I 合成候选人");
  const interviewData = await seedInterviews(f1i);
  await db.query("COMMIT");

  const sourceFiles = [
    "src/lib/postgres-schema.sql", "src/lib/home-dashboard.ts", "src/lib/analytics-snapshot.ts",
    "src/app/page.tsx", "src/app/tracker/page.tsx", "src/app/interview/page.tsx",
    "src/app/evaluate/reports/page.tsx", "src/app/api/data/applications/route.ts",
    "src/app/api/data/reports/route.ts", "src/app/api/offers/route.ts",
  ];
  const sourceHashes = Object.fromEntries(sourceFiles.map((file) => [file, createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex")]));
  const privateManifest = {
    batch,
    databaseName,
    connectionString: target.toString(),
    appOrigin: "http://127.0.0.1:38086",
    clock,
    calendarOffsetDays: offsetDays,
    users: fixtureUsers,
    counts: {
      auth: { users: 7 },
      "PG-F0": { applications: 0, reports: 0, offers: 0 },
      "PG-F1": { applications: applicationMaps["PG-F1"].length },
      "PG-F1-R": { applications: applicationMaps["PG-F1-R"].length, reports: reportOfferData.reports.length, offers: reportOfferData.offers.length },
      "PG-F1-I": { applications: interviewData.length, interviews: interviewData.filter((row) => row.interview).length },
    },
    sourceHashes,
  };
  const privatePath = path.join(root, ".private", "qa-pm-lifecycle-20261127", "pg-f1-fixture.json");
  fs.writeFileSync(privatePath, JSON.stringify(privateManifest, null, 2) + "\n", { mode: 0o600 });

  const publicManifest = {
    manifestVersion: 1,
    fixtureId: "PG-F1",
    batch,
    databaseName,
    appOrigin: privateManifest.appOrigin,
    clock,
    calendarOffsetDays: offsetDays,
    status: "ready",
    users: Object.fromEntries(Object.entries(fixtureUsers).map(([alias, user]) => [alias, { id: user.id, username: user.username }])),
    counts: privateManifest.counts,
    expectedHome: {
      "PG-F1-R": { evaluated: 10, applied: 8, interviewing: 2, offers: 4, avgScore: 4, weeklyNew: 8 },
      "PG-F1-I": { interviewActionsIncluded: 3, interviewActionsExcluded: 1, staleInterviewCompanies: ["PG-F1-I Interview A"], staleEvaluatedCompanies: ["PG-F1-I Evaluated E"] },
    },
    storageNotes: {
      unknownReportScore: "reports.overall_score is NOT NULL in the current schema; the unknown R10 score is stored as PostgreSQL NaN and projected as JSON null.",
      unknownOfferSalary: "O3 uses monthly_salary=0 plus benefits_json.salaryUnknown=true because the current offers column is NOT NULL.",
    },
    sourceHashes,
  };
  const publicPath = path.join(root, "docs", "testing", "full-browser", "pg-f1-fixture-manifest.json");
  fs.writeFileSync(publicPath, JSON.stringify(publicManifest, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({ batch, databaseName, appOrigin: privateManifest.appOrigin, counts: privateManifest.counts, publicManifest: path.relative(root, publicPath) }, null, 2));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await db.end();
}
