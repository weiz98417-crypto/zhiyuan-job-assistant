import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = path.join(root, "docs", "testing", "full-browser");
fs.mkdirSync(outputDir, { recursive: true });

const columns = [
  "case_id", "variant_id", "parent_id", "source_doc", "source_line", "priority", "layer", "target",
  "applicable", "na_reason", "implementation_status", "execution_status", "capability_status",
  "fixture_version", "owner_marker", "conversation_id", "run_ids", "input_ids", "gate_ids",
  "artifact_ids", "first_failure", "flaky", "repeat_index", "evidence_path", "issue_ids",
  "blocking_ids", "executor", "reviewer", "started_at", "finished_at", "notes",
];

function extract(file, pattern, parentPattern) {
  const absolute = path.join(root, file);
  const text = fs.readFileSync(absolute, "utf8");
  const rows = [];
  const seen = new Set();
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const match of line.matchAll(pattern)) {
      const id = match[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const parent = parentPattern?.exec(id)?.[1] ?? "";
      rows.push({
        case_id: id,
        parent_id: parent,
        source_doc: file.replaceAll("\\", "/"),
        source_line: String(index + 1),
      });
    }
  });
  return rows;
}

const sources = [
  {
    file: "docs/testing/lifecycle-handoff/execution-record-template.csv",
    pattern: /^(LF-\d{2}|LX-\d{2}),/gm,
    expected: 78,
  },
  {
    file: "docs/testing/lifecycle-handoff/branches-40.md",
    pattern: /\b(LB-\d{2}\.\d+)\b/g,
    parentPattern: /^(LB-\d{2})\./,
    expected: 177,
  },
  {
    file: "docs/testing/agentchat-e2e-spec.md",
    pattern: /\b(AC-[A-Z]+-\d{3})\b/g,
    expected: 222,
  },
  {
    file: "docs/testing/other-pages-e2e-spec.md",
    pattern: /\b(PG-[A-Z]+-\d{3})\b/g,
    expected: 170,
  },
  {
    file: "docs/testing/e2e-0133-agentchat-expansion-2026-10-14.md",
    pattern: /\b(XAC-[A-Z]+-\d{3})\b/g,
    expected: 79,
  },
  {
    file: "docs/testing/e2e-0133-collaboration-runtime-expansion-2026-10-14.md",
    pattern: /\b(XCR-[A-Z]+-\d{3})\b/g,
    expected: 90,
  },
  {
    file: "docs/testing/e2e-0133-other-pages-expansion-2026-10-14.md",
    pattern: /\b(XPG-[A-Z]+-\d{3})\b/g,
    expected: 110,
  },
];

const rows = [];
const sourceCounts = {};
for (const source of sources) {
  const found = extract(source.file, source.pattern, source.parentPattern);
  if (found.length !== source.expected) {
    throw new Error(`${source.file}: expected ${source.expected} IDs, found ${found.length}`);
  }
  sourceCounts[source.file] = found.length;
  rows.push(...found);
}

const unique = new Set(rows.map((row) => row.case_id));
if (unique.size !== 926) throw new Error(`Expected 926 unique IDs, found ${unique.size}`);

const familyCounts = {};
for (const row of rows) {
  const family = row.case_id.replace(/-\d+(?:\.\d+)?$/, "");
  familyCounts[family] = (familyCounts[family] ?? 0) + 1;
}

function csv(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const csvRows = rows.map((row) => {
  const record = Object.fromEntries(columns.map((column) => [column, ""]));
  return {
    ...record,
    ...row,
    target: "chromium",
    implementation_status: "planned",
    execution_status: "not_run",
    flaky: "false",
    repeat_index: "0",
    notes: row.parent_id ? `branch variant of ${row.parent_id}` : "",
  };
});

const csvPath = path.join(outputDir, "coverage-manifest.csv");
fs.writeFileSync(csvPath, [columns.join(","), ...csvRows.map((row) => columns.map((column) => csv(row[column])).join(","))].join("\n") + "\n", "utf8");

const gitSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
const summary = {
  generatedAt: new Date().toISOString(),
  gitSha,
  totalUniqueIds: unique.size,
  sourceCounts,
  familyCounts,
  status: "inventory_only",
  notes: "Priority, layer, applicability, fixtures and evidence must be filled per variant before execution.",
};
fs.writeFileSync(path.join(outputDir, "coverage-summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
console.log(JSON.stringify(summary, null, 2));
