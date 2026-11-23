import { assembleAgentMemoryContext } from "@/lib/agent/memory-context";
import { getAgentReadService } from "@/lib/agent/runtime/agent-read-service";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { fetchAgentMemoryContext } from "../memory-helpers";
import { contextSourceAllowed } from "@/lib/agent/context-read-scope";

async function handler(
  params: Record<string, unknown> = {},
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  const sectionFilter = typeof params.section === "string" ? params.section.trim() : "";
  try {
    let dnaSummary = "";
    let profileData: Record<string, unknown> | null = null;
    let cvData: Record<string, unknown> | null = null;
    const cvSections: Record<string, string> = {};
    let refResumes: Array<{ id: number; name: string; tags: string[] }> = [];
    if (context) {
      const service = getAgentReadService();
      const [dna, profile, cv, references] = await Promise.all([
        contextSourceAllowed(context.contextReadScope, "profile") ? service.getProfileDnaSummary(context.principal) : "",
        contextSourceAllowed(context.contextReadScope, "profile") ? service.getProfile(context.principal) : null,
        contextSourceAllowed(context.contextReadScope, "cv") ? service.getCurrentResume(context.principal) : null,
        contextSourceAllowed(context.contextReadScope, "reference_resume") ? service.listReferenceResumes(context.principal) : [],
      ]);
      dnaSummary = dna;
      profileData = profile as Record<string, unknown> | null;
      cvData = cv;
      refResumes = references.map((reference) => ({
        id: reference.id,
        name: reference.name,
        tags: reference.tags.map(String),
      }));
    } else {
      const [dnaRes, profileRes, cvRes, refsRes] = await Promise.all([
        fetch("/api/profile/dna").catch(() => null),
        fetch("/api/data/profile").catch(() => null),
        fetch("/api/cv/data").catch(() => null),
        fetch("/api/cv/references").catch(() => null),
      ]);
      if (dnaRes?.ok) {
        const json = await dnaRes.json();
        dnaSummary = json?.data?.summary || "";
      }
      if (profileRes?.ok) {
        const json = await profileRes.json();
        profileData = (json?.data || null) as Record<string, unknown> | null;
      }
      if (cvRes?.ok) {
        const json = await cvRes.json();
        cvData = (json?.data || null) as Record<string, unknown> | null;
      }
      if (refsRes?.ok) {
        const json = await refsRes.json();
        refResumes = (json?.data || []) as Array<{ id: number; name: string; tags: string[] }>;
      }
    }

    if (cvData?.versions) {
      const versions = cvData.versions as Record<string, { sections?: Array<{ id: string; title: string; content: string }> }>;
      const activeVer = (cvData.activeVersion as string) || Object.keys(versions)[0];
      const sections = versions[activeVer]?.sections || [];
      for (const section of sections) cvSections[section.id] = (section.content || "").trim();
    }

    // Build llmSummary — concise decision text for LLM
    const summaryParts: string[] = [];

    // If section is specified, return full text of that section
    if (sectionFilter) {
      const sectionContent = cvSections[sectionFilter];
      if (sectionContent) {
        summaryParts.push(`简历板块 ${sectionFilter}: ${sectionContent}`);
      } else {
        summaryParts.push(`简历板块 ${sectionFilter}: 无内容`);
      }
    } else {
      const name = cvSections.summary?.split("\n")[0]?.trim() || "（未填）";
      summaryParts.push(`用户: ${name}`);
      const sectionStatus: string[] = [];
      for (const id of ["summary", "experience", "projects", "education", "skills"]) {
        if (cvSections[id]) sectionStatus.push(`${id}(${cvSections[id].length}字)`);
      }
      if (sectionStatus.length > 0) summaryParts.push(`简历板块: ${sectionStatus.join(", ")}`);
      else summaryParts.push("简历板块: 无（简历尚未填写）");
    }

    if (refResumes.length > 0) {
      const refList = refResumes.map(r => `#${r.id} ${r.name}`).join(", ");
      summaryParts.push(`参考简历: ${refList}`);
    }

    const goals = profileData?.goals as Record<string, unknown> | undefined;
    if (goals) {
      const roles = (goals.targetRoles as Array<{ role: string; level: string }>) || [];
      if (roles.length) summaryParts.push(`目标: ${roles.map(r => r.level ? `${r.role}(${r.level})` : r.role).join(", ")}`);
      const dealBreakers = goals.dealBreakers as string[] | undefined;
      if (dealBreakers?.length) summaryParts.push(`底线: ${dealBreakers.join(", ")}`);
      // LF-14: read-back of the approved field matrix must come from stored profile data.
      const approved = goals.approvedProfileFields as {
        education?: string[]; work?: string[]; projects?: string[]; skills?: string[];
        directions?: { main?: string; alternatives?: string[] };
        conditions?: Record<string, string | undefined>;
      } | undefined;
      if (approved) {
        const fields: string[] = [];
        if (approved.education?.length) fields.push(`教育: ${approved.education.join("；")}`);
        if (approved.work?.length) fields.push(`工作: ${approved.work.join("；")}`);
        if (approved.projects?.length) fields.push(`项目: ${approved.projects.join("；")}`);
        if (approved.skills?.length) fields.push(`技能: ${approved.skills.join("；")}`);
        if (approved.directions?.main) fields.push(`主方向: ${approved.directions.main}`);
        if (approved.directions?.alternatives?.length) fields.push(`备选: ${approved.directions.alternatives.join("；")}`);
        const conditions = Object.values(approved.conditions || {}).filter((value): value is string => Boolean(value));
        if (conditions.length) fields.push(`求职条件: ${conditions.join("；")}`);
        if (fields.length) summaryParts.push(`已保存画像字段: ${fields.join(" | ")}`);
      }
    }

    const memoryInput = {
      task: "profile_growth",
      agentId: "profile",
      query: sectionFilter ? `profile ${sectionFilter}` : "profile resume goals preferences interview observations",
      budgetChars: 700,
      semanticTopK: 4,
    };
    const memoryContext = context
      ? await assembleAgentMemoryContext({ ...memoryInput, userId: context.principal.userId, contextReadScope: context.contextReadScope })
      : await fetchAgentMemoryContext(memoryInput);
    if (memoryContext?.llmSummary) summaryParts.push(`Long-term memory: ${memoryContext.llmSummary}`);

    return {
      success: true,
      errorCategory: "ok",
      llmSummary: summaryParts.join(" | ") || "画像数据暂不可用",
      uiPayload: {
        type: "profile_view_card",
        cvSections,
        goals: goals || null,
        refResumes: refResumes.map(r => ({ id: r.id, name: r.name, tags: r.tags })),
        dnaSummary,
        memoryContext: memoryContext ? {
          task: memoryContext.task,
          structuredCount: memoryContext.structuredFacts.length,
          semanticCount: memoryContext.semanticSnippets.length,
          warnings: memoryContext.warnings,
        } : null,
      },
      rawData: { dnaSummary, profileData, cvData, refResumes, memoryContext },
      data: { dnaSummary, profileData, cvData, refResumes, memoryContext }, // backward compat
    };
  } catch (err) {
    return {
      success: false,
      data: null,
      error: `${err instanceof Error ? err.message : "unknown"}`,
      errorCategory: "transient",
    };
  }
}

/** @deprecated Use llmSummary field in ToolResult instead */
function formatResult(result: ToolResult): string {
  if (!result.success) return `获取失败: ${result.error}`;
  return result.llmSummary || "画像数据暂不可用";
}

export const getProfile: ToolDefinition = {
  toolCtxCap: 800,
  name: "get_profile",
  outcome: {
    followup: "【不要说明读取过程，直接继续完成用户原任务。不要说“已读取/我先读取/加载完毕/让我再读”。不要把简历全文粘贴到聊天框。】",
  },
  description: "获取用户完整求职画像和简历全文。支持 section 参数按需只获取特定板块（summary/experience/projects/education/skills）。",
  parameters: {
    section: { type: "string", required: false, description: "只获取指定板块: summary/experience/projects/education/skills。不传则获取全部摘要" },
  }, category: "query", handler, formatResult,
};
