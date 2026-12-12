#!/usr/bin/env node
/**
 * 作废一份被污染的 Offer 报告，并把 Offer 的现行报告指回一份有效报告。
 * 用于 F-12 这类“重新评估把另一家公司 JD 写进 other_benefits”的历史数据修复。
 *
 * 用法：
 *   node scripts/repair-offer-report-invalidation.mjs \
 *     --user <userId> --report 21 --supersede 20 --offer 12 \
 *     --reason "offer_snapshot contaminated by another company JD" [--dry-run]
 */
import dotenv from "dotenv";
import pg from "pg";

dotenv.config({ path: ".env.local" });
dotenv.config();

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? String(process.argv[index + 1] || "") : "";
}

const userId = arg("user");
const reportId = Number(arg("report"));
const supersedeId = Number(arg("supersede"));
const offerId = Number(arg("offer"));
const reason = arg("reason");
const dryRun = process.argv.includes("--dry-run");

if (!userId || !Number.isFinite(reportId) || reportId <= 0 || !reason) {
  console.error("Required: --user <userId> --report <reportId> --reason <text>");
  process.exit(1);
}
if (offerId > 0 && (!Number.isFinite(supersedeId) || supersedeId <= 0)) {
  console.error("--offer requires a valid --supersede <reportId>");
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString, max: 1 });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const report = (await client.query(
    "SELECT id, offer_id, invalidated_at FROM offer_reports WHERE id=$1 AND user_id=$2 FOR UPDATE",
    [reportId, userId],
  )).rows[0];
  if (!report) throw new Error(`report #${reportId} not found for user`);

  let supersede = null;
  if (supersedeId > 0) {
    supersede = (await client.query(
      "SELECT id, offer_id, offer_snapshot_json, invalidated_at FROM offer_reports WHERE id=$1 AND user_id=$2",
      [supersedeId, userId],
    )).rows[0];
    if (!supersede) throw new Error(`supersede report #${supersedeId} not found for user`);
    if (supersede.invalidated_at) throw new Error(`supersede report #${supersedeId} is already invalidated`);
  }

  const invalidated = await client.query(
    `UPDATE offer_reports
       SET invalidated_at=now(), invalid_reason=$1, superseded_by=$2
     WHERE id=$3 AND user_id=$4 AND invalidated_at IS NULL`,
    [reason, supersedeId > 0 ? supersedeId : null, reportId, userId],
  );

  let offerUpdate = null;
  if (offerId > 0) {
    if (Number(report.offer_id) !== offerId) {
      throw new Error(`report #${reportId} belongs to offer #${report.offer_id}, not #${offerId}`);
    }
    if (Number(supersede.offer_id) !== offerId) {
      throw new Error(`supersede report #${supersedeId} belongs to offer #${supersede.offer_id}, not #${offerId}`);
    }
    const snapshot = typeof supersede.offer_snapshot_json === "string"
      ? JSON.parse(supersede.offer_snapshot_json)
      : (supersede.offer_snapshot_json || {});
    offerUpdate = (await client.query(
      `UPDATE offers
         SET latest_report_id=$1,
             other_benefits=COALESCE(NULLIF($2, ''), other_benefits),
             start_date=COALESCE(NULLIF($3, ''), start_date),
             updated_at=now()
       WHERE id=$4 AND user_id=$5
       RETURNING id, latest_report_id, start_date, length(other_benefits) AS other_benefits_length`,
      [supersedeId, String(snapshot.otherBenefits || ""), String(snapshot.startDate || ""), offerId, userId],
    )).rows[0] || null;
  }

  if (dryRun) await client.query("ROLLBACK");
  else await client.query("COMMIT");

  console.log(JSON.stringify({
    dryRun,
    invalidatedReport: invalidated.rowCount > 0 ? reportId : null,
    alreadyInvalidated: invalidated.rowCount === 0,
    supersededBy: supersedeId > 0 ? supersedeId : null,
    offer: offerUpdate,
  }, null, 2));
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
