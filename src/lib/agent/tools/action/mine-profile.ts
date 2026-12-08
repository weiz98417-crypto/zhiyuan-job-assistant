/**
 * mine_profile 旧名薄适配（4.3）：保留给既有提示词、历史 Run 与外部调用。
 * 新代码请使用 guide_profile（只问）与 save_profile（写+读回）。
 */
import type { ToolDefinition } from "../types";
import { ALL_PROFILE_SOP_ACTIONS, executeProfileSop, formatProfileSopResult, profileGuideOutcome } from "./profile-sop";

export const mineProfile: ToolDefinition = {
  name: "mine_profile",
  outcome: profileGuideOutcome,
  description: "兼容旧名：引导（start/answer/stage_prompt/reset）等同 guide_profile，complete 等同 save_profile。新代码请使用拆分后的工具。",
  parameters: {
    action: { type: "string", required: true, description: "操作: start/answer/stage_prompt/reset（引导）或 complete（保存并读回）" },
    answer: { type: "string", required: false, description: "action=answer 时必须为当前用户的完整原文，不得改写或补造" },
  },
  category: "action",
  handler: (params, context) => executeProfileSop(params, context, ALL_PROFILE_SOP_ACTIONS),
  formatResult: formatProfileSopResult,
};
