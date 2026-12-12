import { createHash, randomUUID } from "node:crypto";
import type { CVData, CVSection } from "@/types";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import { withPostgresClient } from "@/lib/postgres";
import { createDefaultCVData } from "@/lib/cv-storage";
import { validateResumeSectionContent, type ResumeSectionId } from "@/lib/agent/resume-save-guard";
import { stableContentHash } from "@/lib/agent/verified-action";
import { cvWriteToken } from "@/lib/resume/cv-snapshot";
import {
  RESUME_SECTION_ORDER,
  stableResumeHash,
  type ResumeDraftRecord,
} from "@/lib/resume/document";

export const ZERO_START_DRAFT_APPROACH = "zero_start_base";

/**
 * N-33：提交“保存为正式简历”时，先用服务端状态判断有没有待提交的草稿。
 * 有草稿就走 commit_resume_draft 整稿提升；不能靠模型再生成 section 提案。
 */
export async function findPendingResumeDraft(
  principal: ExecutionPrincipal,
): Promise<{ artifactId: string; title: string } | null> {
  const rows = await getDataRepositories().resumeDrafts.listLatestByUser(principal.userId, {
    status: "draft",
    approach: ZERO_START_DRAFT_APPROACH,
  });
  const latest = rows[0];
  if (!latest?.artifact_id) return null;
  return { artifactId: latest.artifact_id, title: latest.title || "基础简历" };
}

/**
 * F-03：同一轮“补充事实 + 提交”时，必须先在本次 Run 里创建修订草稿，
 * 否则会把补充前的旧草稿冻结成第一个审批 Gate。
 */
export async function hasResumeDraftCreationInRun(
  principal: ExecutionPrincipal,
  runId: string | undefined,
): Promise<boolean> {
  if (!runId) return false;
  return withPostgresClient(async (client) => {
    const result = await client.query(
      `SELECT 1 FROM agent_tool_attempts
        WHERE run_id = $1 AND user_id = $2 AND tool_name = 'create_resume_draft' AND status = 'succeeded'
        LIMIT 1`,
      [runId, principal.userId],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

const SECTION_TITLES: Record<ResumeSectionId, string> = {
  summary: "个人概述",
  experience: "工作经历",
  projects: "项目经验",
  education: "教育背景",
  skills: "技能",
};

export interface CreateResumeDraftInput {
  sections: Partial<Record<ResumeSectionId, string>>;
  title?: string;
  baseArtifactId?: string;
  requestKey?: string;
}

export interface ResumeDraftSectionEntry {
  id: string;
  sectionId: ResumeSectionId;
  title: string;
  content: string;
  contentHash: string;
}

export interface ResumeDraftSectionDiff {
  sectionId: ResumeSectionId;
  title: string;
  previousContent: string;
  nextContent: string;
}

export interface CreatedResumeDraftResult {
  artifactId: string;
  title: string;
  baseArtifactId?: string;
  contentHash: string;
  drafts: ResumeDraftSectionEntry[];
  diffs: ResumeDraftSectionDiff[];
  readBackVerified: true;
}

export interface FrozenResumeDraftCommit {
  artifactId: string;
  label: string;
  contentHash: string;
  expectedCvToken: string;
  expectedActiveVersion: string;
  expectedBaseHash: string;
}

export interface CommittedResumeDraftResult {
  artifactId: string;
  versionId: string;
  label: string;
  contentHash: string;
  sections: CVSection[];
  readBackVerified: true;
}

export interface ResumeDraftCommitReconciliation {
  state: "verified" | "not_executed" | "unknown";
  summary: string;
  data?: CommittedResumeDraftResult;
}

export class ResumeDraftServiceError extends Error {
  constructor(
    public readonly code: "not_found" | "invalid_input" | "conflict" | "verification_failed",
    message: string,
  ) {
    super(message);
    this.name = "ResumeDraftServiceError";
  }
}

export async function createResumeDraftForUser(
  principal: ExecutionPrincipal,
  input: CreateResumeDraftInput,
): Promise<CreatedResumeDraftResult> {
  const repositories = getDataRepositories();
  const baseArtifactId = stringValue(input.baseArtifactId);
  let previousBySection = new Map<ResumeSectionId, string>();
  let baseTitle = "";

  if (baseArtifactId) {
    const baseDrafts = await repositories.resumeDrafts.listByArtifact(baseArtifactId, principal.userId);
    if (baseDrafts.length === 0) {
      throw new ResumeDraftServiceError("not_found", "未找到要修订的基础简历草稿，请先生成草稿或核对草稿标识。");
    }
    previousBySection = extractSectionsFromDrafts(baseDrafts);
    baseTitle = stringValue(parseObject(baseDrafts[0]?.content_json).draftTitle) || "";
  }

  const incoming = normalizeSectionMap(input.sections);
  const merged = new Map<ResumeSectionId, string>();
  for (const sectionId of RESUME_SECTION_ORDER) {
    if (incoming.has(sectionId)) {
      const value = incoming.get(sectionId) || "";
      if (value) merged.set(sectionId, value);
    } else if (previousBySection.has(sectionId)) {
      const value = previousBySection.get(sectionId) || "";
      if (value) merged.set(sectionId, value);
    }
  }

  if (merged.size === 0) {
    throw new ResumeDraftServiceError("invalid_input", "简历草稿至少需要包含一个非空板块正文。");
  }

  for (const [sectionId, content] of merged.entries()) {
    const validation = validateResumeSectionContent(sectionId, content);
    if (!validation.valid) {
      throw new ResumeDraftServiceError("invalid_input", `${SECTION_TITLES[sectionId]}校验未通过：${validation.reason || "内容无效"}`);
    }
  }

  const draftTitle = stringValue(input.title) || baseTitle || "通用基础简历草稿";
  const mergedHash = computeSectionsContentHash(merged);
  const artifactId = deterministicId("draft_base_cv", principal.userId, input.requestKey);

  const existing = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (existing.length > 0) {
    const existingSections = extractSectionsFromDrafts(existing);
    if (computeSectionsContentHash(existingSections) !== mergedHash) {
      throw new ResumeDraftServiceError("conflict", "同一请求标识已绑定到不同的基础简历草稿。");
    }
    return buildCreatedResult(artifactId, draftTitle, baseArtifactId || undefined, existing, previousBySection);
  }

  const records: ResumeDraftRecord[] = [];
  for (const sectionId of RESUME_SECTION_ORDER) {
    const content = merged.get(sectionId);
    if (!content) continue;
    const previousContent = previousBySection.get(sectionId) || "";
    const contentHash = stableResumeHash(content);
    records.push({
      id: deterministicId(`draft_base_${sectionId}`, principal.userId, input.requestKey ? `${input.requestKey}:${sectionId}` : undefined),
      document_id: null,
      artifact_id: artifactId,
      variant_id: `base_${sectionId}`,
      title: SECTION_TITLES[sectionId],
      status: "draft",
      base_version: "",
      base_hash: baseArtifactId || "",
      patches_json: JSON.stringify([{
        sectionId,
        originalContent: previousContent,
        proposedContent: content,
        proposedHash: contentHash,
      }]),
      content_json: JSON.stringify({
        sectionId,
        label: SECTION_TITLES[sectionId],
        draftTitle,
        content,
        approach: ZERO_START_DRAFT_APPROACH,
        baseArtifactId: baseArtifactId || undefined,
      }),
      integrity_json: JSON.stringify({
        contentHash,
        compactLength: content.replace(/\s/g, "").length,
        valid: true,
      }),
    });
  }

  await repositories.resumeDrafts.createArtifact(records, principal.userId);
  const readBack = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (!draftReadBackMatches(records, readBack)) {
    throw new ResumeDraftServiceError("verification_failed", "基础简历草稿持久化后读回校验失败。");
  }

  return buildCreatedResult(artifactId, draftTitle, baseArtifactId || undefined, readBack, previousBySection);
}

export interface ResumeDraftCreationReconciliation {
  state: "verified" | "not_executed" | "unknown";
  summary: string;
  data?: CreatedResumeDraftResult;
}

/**
 * Reconcile a possibly-dispatched create_resume_draft attempt.
 * Draft creation is a single transaction over resume_drafts; if the exact
 * merged content is not present, it did not happen. If it is present, the
 * draft can be reused without creating a duplicate.
 */
export async function reconcileResumeDraftCreationForUser(
  principal: ExecutionPrincipal,
  input: CreateResumeDraftInput & { artifactId?: string },
): Promise<ResumeDraftCreationReconciliation> {
  const repositories = getDataRepositories();
  // 没有确定 artifactId 时不能靠“最新草稿内容相同”猜测：可能命中另一轮 Run
  // 的同内容草稿，也可能因后续草稿覆盖而误判未执行。
  const artifactId = stringValue(input.artifactId);
  if (!artifactId) {
    return { state: "unknown", summary: "缺少可核对的草稿 artifactId，无法确认创建是否已生效" };
  }
  const rows = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (rows.length === 0) return { state: "not_executed", summary: `基础简历草稿 ${artifactId} 不存在，创建未执行` };
  const actual = extractSectionsFromDrafts(rows);
  const incoming = normalizeSectionMap(input.sections);
  const expectedHash = computeSectionsContentHash(new Map([...incoming].filter(([, value]) => Boolean(value))));
  if (computeSectionsContentHash(actual) !== expectedHash) {
    return { state: "unknown", summary: `基础简历草稿 ${artifactId} 已存在但内容与本次参数不一致` };
  }
  const title = stringValue(parseObject(rows[0]?.content_json).draftTitle) || input.title || "通用基础简历草稿";
  return {
    state: "verified",
    summary: `基础简历草稿 ${artifactId} 已存在且内容一致，无需重复创建`,
    data: buildCreatedResult(artifactId, title, stringValue(input.baseArtifactId) || undefined, rows, new Map()),
  };
}

export async function getLatestBaseResumeDraftForUser(
  principal: ExecutionPrincipal,
): Promise<{
  artifactId: string;
  title: string;
  status: ResumeDraftRecord["status"];
  contentHash: string;
  sections: ResumeDraftSectionEntry[];
} | null> {
  const repositories = getDataRepositories();
  const rows = await repositories.resumeDrafts.listLatestByUser(principal.userId, {
    status: "draft",
    approach: ZERO_START_DRAFT_APPROACH,
  });
  if (rows.length === 0) return null;
  const sections = draftRowsToEntries(rows);
  if (sections.length === 0) return null;
  const title = stringValue(parseObject(rows[0]?.content_json).draftTitle) || "通用基础简历草稿";
  const contentHash = computeSectionsContentHash(new Map(sections.map((item) => [item.sectionId, item.content])));
  return {
    artifactId: rows[0]!.artifact_id,
    title,
    status: rows[0]!.status,
    contentHash,
    sections,
  };
}

export async function freezeResumeDraftCommitForUser(
  principal: ExecutionPrincipal,
  args: Record<string, unknown>,
): Promise<FrozenResumeDraftCommit> {
  const repositories = getDataRepositories();
  let artifactId = stringValue(args.artifactId);
  let draftRows = artifactId
    ? await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId)
    : await repositories.resumeDrafts.listLatestByUser(principal.userId, {
        status: "draft",
        approach: ZERO_START_DRAFT_APPROACH,
      });

  if (draftRows.length === 0) {
    throw new ResumeDraftServiceError("not_found", "未找到可保存的基础简历草稿，请先生成草稿。");
  }
  artifactId = draftRows[0]!.artifact_id;
  if (draftRows.every((row) => row.status === "discarded")) {
    throw new ResumeDraftServiceError("conflict", "该基础简历草稿已废弃，不能写入正式简历。");
  }
  if (draftRows.every((row) => row.status === "applied")) {
    throw new ResumeDraftServiceError("conflict", "该基础简历草稿已经写入正式简历，无需重复审批。");
  }

  const sections = extractSectionsFromDrafts(draftRows);
  if (sections.size === 0) {
    throw new ResumeDraftServiceError("invalid_input", "基础简历草稿正文为空，无法保存。");
  }
  const contentHash = computeSectionsContentHash(sections);
  const requestedHash = stringValue(args.contentHash);
  if (requestedHash && requestedHash !== contentHash) {
    throw new ResumeDraftServiceError("conflict", "草稿内容已变化，请重新审阅后再批准保存。");
  }

  const cvRow = await repositories.cv.get(principal.userId);
  const currentCv = parseCvObject(cvRow?.data_json);
  const expectedActiveVersion = stringValue(currentCv.activeVersion);
  const currentVersions = parseObject(currentCv.versions);
  const expectedBaseHash = expectedActiveVersion ? stableContentHash(currentVersions[expectedActiveVersion] || null) : "";
  const expectedCvToken = cvWriteToken(cvRow?.data_json, cvRow?.write_revision);
  const label = stringValue(args.label)
    || stringValue(parseObject(draftRows[0]?.content_json).draftTitle)
    || "基础简历";

  return {
    artifactId,
    label,
    contentHash,
    expectedCvToken,
    expectedActiveVersion,
    expectedBaseHash,
  };
}

export async function commitResumeDraftForUser(
  principal: ExecutionPrincipal,
  input: {
    artifactId: string;
    label?: string;
    contentHash?: string;
    expectedCvToken?: string;
    expectedActiveVersion?: string;
    expectedBaseHash?: string;
  },
): Promise<CommittedResumeDraftResult> {
  const repositories = getDataRepositories();
  const artifactId = stringValue(input.artifactId);
  if (!artifactId) {
    throw new ResumeDraftServiceError("invalid_input", "缺少基础简历草稿 artifactId，无法提交。");
  }

  const draftRows = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (draftRows.length === 0) {
    throw new ResumeDraftServiceError("not_found", "未找到对应的基础简历草稿。");
  }
  const sectionsMap = extractSectionsFromDrafts(draftRows);
  if (sectionsMap.size === 0) {
    throw new ResumeDraftServiceError("invalid_input", "基础简历草稿正文为空，无法写入正式简历。");
  }
  const contentHash = computeSectionsContentHash(sectionsMap);
  if (input.contentHash && input.contentHash !== contentHash) {
    throw new ResumeDraftServiceError("conflict", "草稿正文哈希与批准快照不一致，已阻止写入。");
  }

  const label = stringValue(input.label)
    || stringValue(parseObject(draftRows[0]?.content_json).draftTitle)
    || "基础简历";

  // Idempotent return if already applied and canonical CV matches
  if (draftRows.every((row) => row.status === "applied")) {
    const existingCv = await repositories.cv.get(principal.userId);
    const verified = verifyFormalCvMatchesSections(existingCv?.data_json, sectionsMap);
    if (!verified) {
      throw new ResumeDraftServiceError("verification_failed", "已提交的简历草稿与当前正式简历读回不一致。");
    }
    return {
      artifactId,
      versionId: verified.versionId,
      label: verified.label || label,
      contentHash,
      sections: verified.sections,
      readBackVerified: true,
    };
  }

  if (draftRows.some((row) => row.status === "discarded")) {
    throw new ResumeDraftServiceError("conflict", "该草稿已废弃，不能写入正式简历。");
  }

  const snapshot = await repositories.cv.getSnapshot(principal.userId);
  const currentCvRow = snapshot.cv;
  const currentToken = cvWriteToken(currentCvRow?.data_json, currentCvRow?.write_revision);
  if (input.expectedCvToken && input.expectedCvToken !== currentToken) {
    throw new ResumeDraftServiceError("conflict", "正式简历在审批期间已发生变化，请重新核对后再保存。");
  }

  const baseData = buildNextCvData(currentCvRow?.data_json, snapshot.reservedVersionIds, sectionsMap, label);
  await repositories.cv.upsertIfCurrent(principal.userId, baseData.cvData, {
    activeVersion: input.expectedActiveVersion || "",
    baseHash: input.expectedBaseHash || "",
    writeToken: input.expectedCvToken || currentToken,
  });

  await repositories.resumeDrafts.updateStatusByArtifact(artifactId, "applied", principal.userId);

  const readBackCv = await repositories.cv.get(principal.userId);
  const verified = verifyFormalCvMatchesSections(readBackCv?.data_json, sectionsMap, baseData.versionId);
  if (!verified) {
    throw new ResumeDraftServiceError("verification_failed", "正式简历写入后读回校验失败。");
  }

  return {
    artifactId,
    versionId: verified.versionId,
    label: verified.label || label,
    contentHash,
    sections: verified.sections,
    readBackVerified: true,
  };
}

export async function reconcileResumeDraftCommitForUser(
  principal: ExecutionPrincipal,
  artifactId: string,
): Promise<ResumeDraftCommitReconciliation> {
  const repositories = getDataRepositories();
  const normalizedId = stringValue(artifactId);
  if (!normalizedId) {
    return { state: "not_executed", summary: "缺少草稿 artifactId，未执行写入" };
  }
  const draftRows = await repositories.resumeDrafts.listByArtifact(normalizedId, principal.userId);
  if (draftRows.length === 0) {
    return { state: "not_executed", summary: `基础简历草稿 ${normalizedId} 不存在` };
  }
  if (draftRows.every((row) => row.status === "draft")) {
    return { state: "not_executed", summary: `基础简历草稿 ${normalizedId} 仍为未提交草稿状态` };
  }
  if (!draftRows.every((row) => row.status === "applied")) {
    return { state: "unknown", summary: `基础简历草稿 ${normalizedId} 状态不一致，需人工核对` };
  }
  const sectionsMap = extractSectionsFromDrafts(draftRows);
  const cvRow = await repositories.cv.get(principal.userId);
  const verified = verifyFormalCvMatchesSections(cvRow?.data_json, sectionsMap);
  if (!verified) {
    return { state: "unknown", summary: `基础简历草稿 ${normalizedId} 已标记应用，但正式简历读回不一致` };
  }
  return {
    state: "verified",
    summary: `基础简历草稿 ${normalizedId} 已正式保存为版本 ${verified.versionId} 且读回一致`,
    data: {
      artifactId: normalizedId,
      versionId: verified.versionId,
      label: verified.label,
      contentHash: computeSectionsContentHash(sectionsMap),
      sections: verified.sections,
      readBackVerified: true,
    },
  };
}

function buildNextCvData(
  currentDataJson: string | undefined,
  reservedVersionIds: string[],
  sectionsMap: Map<ResumeSectionId, string>,
  label: string,
): { cvData: CVData; versionId: string } {
  const sections: CVSection[] = RESUME_SECTION_ORDER.map((id) => ({
    id,
    title: SECTION_TITLES[id],
    content: sectionsMap.get(id) || "",
  }));

  const parsed = parseCvObject(currentDataJson);
  const existingVersions = parseObject(parsed.versions) as CVData["versions"];
  const hasFormalContent = Object.values(existingVersions).some((version) =>
    Array.isArray(version?.sections) && version.sections.some((section) => stringValue(section?.content).length > 0),
  );

  if (!hasFormalContent && Object.keys(existingVersions).length === 0 && !reservedVersionIds.includes("v1")) {
    const cvData = createDefaultCVData();
    cvData.activeVersion = "v1";
    cvData.versions.v1 = {
      id: "v1",
      label,
      createdAt: new Date().toISOString(),
      sections,
      source: "manual",
    };
    return { cvData, versionId: "v1" };
  }

  const allIds = [...Object.keys(existingVersions), ...reservedVersionIds]
    .filter((key) => /^v\d+$/.test(key))
    .map((key) => Number(key.slice(1)))
    .filter((n) => Number.isFinite(n));
  const versionId = `v${(allIds.length > 0 ? Math.max(...allIds) : 0) + 1}`;
  const cvData: CVData = {
    activeVersion: versionId,
    versions: {
      ...existingVersions,
      [versionId]: {
        id: versionId,
        label,
        createdAt: new Date().toISOString(),
        sections,
        source: "manual",
      },
    },
  };
  return { cvData, versionId };
}

function verifyFormalCvMatchesSections(
  dataJson: string | undefined,
  expected: Map<ResumeSectionId, string>,
  expectedVersionId?: string,
): { versionId: string; label: string; sections: CVSection[] } | null {
  const parsed = parseCvObject(dataJson);
  const versionId = expectedVersionId || stringValue(parsed.activeVersion);
  if (!versionId) return null;
  const versions = parseObject(parsed.versions);
  const version = parseObject(versions[versionId]);
  const sections = Array.isArray(version.sections) ? version.sections as CVSection[] : [];
  if (sections.length === 0) return null;
  for (const [sectionId, content] of expected.entries()) {
    const actual = sections.find((item) => item.id === sectionId)?.content || "";
    if (actual.trim() !== content.trim()) return null;
  }
  return {
    versionId,
    label: stringValue(version.label),
    sections,
  };
}

function buildCreatedResult(
  artifactId: string,
  title: string,
  baseArtifactId: string | undefined,
  rows: ResumeDraftRecord[],
  previousBySection: Map<ResumeSectionId, string>,
): CreatedResumeDraftResult {
  const drafts = draftRowsToEntries(rows);
  const diffs: ResumeDraftSectionDiff[] = baseArtifactId
    ? drafts
        .filter((entry) => (previousBySection.get(entry.sectionId) || "") !== entry.content)
        .map((entry) => ({
          sectionId: entry.sectionId,
          title: entry.title,
          previousContent: previousBySection.get(entry.sectionId) || "",
          nextContent: entry.content,
        }))
    : [];
  const contentHash = computeSectionsContentHash(new Map(drafts.map((item) => [item.sectionId, item.content])));
  return {
    artifactId,
    title,
    baseArtifactId,
    contentHash,
    drafts,
    diffs,
    readBackVerified: true,
  };
}

function draftRowsToEntries(rows: ResumeDraftRecord[]): ResumeDraftSectionEntry[] {
  const bySection = new Map<ResumeSectionId, ResumeDraftSectionEntry>();
  for (const row of rows) {
    const contentObj = parseObject(row.content_json);
    const sectionId = stringValue(contentObj.sectionId) as ResumeSectionId;
    const content = stringValue(contentObj.content);
    if (!RESUME_SECTION_ORDER.includes(sectionId) || !content) continue;
    bySection.set(sectionId, {
      id: row.id,
      sectionId,
      title: stringValue(contentObj.label) || row.title || SECTION_TITLES[sectionId],
      content,
      contentHash: stableResumeHash(content),
    });
  }
  return RESUME_SECTION_ORDER.flatMap((sectionId) => {
    const entry = bySection.get(sectionId);
    return entry ? [entry] : [];
  });
}

function extractSectionsFromDrafts(rows: ResumeDraftRecord[]): Map<ResumeSectionId, string> {
  const map = new Map<ResumeSectionId, string>();
  for (const entry of draftRowsToEntries(rows)) {
    map.set(entry.sectionId, entry.content);
  }
  return map;
}

function normalizeSectionMap(sections: Partial<Record<ResumeSectionId, string>> | undefined): Map<ResumeSectionId, string> {
  const map = new Map<ResumeSectionId, string>();
  if (!sections || typeof sections !== "object") return map;
  for (const sectionId of RESUME_SECTION_ORDER) {
    if (sectionId in sections) {
      map.set(sectionId, stringValue(sections[sectionId]));
    }
  }
  return map;
}

function computeSectionsContentHash(sections: Map<ResumeSectionId, string>): string {
  const canonical = RESUME_SECTION_ORDER.map((id) => ({
    id,
    content: sections.get(id) || "",
  }));
  return stableContentHash(canonical);
}

function draftReadBackMatches(expected: ResumeDraftRecord[], actual: ResumeDraftRecord[]): boolean {
  if (expected.length !== actual.length) return false;
  const byId = new Map(actual.map((item) => [item.id, item]));
  return expected.every((draft) => {
    const found = byId.get(draft.id);
    if (!found) return false;
    const expectedContent = stringValue(parseObject(draft.content_json).content);
    const actualContent = stringValue(parseObject(found.content_json).content);
    const actualHash = stringValue(parseObject(found.integrity_json).contentHash);
    return actualContent === expectedContent && actualHash === stableResumeHash(expectedContent);
  });
}

function deterministicId(prefix: string, userId: string, requestKey?: string): string {
  return requestKey
    ? `${prefix}_${createHash("sha256").update(`${userId}:${requestKey}`).digest("hex").slice(0, 24)}`
    : `${prefix}_${randomUUID()}`;
}

function parseCvObject(value: unknown): Record<string, unknown> {
  return parseObject(value);
}

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
