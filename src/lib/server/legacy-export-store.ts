import { createHash } from "crypto";
import { resolve, sep } from "path";

/**
 * 旧版导出接口（/api/export-file）的落盘规则。
 *
 * 正式流程走 export-artifact-service；这里是它之外唯一还会把导出内容写进 `output/` 的路径，
 * 因此同样必须满足：只接受纯文件名、只落在当前用户自己的子目录里、解析后再确认一次没有越出该目录。
 */

export const LEGACY_EXPORT_EXTENSIONS: ReadonlySet<string> = new Set(["md", "html", "txt"]);

/** 由 userId 派生的目录名：不把用户 ID 本身写进路径，同时保证不同用户互相读不到对方的导出。 */
export function legacyExportScope(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 32);
}

export function legacyExportDirectory(outputDir: string, userId: string): string {
  return resolve(outputDir, legacyExportScope(userId));
}

/** 校验文件名并解析到 `outputDir/<scope>/` 之内；任何不合规的输入都抛“文件名无效”。 */
export function resolveLegacyExportPath(outputDir: string, userId: string, fileName: string): string {
  const invalid = () => new Error("文件名无效");
  if (typeof fileName !== "string" || fileName.length === 0 || fileName.length > 180) throw invalid();
  if (fileName.startsWith(".") || fileName.includes("..") || fileName.includes(":") || fileName.includes("\0")) throw invalid();
  // 显式拒绝两种分隔符：Windows 上两者都是路径分隔符，不能依赖当前平台的 path.basename。
  if (fileName.includes("/") || fileName.includes("\\")) throw invalid();
  const extension = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  if (!LEGACY_EXPORT_EXTENSIONS.has(extension)) throw invalid();
  const userDir = legacyExportDirectory(outputDir, userId);
  const filePath = resolve(userDir, fileName);
  if (!filePath.startsWith(userDir + sep)) throw invalid();
  return filePath;
}
