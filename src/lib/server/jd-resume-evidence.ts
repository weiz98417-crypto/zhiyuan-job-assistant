import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import { stableContentHash } from "@/lib/agent/verified-action";

export interface JDResumeEvidence {
  text: string;
  versionId: string;
  contentHash: string;
}

export async function loadJDResumeEvidence(principal: ExecutionPrincipal, requestedVersion?: string): Promise<JDResumeEvidence> {
  const resume = await getAgentReadService().getCurrentResume(principal);
  const versionId = requestedVersion?.trim() || String(resume.activeVersion || "");
  const versions = resume.versions && typeof resume.versions === "object" ? resume.versions as Record<string, unknown> : {};
  const version = Object.hasOwn(versions, versionId) ? versions[versionId] : undefined;
  if (!version || typeof version !== "object") {
    if (requestedVersion) throw new Error("指定简历版本不存在、已归档或不属于当前账号，请重新选择。 ");
    return { text: "", versionId: "", contentHash: "" };
  }
  const sections = (version as { sections?: unknown }).sections;
  if (!Array.isArray(sections)) throw new Error("指定简历版本缺少可读取的段落，请复核。 ");
  const text = sections.flatMap((section) => {
    if (!section || typeof section !== "object" || typeof section.content !== "string" || !section.content.trim()) return [];
    return [`【${String(section.title || section.id || "段落")}】\n${section.content.trim()}`];
  }).join("\n\n");
  return { text, versionId, contentHash: stableContentHash(sections) };
}
