import type { ToolDefinition, ToolExecutionContext } from "@/lib/agent/tools/types";
import {
  importResumeTextForAgent,
  reconcileResumeTextImportForAgent,
  ResumeImportInputError,
  type ResumeImportResult,
} from "@/lib/server/resume-import-service";
import { ResumeMaterialAuthorizationError } from "@/lib/server/resume-material-authorization";

export const importResume: ToolDefinition = {
  name: "import_resume",
  description: "将用户本人的完整简历写入正式CV并可能激活新版本，必须先取得精确材料审批。第三方参考只能使用save_reference_resume。只解析不得调用此工具。",
  category: "action",
  parameters: {
    text: {
      type: "string",
      required: true,
      description: "简历的完整文本内容",
    },
    source: {
      type: "string",
      required: false,
      description: "来源: paste/upload/email，默认 paste",
    },
    language: {
      type: "string",
      required: false,
      description: "语言: zh/en，默认 zh",
    },
    originalImages: {
      type: "array",
      required: false,
      description: "Agent Chat 图片简历确认链携带的原始 data URI；普通调用不要填写",
    },
    source_artifact_id: { type: "string", required: false, description: "当前用户原始消息或附件材料ID，不能使用本人旧CV代替参考来源" },
  },
  async handler(params: Record<string, unknown>, context?: ToolExecutionContext) {
    const text = String(params.text || "");
    const source = String(params.source || "paste");
    const originalImages = Array.isArray(params.originalImages)
      ? params.originalImages.filter((image): image is string => typeof image === "string" && image.startsWith("data:image/"))
      : [];
    if (!text.trim()) {
      return { success: false, data: null, error: "请提供简历文本内容" };
    }
    if (context) {
      try {
        const data = await importResumeTextForAgent(context.principal, {
          text,
          source,
          originalImages,
        }, { signal: context.signal, authorization: { entryPoint: "agent_run", context, args: params } });
        return importResult(data);
      } catch (error) {
        const needsInput = error instanceof ResumeImportInputError;
        const denied = error instanceof ResumeMaterialAuthorizationError;
        return {
          success: false,
          data: null,
          error: error instanceof Error ? error.message : "导入请求失败",
          errorCategory: denied ? "policy_denied" : needsInput ? "need_user_input" : "transient",
          recoverable: !denied && !needsInput,
        };
      }
    }
    return { success: false, data: null, error: "正式简历导入需要服务端任务审批，请通过简历页面导入或重新发起本人简历导入任务。",
      errorCategory: "policy_denied", recoverable: false };
  },
  async reconcile(params, context) {
    try {
      const data = await reconcileResumeTextImportForAgent(context.principal, {
        text: String(params.text || ""), source: String(params.source || "paste"),
        originalImages: Array.isArray(params.originalImages) ? params.originalImages as string[] : [],
      }, { signal: context.signal, authorization: { entryPoint: "agent_run", context, args: params } });
      return data ? { state: "verified", summary: "已独立读回原导入产物，没有重复写入", result: importResult(data) }
        : { state: "unknown", summary: "尚未找到可证明此次导入的完整产物，保持待对账" };
    } catch (error) {
      return { state: "unknown", summary: error instanceof Error ? error.message : "导入对账失败" };
    }
  },
  formatResult(result) {
    if (!result.success) return result.error || "导入失败";
    const data = result.data as { sections: Record<string, string> };
    if (!data?.sections) return "解析完成，但未提取到内容";
    const entries = Object.entries(data.sections).filter(([, v]) => v);
    if (entries.length === 0) return "解析完成，但各栏位均为空";
    return (
      "简历解析完成，已提取以下栏位：\n" +
      entries
        .map(([k, v]) => {
          const label =
            k === "summary"
              ? "个人概述"
              : k === "experience"
                ? "工作经历"
                : k === "projects"
                  ? "项目经验"
                  : k === "education"
                    ? "教育背景"
                    : k === "skills"
                      ? "技能"
                      : k;
          return `【${label}】\n${v}`;
        })
        .join("\n\n")
    );
  },
};

function importResult(data: ResumeImportResult) {
  const persisted = data.persisted;
  return { success: true, data, rawData: data, errorCategory: "ok" as const,
    llmSummary: persisted.status === "pending"
      ? `简历已完整保存为待确认导入版本 ${persisted.versionId}，没有覆盖当前版本。请到简历页确认。`
      : `简历版本 ${persisted.versionId} 已保存并读回验证，状态为 ${persisted.status}。`,
    uiPayload: { type: "resume_document", versionId: persisted.versionId, status: persisted.status, integrity: data.integrity,
      readBackVerified: persisted.readBackVerified } };
}
