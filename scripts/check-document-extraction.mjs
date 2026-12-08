#!/usr/bin/env node
/**
 * Post-build guard for the document first mile (#5).
 *
 * A text PDF is the main path for resume/JD import. `next build` used to bundle
 * pdfjs without its worker asset, every parse threw, and the error was swallowed
 * into an empty string. This check asserts the three things that must stay true:
 *   1. pdfjs is externalized so its worker resolves from node_modules;
 *   2. the worker asset exists;
 *   3. a real text PDF parses in-process, quickly and with the expected text.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = process.cwd();
const failures = [];

function fail(message) {
  failures.push(message);
}

function assertPdfjsExternalized() {
  const configPath = path.join(root, "next.config.ts");
  const config = fs.readFileSync(configPath, "utf8");
  for (const name of ["pdf-parse", "pdfjs-dist"]) {
    if (!new RegExp(`serverExternalPackages[\\s\\S]{0,400}["']${name}["']`).test(config)) {
      fail(`next.config.ts must list ${name} in serverExternalPackages`);
    }
  }
}

function assertWorkerAsset() {
  const candidates = [
    "pdfjs-dist/build/pdf.worker.mjs",
    "pdfjs-dist/legacy/build/pdf.worker.mjs",
  ];
  const resolved = candidates
    .map((candidate) => {
      try {
        return require.resolve(candidate);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (resolved.length === 0) {
    fail("pdfjs worker asset is not resolvable (pdfjs-dist/build/pdf.worker.mjs)");
    return;
  }
  const worker = resolved[0];
  if (!fs.existsSync(worker) || fs.statSync(worker).size === 0) {
    fail(`pdfjs worker asset is missing or empty: ${worker}`);
  }
}

function samplePdf() {
  const textLines = [
    "Zhiyuan resume extraction build check",
    "Product manager with five years of search experience.",
  ];
  const stream = [
    "BT",
    "/F1 14 Tf",
    "72 720 Td",
    `(${textLines[0]}) Tj`,
    "0 -24 Td",
    `(${textLines[1]}) Tj`,
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

async function assertRealParse() {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(samplePdf()) });
  const startedAt = Date.now();
  try {
    const result = await parser.getText();
    const elapsed = Date.now() - startedAt;
    const text = String(result.text || "");
    if (!text.includes("Zhiyuan")) fail(`text PDF parsed without expected content: ${JSON.stringify(text.slice(0, 80))}`);
    if (elapsed > 5_000) fail(`text PDF extraction took ${elapsed}ms (>5000ms)`);
    console.log(`[check:document-extraction] text PDF parsed in ${elapsed}ms (${text.trim().length} chars)`);
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

assertPdfjsExternalized();
assertWorkerAsset();
await assertRealParse();

if (failures.length > 0) {
  for (const failure of failures) console.error(`[check:document-extraction] FAIL ${failure}`);
  process.exit(1);
}
console.log("[check:document-extraction] ok");
