import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export class CliImportError extends Error {
  constructor(readonly status: 403 | 409, readonly code: string, message: string) { super(message); }
}

export function readOwnedCliFiles(ownerId: string): Map<string, string> {
  const root = fs.realpathSync(process.cwd());
  const manifestPath = path.join(root, "config", "cli-import-manifest.json");
  const required = () => new CliImportError(409, "CLI_IMPORT_OWNERSHIP_REQUIRED", "CLI 资料尚无可信账号归属，已保留原文件；请先由管理员核验归属与文件清单。");
  if (!fs.existsSync(manifestPath)) throw required();
  try {
    const manifestRealpath = fs.realpathSync(manifestPath);
    if (path.relative(root, manifestRealpath).startsWith("..") || path.isAbsolute(path.relative(root, manifestRealpath))) throw required();
  } catch (error) {
    if (error instanceof CliImportError) throw error;
    throw required();
  }
  let manifest: unknown;
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")); } catch { throw required(); }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw required();
  const value = manifest as Record<string, unknown>;
  if (value.version !== 1 || typeof value.ownerId !== "string" || !value.ownerId.trim()
    || !value.files || typeof value.files !== "object" || Array.isArray(value.files)) throw required();
  if (value.ownerId !== ownerId) throw new CliImportError(403, "CLI_IMPORT_OWNER_MISMATCH", "这些 CLI 资料未获准导入当前账号。");
  const files = new Map<string, string>();
  for (const [name, hash] of Object.entries(value.files)) {
    if (!/^(?:data\/applications\.md|config\/profile\.yml|reports\/[a-zA-Z0-9_\-.\u3400-\u9fff]+\.md)$/.test(name)
      || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw required();
    const filename = path.join(root, name);
    if (!fs.existsSync(filename)) throw new CliImportError(409, "CLI_IMPORT_SOURCE_CHANGED", "CLI 来源已变更，请重新核验清单后再导入。");
    const relative = path.relative(root, fs.realpathSync(filename));
    if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.statSync(filename).isFile()) throw required();
    const bytes = fs.readFileSync(filename);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new CliImportError(409, "CLI_IMPORT_SOURCE_CHANGED", "CLI 来源已变更，请重新核验清单后再导入。");
    files.set(name, bytes.toString("utf8"));
  }
  return files;
}
