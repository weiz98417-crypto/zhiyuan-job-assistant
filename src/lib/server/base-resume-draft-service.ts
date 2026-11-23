import { createHash } from "crypto";
import { getDataRepositories } from "@/lib/data-repositories";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";
import { stableResumeHash, type ResumeDraftRecord } from "@/lib/resume/document";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";

export class BaseResumeDraftInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseResumeDraftInputError";
  }
}

interface ApprovedFields {
  education?: string[];
  work?: string[];
  projects?: string[];
  skills?: string[];
  directions?: { main?: string; alternatives?: string[] };
  conditions?: Record<string, string | undefined>;
}

export interface BaseResumeDraftSection {
  sectionId: "summary" | "experience" | "projects" | "education" | "skills";
  label: string;
  content: string;
}

export interface BaseResumeDraftResult {
  artifactId: string;
  baseVersion: string;
  baseHash: string;
  draftIds: string[];
  drafts: Array<{ id: string; sectionId: string; label: string; content: string }>;
  readBackVerified: true;
}

const SECTION_LABELS: Record<BaseResumeDraftSection["sectionId"], string> = {
  summary: "个人概述", experience: "工作经历", projects: "项目经验", education: "教育背景", skills: "技能",
};

function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24)}`;
}

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = value && typeof value === "object" ? value : (() => {
    try { return JSON.parse(String(value || "{}")); } catch { return {}; }
  })();
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function extractContact(messages: Array<{ role: string; content: string }>): {
  name?: string; phone?: string; email?: string; city?: string;
} {
  const text = messages.filter((message) => message.role === "user").map((message) => message.content).join("\n");
  const name = text.match(/我叫\s*([\u4e00-\u9fa5]{2,4})/)?.[1];
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  const phone = text.match(/(?:1[3-9]\d{9}|0{6,})/)?.[0];
  const city = text.match(/现居(?:城市)?[：:\s]*([\u4e00-\u9fa5]{2,8})/)?.[1];
  return { name, phone, email, city };
}

export function buildBaseResumeSections(input: {
  fields: ApprovedFields;
  contact: { name?: string; phone?: string; email?: string; city?: string };
}): BaseResumeDraftSection[] {
  const { fields, contact } = input;
  const sections: BaseResumeDraftSection[] = [];
  const conditions = Object.values(fields.conditions || {}).filter((value): value is string => Boolean(value));
  const summaryLines = [
    contact.name ? `姓名：${contact.name}` : "",
    [contact.phone ? `手机：${contact.phone}` : "", contact.email ? `邮箱：${contact.email}` : ""].filter(Boolean).join("　"),
    contact.city ? `现居：${contact.city}` : "",
    fields.directions?.main ? `求职方向：${fields.directions.main}` : "求职方向：待确认",
    conditions.length ? `求职条件：${conditions.join("；")}` : "",
  ].filter(Boolean);
  sections.push({ sectionId: "summary", label: SECTION_LABELS.summary, content: summaryLines.join("\n") });

  const education = strings(fields.education);
  if (education.length) sections.push({ sectionId: "education", label: SECTION_LABELS.education, content: education.map((item) => `- ${item}`).join("\n") });
  const work = strings(fields.work);
  if (work.length) sections.push({ sectionId: "experience", label: SECTION_LABELS.experience, content: work.map((item) => `- ${item}`).join("\n") });
  const projects = strings(fields.projects);
  if (projects.length) sections.push({ sectionId: "projects", label: SECTION_LABELS.projects, content: projects.map((item) => `- ${item}`).join("\n") });
  const skills = strings(fields.skills);
  if (skills.length) sections.push({ sectionId: "skills", label: SECTION_LABELS.skills, content: skills.map((item) => `- ${item}`).join("\n") });
  return sections;
}

export async function createBaseResumeDraftForAgent(
  principal: ExecutionPrincipal,
  input: { conversationId: number | null; requestKey: string; signal?: AbortSignal },
): Promise<BaseResumeDraftResult> {
  const repositories = getDataRepositories();
  const profile = await repositories.profiles.get(principal.userId);
  const goals = parseObject(profile?.goals_json);
  const fields = parseObject(goals.approvedProfileFields) as ApprovedFields;
  const hasFields = strings(fields.education).length || strings(fields.work).length || strings(fields.projects).length || strings(fields.skills).length;
  if (!hasFields) throw new BaseResumeDraftInputError("请先完成画像字段确认（教育/工作/项目/技能）后再生成基础简历草稿");
  const conversation = input.conversationId
    ? await loadExecutionConversation(principal, input.conversationId).catch(() => [])
    : [];
  const contact = extractContact(conversation);
  const sections = buildBaseResumeSections({ fields, contact });
  if (!sections.length) throw new BaseResumeDraftInputError("已批准画像字段为空，无法生成基础简历草稿");

  const artifactId = stableId("draft_artifact_base_cv", principal.userId, input.requestKey);
  const existing = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  if (existing.length) return resultFromDrafts(existing, artifactId);

  const baseVersion = "base-v1";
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
    patches_json: "[]",
    content_json: JSON.stringify({ sectionId: section.sectionId, label: section.label, content: section.content, source: "approved_profile_fields" }),
    integrity_json: JSON.stringify({ checks: [{ code: "base_draft_from_approved_fields", passed: true }] }),
  }));
  await repositories.resumeDrafts.createArtifact(drafts, principal.userId);
  const readBack = await repositories.resumeDrafts.listByArtifact(artifactId, principal.userId);
  const byId = new Map(readBack.map((draft) => [draft.id, draft]));
  const readBackOk = drafts.every((draft) => {
    const stored = byId.get(draft.id);
    if (!stored) return false;
    const expected = parseObject(draft.content_json);
    const actual = parseObject(stored.content_json);
    return stored.artifact_id === artifactId && String(expected.content) === String(actual.content);
  });
  if (!readBackOk) throw new Error("基础简历草稿持久化后读回校验失败");
  return resultFromDrafts(readBack, artifactId);
}

function resultFromDrafts(rows: ResumeDraftRecord[], artifactId: string): BaseResumeDraftResult {
  return {
    artifactId,
    baseVersion: rows[0]?.base_version || "base-v1",
    baseHash: rows[0]?.base_hash || "",
    draftIds: rows.map((row) => row.id),
    drafts: rows.map((row) => {
      const content = parseObject(row.content_json);
      return { id: row.id, sectionId: String(content.sectionId || row.title), label: String(content.label || row.title), content: String(content.content || "") };
    }),
    readBackVerified: true,
  };
}
