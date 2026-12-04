import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export async function readLatestDownload(filename: string): Promise<{ path: string; content: Buffer }> {
  const root = process.env.E2E_DOWNLOAD_ROOT ?? path.resolve('.private/full-browser-20261130');
  const entries = await readdir(root, { recursive: true });
  const candidates: Array<{ path: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    const normalized = entry.split(path.sep).join('/');
    if (!normalized.endsWith(`/downloads/${filename}`) && !normalized.endsWith(`-${filename}`) && path.posix.basename(normalized) !== filename) continue;
    const absolute = path.resolve(root, entry);
    const info = await stat(absolute);
    if (info.isFile()) candidates.push({ path: absolute, mtimeMs: info.mtimeMs });
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates[0];
  if (!selected) throw new Error(`Downloaded file not found under ${root}: ${filename}`);
  return { path: selected.path, content: await (await import('node:fs/promises')).readFile(selected.path) };
}
