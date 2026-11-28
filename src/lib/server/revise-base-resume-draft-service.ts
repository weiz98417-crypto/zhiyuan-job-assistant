import { createHash } from "crypto";
import { getDataRepositories } from "@/lib/data-repositories";
import { stableResumeHash, type ResumeDraftRecord } from "@/lib/resume/document";
import { validateResumeSectionContent, type ResumeSectionId } from "@/lib/agent/resume-save-guard";
import {
  BASE_DRAFT_ARTIFACT_PREFIX,
  draftsFromDraftRows,
} from "@/lib/server/read-base-resume-draft-service";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

const SECTION_IDS: readonly ResumeSectionId[] = ["summary", "education", "experience", "projects", "skills"];

export class BaseResumeDraftRevisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseResumeDraftRevisionError";
  }
}

export interface SectionDiffLine {
  type: "same" | "removed" | "added";
  text: string;
}

export interface BaseResumeDraftRevisionResult {
  artifactId: string;
  previousArtifactId: string;
  baseVersion: string;
  previousBaseVersion: string;
  sectionId: ResumeSectionId;
  draftIds: string[];
  diff: SectionDiffLine[];
  drafts: Array<{ id: string; sectionId: string; label: string; content: string }>;
  readBackVerified: true;
}

export function buildSectionDiff(before: string, after: string): SectionDiffLine[] {
  const left = before.replace(/\r/g, "").split("\n");
  const right = after.replace(/\r/g, "").split("\n");
  const dp: number[][] = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      dp[i][j] = left[i] === right[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const diff: SectionDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      diff.push({ type: "same", text: left[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: "removed", text: left[i] });
      i++;
    } else {
      diff.push({ type: "added", text: right[j] });
      j++;
    }
  }
  while (i < left.length) diff.push({ type: "removed", text: left[i++] });
  while (j < right.length) diff.push({ type: "added", text: right[j++] });
  return diff;
}

export function renderSectionDiff(diff: SectionDiffLine[]): string {
  return diff
    .filter((line) => line.type !== "same" || line.text.trim())
    .map((line) => `${line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}${line.text}`)
    .join("\n");
}

export function nextBaseVersion(version: string): string {
  const match = /^base-v(\d+)$/.exec(version.trim());
  return match ? `base-v${Number(match[1]) + 1}` : "base-v2";
}

/** Target a single exact snippet so every other character of the section stays identical. */
export function applyTargetedRevision(original: string, findText: string, replaceText: string): string {
  const needle = String(findText || "");
  if (!needle.trim()) throw new BaseResumeDraftRevisionError("请提供要替换的原句（findText），且必须与草稿逐字一致");
  const occurrences = original.split(needle).length - 1;
  if (occurrences === 0) throw new BaseResumeDraftRevisionError("草稿的目标板块里找不到这段原句；请先读取草稿并逐字引用要改的句子");
  if (occurrences > 1) throw new BaseResumeDraftRevisionError("这段原句在目标板块里出现多次；请引用更长、唯一的句子");
  return original.replace(needle, String(replaceText || "").replace(/\r/g, "")).trim();
}

function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24)}`;
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = value && typeof value === "object" ? value : (() => {
    try { return JSON.parse(String(value || "{}")); } catch { return {}; }
  })();
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function rowSectionId(row: ResumeDraftRecord): string {
  const content = parseObject(row.content_json);
  return String(content.sectionId || row.variant_id || "");
}

async function resolveSourceRows(
  userId: string,
  artifactId: string | undefined,
): Promise<{ artifactId: string; rows: ResumeDraftRecord[] }> {
  const repositories = getDataRepositories();
  const requested = String(artifactId || "").trim();
  if (requested) {
    const rows = await repositories.resumeDrafts.listByArtifact(requested, userId);
    if (!rows.length) throw new BaseResumeDraftRevisionError(`未找到草稿 ${requested}；请确认草稿标识`);
    return { artifactId: requested, rows };
  }
  const latest = await repositories.resumeDrafts.findLatestArtifactByPrefix(userId, BASE_DRAFT_ARTIFACT_PREFIX);
  if (!latest) throw new BaseResumeDraftRevisionError("还没有可修订的基础简历草稿；请先生成基础草稿");
  const rows = await repositories.resumeDrafts.listByArtifact(latest.artifactId, userId);
  if (!rows.length) throw new BaseResumeDraftRevisionError("最新基础草稿为空，无法修订");
  return { artifactId: latest.artifactId, rows };
}

export async function reviseBaseResumeDraftForAgent(
  principal: ExecutionPrincipal,
  input: { artifactId?: string; sectionId: string; findText: string; replaceText: string; instruction?: string },
): Promise<BaseResumeDraftRevisionResult> {
  const repositories = getDataRepositories();
  const sectionId = String(input.sectionId || "").trim() as ResumeSectionId;
  if (!SECTION_IDS.includes(sectionId)) {
    throw new BaseResumeDraftRevisionError("请指定要修订的板块：summary/education/experience/projects/skills");
  }

  const source = await resolveSourceRows(principal.userId, input.artifactId);
  const targetRow = source.rows.find((row) => rowSectionId(row) === sectionId);
  if (!targetRow) throw new BaseResumeDraftRevisionError(`草稿 ${source.artifactId} 没有「${sectionId}」板块`);
  const originalContent = String(parseObject(targetRow.content_json).content || "");
  if (!originalContent.trim()) throw new BaseResumeDraftRevisionError(`草稿的「${sectionId}」板块内容为空，无法做局部修订`);
  const revisedContent = applyTargetedRevision(originalContent, input.findText, input.replaceText);
  const validation = validateResumeSectionContent(sectionId, revisedContent, { skipMinLength: true });
  if (!validation.valid) throw new BaseResumeDraftRevisionError(`修订后的板块内容不合法：${validation.reason || "未通过写入校验"}`);
  if (originalContent.trim() === revisedContent) {
    throw new BaseResumeDraftRevisionError("修订内容与原板块一致，没有需要生成的新版本");
  }

  const previousBaseVersion = String(source.rows[0]?.base_version || "");
  const baseVersion = nextBaseVersion(previousBaseVersion || "base-v1");
  const diff = buildSectionDiff(originalContent, revisedContent);
  if (!diff.some((line) => line.type !== "same")) {
    throw new BaseResumeDraftRevisionError("修订内容没有产生任何差异");
  }
  const revisedHash = stableResumeHash(JSON.stringify({ sectionId, content: revisedContent }));
  const artifactId = stableId("draft_artifact_base_cv", principal.userId, source.artifactId, sectionId, revisedHash);
  const existing = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (existing.length) {
    return revisionResult(existing, source.artifactId, previousBaseVersion, sectionId, diff);
  }

  const sections = source.rows
    .map((row) => {
      const content = parseObject(row.content_json);
      const rowSection = rowSectionId(row);
      return {
        sectionId: rowSection,
        label: String(content.label || row.title || rowSection),
        content: rowSection === sectionId ? revisedContent : String(content.content || ""),
      };
    })
    .filter((section) => section.content.trim().length > 0);
  const baseHash = stableResumeHash(JSON.stringify(sections.map((section) => ({ id: section.sectionId, content: section.content }))));
  const drafts: ResumeDraftRecord[] = sections.map((section) => ({
    id: stableId("draft_base", principal.userId, artifactId, section.sectionId),
    document_id: null,
    artifact_id: artifactId,
    variant_id: section.sectionId,
    title: section.label,
    status: "draft",
    base_version: baseVersion,
    base_hash: baseHash,
    patches_json: JSON.stringify([{ sectionId, originalContent, revisedContent }]),
    content_json: JSON.stringify({
      sectionId: section.sectionId,
      label: section.label,
      content: section.content,
      source: section.sectionId === sectionId ? "agent_revision" : "approved_profile_fields",
      ...(section.sectionId === sectionId ? { previousArtifactId: source.artifactId, previousBaseVersion: previousBaseVersion || "base-v1" } : {}),
    }),
    integrity_json: JSON.stringify({
      checks: [{ code: "base_draft_local_revision", passed: true }],
      revision: {
        sourceArtifactId: source.artifactId,
        sourceBaseVersion: previousBaseVersion || "base-v1",
        sectionId,
        instruction: String(input.instruction || "").slice(0, 500),
        diff,
      },
    }),
  }));
  await repositories.resumeDrafts.createArtifact(drafts, principal.userId);
  const readBack = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  const byId = new Map(readBack.map((row) => [row.id, row]));
  const readBackOk = drafts.every((draft) => {
    const stored = byId.get(draft.id);
    if (!stored) return false;
    return String(parseObject(draft.content_json).content) === String(parseObject(stored.content_json).content);
  });
  if (!readBackOk) throw new Error("基础简历草稿修订持久化后读回校验失败");
  return revisionResult(readBack, source.artifactId, previousBaseVersion, sectionId, diff);
}

function revisionResult(
  rows: ResumeDraftRecord[],
  previousArtifactId: string,
  previousBaseVersion: string,
  sectionId: ResumeSectionId,
  diff: SectionDiffLine[],
): BaseResumeDraftRevisionResult {
  return {
    artifactId: rows[0]?.artifact_id || "",
    previousArtifactId,
    baseVersion: rows[0]?.base_version || "base-v2",
    previousBaseVersion: previousBaseVersion || "base-v1",
    sectionId,
    draftIds: rows.map((row) => row.id),
    diff,
    drafts: draftsFromDraftRows(rows),
    readBackVerified: true,
  };
}
