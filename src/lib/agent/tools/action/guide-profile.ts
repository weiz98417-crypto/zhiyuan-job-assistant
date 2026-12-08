/**
 * guide_profile：只用于“重新开始定位”的场次重置，不写画像。
 * 事实记录用 save_profile_facts；定位提交用 preview_positioning + save_profile。
 */
import type { ToolDefinition } from "../types";
import { executeProfileSop, formatProfileSopResult, GUIDE_ACTIONS, profileGuideOutcome } from "./profile-sop";

export const guideProfile: ToolDefinition = {
  name: "guide_profile",
  outcome: profileGuideOutcome,
  description: "仅在用户明确说“重新开始定位/重置定位”时调用，用于清空定位场次边界。记录事实请用 save_profile_facts。",
  parameters: {
    action: { type: "string", required: true, description: "固定为 reset（重新开始定位）" },
  },
  category: "action",
  handler: (params, context) => executeProfileSop(params, context, new Set(["reset"])),
  formatResult: formatProfileSopResult,
};
