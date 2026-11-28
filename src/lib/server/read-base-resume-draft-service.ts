import { getDataRepositories } from "@/lib/data-repositories";
import type { ResumeDraftRecord } from "@/lib/resume/document";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export const BASE_DRAFT_ARTIFACT_PREFIX = "draft_artifact_base_cv";

const BASE_SECTION_ORDER = ["summary", "education", "experience", "projects", "skills"] as const;
const BASE_SECTION_LABELS: Record<(typeof BASE_SECTION_ORDER)[number], string> = {
  summary: "个人概述", education: "教育背景", experience: "工作经历", projects: "项目经验", skills: "技能",
};

export class BaseResumeDraftReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseResumeDraftReadError";
  }
}

export interface BaseResumeDraftReadResult {
  artifactId: string;
  baseVersion: string;
  baseHash: string;
  createdAt: string;
  drafts: Array<{ id: string; sectionId: string; label: string; content: string }>;
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = value && typeof value === "object" ? value : (() => {
    try { return JSON.parse(String(value || "{}")); } catch { return {}; }
  })();
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function sectionOrder(sectionId: string): number {
  const index = BASE_SECTION_ORDER.indexOf(sectionId as (typeof BASE_SECTION_ORDER)[number]);
  return index === -1 ? BASE_SECTION_ORDER.length : index;
}

export function draftsFromDraftRows(rows: ResumeDraftRecord[]): BaseResumeDraftReadResult["drafts"] {
  return rows
    .map((row) => {
      const content = parseObject(row.content_json);
      const sectionId = String(content.sectionId || row.variant_id || "");
      const label = String(content.label || row.title || BASE_SECTION_LABELS[sectionId as (typeof BASE_SECTION_ORDER)[number]] || sectionId);
      return { id: row.id, sectionId, label, content: String(content.content || "") };
    })
    .filter((draft) => draft.content.trim().length > 0)
    .sort((left, right) => sectionOrder(left.sectionId) - sectionOrder(right.sectionId) || left.sectionId.localeCompare(right.sectionId));
}

export async function readBaseResumeDraftForAgent(
  principal: ExecutionPrincipal,
  input: { artifactId?: string } = {},
): Promise<BaseResumeDraftReadResult> {
  const repositories = getDataRepositories();
  const requested = String(input.artifactId || "").trim();
  let artifactId = requested;
  let createdAt = "";
  if (!artifactId) {
    const latest = await repositories.resumeDrafts.findLatestArtifactByPrefix(principal.userId, BASE_DRAFT_ARTIFACT_PREFIX);
    if (!latest) throw new BaseResumeDraftReadError("还没有可诊断的基础简历草稿；请先生成第一份基础简历草稿，或粘贴简历原文后诊断");
    artifactId = latest.artifactId;
    createdAt = latest.createdAt;
  }
  const rows = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (!rows.length) throw new BaseResumeDraftReadError(`未找到草稿 ${artifactId}；请确认草稿标识，或先让我读取最新基础草稿`);
  const drafts = draftsFromDraftRows(rows);
  if (!drafts.length) throw new BaseResumeDraftReadError(`草稿 ${artifactId} 没有可读的板块内容`);
  return {
    artifactId,
    baseVersion: rows[0]?.base_version || "",
    baseHash: rows[0]?.base_hash || "",
    createdAt: createdAt || (rows[0]?.created_at ? String(rows[0].created_at) : ""),
    drafts,
  };
}
