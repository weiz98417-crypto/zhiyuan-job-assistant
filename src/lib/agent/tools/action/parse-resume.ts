import type { ToolDefinition } from "@/lib/agent/tools/types";
import { parseResumeTextInChunks, ResumeImportInputError } from "@/lib/server/resume-import-service";

export const parseResume: ToolDefinition = {
  name: "parse_resume",
  description: "仅将用户提供的简历文本解析为结构化栏位，不保存参考、不写入或激活正式CV。第三方材料保留原主体。",
  category: "action",
  parameters: { text: { type: "string", required: true, description: "用户当前提供的完整简历文本" } },
  async handler(params, context) {
    const text = String(params.text || "").trim();
    if (!text || text.length > 200_000) {
      return { success: false, data: null, error: "请提供20万字符以内的非空简历文本", errorCategory: "need_user_input", recoverable: false };
    }
    try {
      const { sections } = await parseResumeTextInChunks(text, context?.signal);
      return { success: true, data: { sections, persisted: false }, uiPayload: { type: "resume_parse", sections, persisted: false },
        llmSummary: "简历已解析，仅返回当前材料的结构化内容，未保存或激活任何简历。", errorCategory: "ok" };
    } catch (error) {
      const needsInput = error instanceof ResumeImportInputError;
      return { success: false, data: null, error: error instanceof Error ? error.message : "简历解析失败",
        errorCategory: needsInput ? "need_user_input" : "transient", recoverable: !needsInput };
    }
  },
  formatResult(result) {
    return result.success ? JSON.stringify(result.data) : result.error || "简历解析失败";
  },
};
