import { NextResponse } from "next/server";
import { AuthGuardError, requireAuthenticated } from "@/lib/security/auth-guards";
import { CliImportError, readOwnedCliFiles } from "@/lib/server/owned-cli-files";
import path from "path";
import yaml from "js-yaml";

function parseApplications(content: string) {
  const apps: Record<string, unknown>[] = [];
  const lines = content.split("\n");
  let inTable = false;
  let invalidApplications = 0;

  for (const line of lines) {
    const row = line.trim();
    if (row.includes("Date") && row.includes("Company") && row.startsWith("|")) { inTable = true; continue; }
    if (!inTable || !row.startsWith("|") || /^\|[\s:|\-]+\|$/.test(row)) continue;
    const match = row.match(/^\|\s*(\d+)\s*\|\s*(\S+)\s*\|\s*(.+?)\s*\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|(.+?)\|$/);
    if (match) {
      apps.push({
        num: parseInt(match[1]),
        date: match[2].trim(),
        company: match[3].trim(),
        role: match[4].trim(),
        score: match[5].trim(),
        status: match[6].trim(),
        pdf: match[7].trim(),
        report: match[8].trim(),
        notes: match[9].trim(),
      });
    } else invalidApplications++;
  }

  return { applications: apps, invalidApplications };
}

function parseReport(filename: string, content: string) {
  const header: Record<string, string> = {};
  const lines = content.split("\n");

  for (const line of lines) {
    const kvMatch = line.match(/^\*\*(.+?):\*\*\s*(.+)$/);
    if (kvMatch) {
      header[kvMatch[1].trim()] = kvMatch[2].trim();
    }
  }

  // Extract report number from filename (e.g., "012-company-2025-01-01.md")
  const numMatch = filename.match(/^(\d+)/);
  const reportNum = numMatch ? parseInt(numMatch[1]) : 0;

  return {
    filename,
    reportNum,
    header,
    rawContent: content,
  };
}

function parseProfileYml(content: string): Record<string, unknown> {
  let profile: unknown;
  try { profile = yaml.load(content, { schema: yaml.JSON_SCHEMA }); }
  catch { throw new CliImportError(409, "CLI_IMPORT_INVALID_PROFILE", "CLI 画像 YAML 格式无效，原文件已保留，请修正后重新核验清单。"); }
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new CliImportError(409, "CLI_IMPORT_INVALID_PROFILE", "CLI 画像必须是字段对象，原文件已保留。");
  return profile as Record<string, unknown>;
}

export async function GET() {
  try {
    const user = await requireAuthenticated();
    const files = readOwnedCliFiles(user.userId);

    // Read applications.md
    let applications: Record<string, unknown>[] = [];
    let invalidApplications = 0;
    const applicationsMarkdown = files.get("data/applications.md");
    if (applicationsMarkdown) {
      const parsed = parseApplications(applicationsMarkdown);
      applications = parsed.applications;
      invalidApplications = parsed.invalidApplications;
    }

    // Read reports/*.md
    const reports: Record<string, unknown>[] = [];
    for (const [name, content] of files) if (name.startsWith("reports/")) reports.push(parseReport(path.basename(name), content));

    // Read config/profile.yml
    let profile: Record<string, unknown> = {};
    const profileYaml = files.get("config/profile.yml");
    if (profileYaml) profile = parseProfileYml(profileYaml);

    const hasData = applications.length > 0 || invalidApplications > 0 || reports.length > 0 || Object.keys(profile).length > 0;

    return NextResponse.json({
      success: true,
      data: {
        ownerId: user.userId,
        applications,
        invalidApplications,
        reports,
        profile,
        hasData,
        summary: `找到 ${applications.length} 条申请、${reports.length} 份报告、${Object.keys(profile).length} 个配置项`,
      },
    });
  } catch (error: unknown) {
    if (error instanceof AuthGuardError) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: error.status });
    if (error instanceof CliImportError) return NextResponse.json({ success: false, code: error.code, error: error.message }, { status: error.status });
    console.error("[data/import] unavailable");
    return NextResponse.json(
      { success: false, error: "CLI 资料读取暂不可用，请稍后重试。" },
      { status: 503 },
    );
  }
}
