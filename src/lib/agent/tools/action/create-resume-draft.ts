import type { ToolDefinition, ToolExecutionContext, ToolReconciliationOutcome, ToolResult } from "../types";
import {
  createResumeDraftForUser,
  reconcileResumeDraftCreationForUser,
  ResumeDraftServiceError,
} from "@/lib/server/resume-draft-service";
import { findUnsupportedLocationClaim, type ResumeSectionId } from "@/lib/agent/resume-save-guard";
import { getDataRepositories } from "@/lib/data-repositories";
import { RESUME_SECTION_ORDER } from "@/lib/resume/document";

function extractSections(params: Record<string, unknown>): Partial<Record<ResumeSectionId, string>> {
  const result: Partial<Record<ResumeSectionId, string>> = {};
  const raw = params.sections && typeof params.sections === "object" && !Array.isArray(params.sections)
    ? params.sections as Record<string, unknown>
    : null;
  for (const id of RESUME_SECTION_ORDER) {
    const candidate = raw && id in raw ? raw[id] : params[id];
    if (typeof candidate === "string") {
      result[id] = candidate;
    }
  }
  return result;
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (!context) {
    return {
      success: false,
      data: null,
      error: "创建基础简历草稿需要在服务端执行上下文中运行。",
      errorCategory: "policy_denied",
      recoverable: false,
    };
  }

  const sections = extractSections(params);
  const title = typeof params.title === "string" ? params.title.trim() : undefined;
  const baseArtifactId = typeof params.baseArtifactId === "string" ? params.baseArtifactId.trim() : undefined;

  // F-15：简历不能替用户确认异地接受度。没有本轮显式确认时，拒绝写入
  // “本人确认可接受<异地>办公”，让模型改成“待本人确认”或先问用户。
  try {
    const profile = await getDataRepositories().profiles.get(context.principal.userId);
    const rawGoals = profile?.goals_json;
    const goals = typeof rawGoals === "string" ? JSON.parse(rawGoals) as Record<string, unknown> : (rawGoals || {}) as Record<string, unknown>;
    const city = String(goals.city || "").trim();
    if (city) {
      const combined = Object.values(sections).filter((value): value is string => typeof value === "string").join("\n");
      const claim = findUnsupportedLocationClaim(combined, { city, latestUserInput: context.latestUserInput });
      if (claim) {
        return {
          success: false,
          data: null,
          error: `简历草稿写了「${claim}」，但用户本轮没有明确确认异地。请改成“异地可行性待本人确认”，或先问用户是否接受。`,
          errorCategory: "need_user_input",
          llmSummary: `草稿包含未经用户确认的异地接受声明「${claim}」。不得替用户确认；请改写为“异地可行性待本人确认”后重新调用 create_resume_draft。`,
        };
      }
    }
  } catch { /* 画像读取失败不阻断草稿生成 */ }

  try {
    const data = await createResumeDraftForUser(context.principal, {
      sections,
      title,
      baseArtifactId,
      requestKey: context.requestId || `${context.runId}:create_resume_draft`,
    });

    const sectionList = data.drafts.map((item) => item.title).join("、");
    const diffHint = data.diffs.length > 0
      ? `（本次仅修订：${data.diffs.map((item) => item.title).join("、")}，其余板块原样保留）`
      : "";

    return {
      success: true,
      data,
      errorCategory: "ok",
      llmSummary: `已持久化基础简历草稿（artifactId=${data.artifactId}，包含：${sectionList}，readBackVerified=true）${diffHint}。尚未写入正式简历，请向用户完整展示草稿正文，待用户审阅确认后再调用 commit_resume_draft 触发审批保存。`,
      uiPayload: {
        type: "resume_draft",
        artifactId: data.artifactId,
        title: data.title,
        sectionId: sectionList,
        status: "draft",
        hash: data.contentHash,
        readBackVerified: true,
        drafts: data.drafts,
        diffs: data.diffs,
      },
      rawData: data,
    };
  } catch (error) {
    const isInput = error instanceof ResumeDraftServiceError
      && (error.code === "invalid_input" || error.code === "not_found" || error.code === "conflict");
    return {
      success: false,
      data: null,
      error: error instanceof Error ? error.message : "创建基础简历草稿失败",
      errorCategory: isInput ? "need_user_input" : "transient",
      recoverable: !isInput,
    };
  }
}

async function reconcile(
  params: Record<string, unknown>,
  context: ToolExecutionContext,
  previousResult: ToolResult | null,
): Promise<ToolReconciliationOutcome> {
  const baseArtifactId = typeof params.baseArtifactId === "string" ? params.baseArtifactId.trim() : undefined;
  const previousData = previousResult?.data && typeof previousResult.data === "object"
    ? previousResult.data as Record<string, unknown> : {};
  const artifactId = typeof previousData.artifactId === "string" ? previousData.artifactId : undefined;
  try {
    const outcome = await reconcileResumeDraftCreationForUser(context.principal, {
      sections: extractSections(params),
      title: typeof params.title === "string" ? params.title.trim() : undefined,
      baseArtifactId,
      artifactId,
    });
    if (outcome.state !== "verified" || !outcome.data) return { state: outcome.state, summary: outcome.summary };
    return {
      state: "verified",
      summary: outcome.summary,
      result: {
        success: true,
        data: outcome.data,
        errorCategory: "ok",
        llmSummary: outcome.summary,
        rawData: outcome.data,
      },
    };
  } catch {
    return { state: "unknown", summary: "基础简历草稿的创建状态暂时无法确认" };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `基础简历草稿生成失败: ${result.error}`;
  const data = result.data as { artifactId?: string; drafts?: Array<{ title: string }> } | null;
  const count = data?.drafts?.length ?? 0;
  return `已保存基础简历草稿（${count} 个板块，artifactId=${data?.artifactId || ""}），尚未写入正式简历。`;
}

export const createResumeDraft: ToolDefinition = {
  name: "create_resume_draft",
  description: "在没有旧简历（零起点）或修订基础简历草稿时，基于已确认事实持久化一份完整可恢复的通用基础简历草稿（不会写入正式 CV）。仅使用已确认事实，缺少数字的成果用定性表达并标注待补。",
  category: "action",
  parameters: {
    title: { type: "string", required: false, description: "草稿标题，如“通用基础简历草稿”" },
    baseArtifactId: { type: "string", required: false, description: "修订已有草稿时传入上一版 artifactId，仅更新传入板块、其余板块原样保留" },
    sections: {
      type: "object",
      required: false,
      description: "各板块正文对象：{ summary, experience, projects, education, skills }。基本信息放在 summary 头部。",
    },
    summary: { type: "string", required: false, description: "个人概述（含姓名、电话、邮箱、城市等基本信息）" },
    experience: { type: "string", required: false, description: "工作/实习经历正文" },
    projects: { type: "string", required: false, description: "项目经验正文（可选）" },
    education: { type: "string", required: false, description: "教育背景正文" },
    skills: { type: "string", required: false, description: "技能与熟练度正文" },
  },
  handler,
  reconcile,
  formatResult,
};
