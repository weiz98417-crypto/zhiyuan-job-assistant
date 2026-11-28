import { getDataRepositories } from "@/lib/data-repositories";
import { canonicalResumeSectionsJson, stableResumeHash, type ResumeDraftRecord } from "@/lib/resume/document";
import { stableContentHash } from "@/lib/agent/verified-action";
import { BASE_DRAFT_ARTIFACT_PREFIX, draftsFromDraftRows } from "@/lib/server/read-base-resume-draft-service";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export class BaseResumeDraftApplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseResumeDraftApplyError";
  }
}

export interface BaseResumeDraftApplyResult {
  artifactId: string;
  baseVersion: string;
  versionId: string;
  contentHash: string;
  sections: Array<{ id: string; title: string; content: string }>;
  alreadyApplied?: boolean;
  readBackVerified: true;
}

interface CvVersionLike {
  id?: string;
  label?: string;
  sections?: Array<{ id?: string; title?: string; content?: string }>;
  [key: string]: unknown;
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function cvVersions(cvData: Record<string, unknown>): Record<string, CvVersionLike> {
  const versions = cvData.versions;
  return versions && typeof versions === "object" && !Array.isArray(versions)
    ? versions as Record<string, CvVersionLike>
    : {};
}

function sectionsHaveContent(version: CvVersionLike | undefined): boolean {
  return Boolean(version?.sections?.some((section) => typeof section.content === "string" && section.content.trim().length > 0));
}

async function resolveDraftRows(
  userId: string,
  artifactId: string | undefined,
): Promise<{ artifactId: string; rows: ResumeDraftRecord[] }> {
  const repositories = getDataRepositories();
  const requested = String(artifactId || "").trim();
  if (requested) {
    const rows = await repositories.resumeDrafts.listByArtifact(requested, userId);
    if (!rows.length) throw new BaseResumeDraftApplyError(`未找到草稿 ${requested}；请确认草稿标识`);
    return { artifactId: requested, rows };
  }
  const latest = await repositories.resumeDrafts.findLatestArtifactByPrefix(userId, BASE_DRAFT_ARTIFACT_PREFIX);
  if (!latest) throw new BaseResumeDraftApplyError("还没有可应用的基础简历草稿；请先生成基础草稿");
  const rows = await repositories.resumeDrafts.listByArtifact(latest.artifactId, userId);
  if (!rows.length) throw new BaseResumeDraftApplyError("最新基础草稿为空，无法应用");
  return { artifactId: latest.artifactId, rows };
}

function expectedFromDraft(rows: ResumeDraftRecord[]): {
  baseVersion: string;
  sections: Array<{ id: string; title: string; content: string }>;
  contentHash: string;
  versionId: string;
} {
  const baseVersion = String(rows[0]?.base_version || "");
  const sections = draftsFromDraftRows(rows).map((draft) => ({ id: draft.sectionId, title: draft.label, content: draft.content }));
  if (!sections.length) throw new BaseResumeDraftApplyError("草稿没有可应用的板块内容");
  const contentHash = stableResumeHash(canonicalResumeSectionsJson(sections));
  return { baseVersion, sections, contentHash, versionId: `basecv_${contentHash.slice(0, 12)}` };
}

/** Expected formal-CV version for an approved base draft (used by apply + reconcile). */
export async function resolveBaseDraftApplyExpectation(
  principal: ExecutionPrincipal,
  input: { artifactId?: string; baseVersion?: string },
): Promise<{ artifactId: string; baseVersion: string; sections: Array<{ id: string; title: string; content: string }>; contentHash: string; versionId: string }> {
  const source = await resolveDraftRows(principal.userId, input.artifactId);
  const expected = expectedFromDraft(source.rows);
  const requestedVersion = String(input.baseVersion || "").trim();
  if (requestedVersion && requestedVersion !== expected.baseVersion) {
    throw new BaseResumeDraftApplyError(`草稿版本已变化（当前 ${expected.baseVersion || "未记录"}，你批准的是 ${requestedVersion}）；请重新读取并展开最新版再批准`);
  }
  return { artifactId: source.artifactId, ...expected };
}

export async function applyBaseResumeDraftForAgent(
  principal: ExecutionPrincipal,
  input: { artifactId?: string; baseVersion: string },
): Promise<BaseResumeDraftApplyResult> {
  const repositories = getDataRepositories();
  const expected = await resolveBaseDraftApplyExpectation(principal, input);
  const cvRow = await repositories.cv.get(principal.userId);
  const current = parseObject(cvRow?.data_json);
  const versions = cvVersions(current);
  const activeId = typeof current.activeVersion === "string" ? current.activeVersion : "";
  const existingVersion = versions[expected.versionId];
  if (existingVersion && stableResumeHash(canonicalResumeSectionsJson(existingVersion.sections || [])) === expected.contentHash) {
    return {
      artifactId: expected.artifactId,
      baseVersion: expected.baseVersion,
      versionId: expected.versionId,
      contentHash: expected.contentHash,
      sections: expected.sections,
      alreadyApplied: true,
      readBackVerified: true,
    };
  }
  if (sectionsHaveContent(versions[activeId])) {
    throw new BaseResumeDraftApplyError("已有正式简历版本，不能用基础草稿整体覆盖；请改用简历修改提案逐段应用");
  }
  const nextData = {
    activeVersion: expected.versionId,
    versions: {
      ...versions,
      [expected.versionId]: {
        id: expected.versionId,
        label: "基础简历（已批准）",
        sections: expected.sections,
        source: "base_draft_apply",
        baseDraftArtifactId: expected.artifactId,
        baseDraftVersion: expected.baseVersion,
        approvedAt: new Date().toISOString(),
      },
    },
  };
  if (!cvRow) {
    await repositories.cv.upsert(principal.userId, nextData);
  } else {
    await repositories.cv.upsertIfCurrent(principal.userId, nextData, {
      activeVersion: activeId,
      baseHash: stableContentHash(versions[activeId] || null),
    });
  }
  const readBackRow = await repositories.cv.get(principal.userId);
  const readBack = parseObject(readBackRow?.data_json);
  const readBackVersion = cvVersions(readBack)[expected.versionId];
  const readBackOk = readBack.activeVersion === expected.versionId
    && Boolean(readBackVersion?.sections)
    && canonicalResumeSectionsJson(readBackVersion!.sections!) === canonicalResumeSectionsJson(expected.sections);
  if (!readBackOk) throw new Error("正式简历写入后读回校验失败");
  return {
    artifactId: expected.artifactId,
    baseVersion: expected.baseVersion,
    versionId: expected.versionId,
    contentHash: expected.contentHash,
    sections: expected.sections,
    readBackVerified: true,
  };
}

export async function reconcileBaseResumeDraftApply(
  principal: ExecutionPrincipal,
  input: { artifactId?: string; baseVersion?: string },
): Promise<{ state: "verified" | "not_executed" | "unknown"; summary: string; expected?: BaseResumeDraftApplyResult }> {
  let expected: Awaited<ReturnType<typeof resolveBaseDraftApplyExpectation>>;
  try {
    // Reconciliation must tolerate a newer draft version existing now: compare the
    // version the apply call targeted, not "latest".
    expected = await resolveBaseDraftApplyExpectation(principal, { artifactId: input.artifactId });
  } catch {
    return { state: "unknown", summary: "无法读取用于对账的基础草稿" };
  }
  const cvRow = await getDataRepositories().cv.get(principal.userId);
  const readBack = parseObject(cvRow?.data_json);
  const version = cvVersions(readBack)[expected.versionId];
  if (!version?.sections) return { state: "not_executed", summary: "正式简历里没有这个基础草稿版本" };
  if (stableResumeHash(canonicalResumeSectionsJson(version.sections)) !== expected.contentHash) {
    return { state: "unknown", summary: "正式简历存在同名版本，但内容与草稿不一致" };
  }
  return {
    state: "verified",
    summary: "基础草稿已保存为正式简历版本且读回一致",
    expected: {
      artifactId: expected.artifactId,
      baseVersion: expected.baseVersion,
      versionId: expected.versionId,
      contentHash: expected.contentHash,
      sections: expected.sections,
      readBackVerified: true,
    },
  };
}
