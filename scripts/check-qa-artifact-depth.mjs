import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_DEPTH = 10;
const MAX_FILES = 20_000;

function scanTree(root) {
  let maxDepth = 0;
  let files = 0;
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    maxDepth = Math.max(maxDepth, depth);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push([full, depth + 1]);
      else files += 1;
    }
  }
  return { maxDepth, files };
}

function inspect(root) {
  const violations = [];
  for (const name of [".private", ".scratch"]) {
    const target = path.join(root, name);
    if (!fs.existsSync(target)) continue;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const stats = scanTree(path.join(target, entry.name));
      if (stats.maxDepth > MAX_DEPTH || stats.files > MAX_FILES) {
        violations.push({ path: `${name}/${entry.name}`, ...stats });
      }
    }
  }
  return violations;
}

function selfTest() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "qa-depth-"));
  try {
    const deep = path.join(fixture, ".private", "fixture", ...Array.from({ length: MAX_DEPTH + 1 }, (_, i) => `d${i}`));
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "evidence.json"), "{}");
    const violations = inspect(fixture);
    if (violations.length !== 1 || violations[0].maxDepth <= MAX_DEPTH) throw new Error("self-test failed to detect deep fixture");
    console.log("self-test: ok");
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const violations = inspect(process.cwd());
  if (violations.length) {
    console.error("QA artifact depth guard failed: archive deep evidence before building.");
    for (const item of violations) console.error(`${item.path}: depth=${item.maxDepth}, files=${item.files}`);
    process.exit(1);
  }
  console.log("QA artifact depth guard: ok");
}
