import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "docs/testing/full-browser/coverage-manifest.csv");
const evidenceRoot = path.join(root, ".private/full-browser-20261130");
const runDirs = process.argv.slice(2);
if (!runDirs.length) throw new Error("Usage: node scripts/backfill-browser-coverage.mjs <run-dir> [...]");

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) { row.push(field); field = ""; }
    else if (char === "\n" && !quoted) { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const columns = rows.shift();
  return { columns, rows: rows.map((values) => Object.fromEntries(columns.map((column, index) => [column, values[index] ?? ""]))) };
}

function csvValue(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function idsFromTitle(title) {
  const ids = new Set();
  const pattern = /((?:PG|AC|XAC|XCR|XPG)-[A-Z]+-)(\d{3})(?:[–—-](\d{3}))?/g;
  let prefix = "";
  for (const match of title.matchAll(pattern)) {
    prefix = match[1];
    const start = Number(match[2]);
    const end = Number(match[3] ?? match[2]);
    for (let value = start; value <= end; value += 1) ids.add(`${prefix}${String(value).padStart(3, "0")}`);
  }
  for (const match of title.matchAll(/\/(\d{3})(?!\d)/g)) {
    const before = title.slice(0, match.index);
    const owner = [...before.matchAll(/((?:PG|AC|XAC|XCR|XPG)-[A-Z]+-)\d{3}/g)].at(-1);
    if (owner) ids.add(`${owner[1]}${match[1]}`);
  }
  return [...ids];
}

const manifest = parseCsv(fs.readFileSync(manifestPath, "utf8"));
const records = manifest.rows;
const known = new Set(records.map((row) => row.case_id));
const issueMap = {
  "PG-JD-008": "CONT-JD-IDENTITY-001",
  "PG-SEC-003": "CONT-SEC-HEADERS-001",
  "PG-SEC-005": "CONT-JD-XSS-001",
  "PG-OFFER-001": "CONT-OFFER-BONUS-001",
  "PG-PROFILE-007": "CONT-PROFILE-RESET-001",
  "PG-TRACK-007": "CONT-TRACK-FOCUS-001",
  "PG-TRACK-009": "CONT-TRACK-CELEBRATION-001",
  "PG-VIS-002": "CONT-B14-CDP-001",
  "XCR-ISO-013": "CONT-W3-HANDOFF-001",
};
const events = [];
for (const dir of runDirs) {
  const reportPath = path.resolve(root, dir, "report.json");
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  for (const result of report.run.results) {
    if (result.kind !== "test" || !result.selected) continue;
    const title = result.titlePath.join(" > ");
    const ids = idsFromTitle(title);
    const status = result.status === "passed" ? "pass" : result.status === "failed" ? "fail" : "blocked";
    const evidence = path.relative(root, path.resolve(root, dir)).replaceAll("\\", "/");
    for (const id of ids) {
      if (!known.has(id)) continue;
      events.push({ id, status, evidence, batch: dir.match(/continuation-b(\d+)/)?.[1] ?? "", startedAt: result.attempts[0]?.startedAt ?? report.run.startedAt, title, reason: result.skip?.reason ?? "" });
    }
  }
}
events.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
for (const event of events) {
  const row = records.find((candidate) => candidate.case_id === event.id);
  if (!row) continue;
  if (!row.first_failure && event.status === "fail") row.first_failure = `${event.evidence}: ${event.title}`;
  if (row.execution_status === "fail" && event.status === "pass") row.flaky = "true";
  row.implementation_status = "implemented";
  row.execution_status = event.status;
  row.capability_status = "supported";
  row.applicable = "true";
  row.fixture_version = event.batch ? `20261130_${event.batch}` : "";
  row.evidence_path = event.evidence;
  const issue = issueMap[row.case_id];
  if (issue && event.status !== "pass") row.issue_ids = issue;
  row.started_at = event.startedAt;
  row.finished_at = new Date().toISOString();
  row.executor = "HungerG";
  const previousNotes = row.notes ? `${row.notes}; ` : "";
  row.notes = `${previousNotes}${event.title}${event.status === "blocked" ? `; ${event.reason}` : ""}`;
}

fs.writeFileSync(manifestPath, [manifest.columns.join(","), ...records.map((row) => manifest.columns.map((column) => csvValue(row[column])).join(","))].join("\n") + "\n", "utf8");
const counts = records.reduce((summary, row) => {
  summary[row.execution_status] = (summary[row.execution_status] ?? 0) + 1;
  return summary;
}, {});
const summary = {
  generatedAt: new Date().toISOString(),
  gitSha: "3efc8956fbd1ebc7c44eaf9a9da06e11436ac399",
  totalUniqueIds: records.length,
  runDirs,
  mappedTestEvents: events.length,
  executionStatusCounts: counts,
  status: "partially_executed",
  notes: "Counts are unique IDs, not variant/layer/repeat closure. Pass does not imply all variants or required layers completed.",
};
fs.writeFileSync(path.join(root, "docs/testing/full-browser/coverage-summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
console.log(JSON.stringify(summary, null, 2));
