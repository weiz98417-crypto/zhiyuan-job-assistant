#!/usr/bin/env node
// 失败可观测门禁（11.2）：关键链路不得用空 catch 或 `.catch(() => "")` 静默吞掉异常。
// 允许读取错误响应体（response.text/res.text 等）；其他例外需显式注释
// `failure-observability-allow: <reason>`。
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOTS = [
  "src/lib/server/document-extraction",
  "src/lib/agent/tools",
  "src/lib/agent/runtime",
  "src/lib/memory",
  "src/lib/server",
  "src/app/api/agent",
  "src/app/api/evaluate",
  "src/app/api/profile",
];

const ALLOW = /failure-observability-allow|response\.text|res\.text|errText|errorText|\.text\(\)/;

function walk(directory) {
  const files = [];
  let entries;
  try { entries = readdirSync(directory); } catch { return files; }
  for (const entry of entries) {
    const full = path.join(directory, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) files.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(full)) files.push(full);
  }
  return files;
}

const violations = [];
const files = [...new Set(ROOTS.flatMap(walk))];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (ALLOW.test(line)) return;
    if (/\.catch\(\s*\(\s*\)\s*=>\s*""\s*\)/.test(line)) {
      violations.push(`${file}:${index + 1} 静默吞掉异常: ${line.trim()}`);
    }
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(line)) {
      violations.push(`${file}:${index + 1} 空 catch: ${line.trim()}`);
    }
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*return\s+""\s*;?\s*\}/.test(line)) {
      violations.push(`${file}:${index + 1} catch 返回空串: ${line.trim()}`);
    }
  });
}

if (violations.length) {
  console.error("失败可观测门禁失败：以下位置会静默降级，请记录 code/stage 或加显式豁免注释。");
  for (const violation of violations) console.error(`- ${violation}`);
  process.exit(1);
}
console.log(`失败可观测门禁通过：${ROOTS.length} 个关键目录未发现空 catch 或静默空串。`);
