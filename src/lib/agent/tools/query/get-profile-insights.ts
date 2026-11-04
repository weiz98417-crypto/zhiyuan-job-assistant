import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";
import { loadSemanticContext } from "@/lib/agent/memory/semantic";
import { getProfileInsightsForUser } from "@/lib/server/agent-insight-service";

async function handler(
  _params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  if (context) {
    try {
      return { success: true, data: await getProfileInsightsForUser(context.principal) };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : "画像分析失败",
        errorCategory: "transient",
        recoverable: true,
      };
    }
  }
  const semanticCtx = await loadSemanticContext();

  // Read profile signals from IndexedDB
  try {
    const { default: db } = await import("@/lib/db");
    const signals = await db.profiles?.toArray().catch(() => []) || [];
    const decisions = await db.agentDecisions?.toArray().catch(() => []) || [];

    return {
      success: true,
      data: {
        signalCount: signals.length,
        semanticContext: semanticCtx,
        hasEnoughData: signals.length >= 10 || !!semanticCtx,
      },
    };
  } catch {
    return {
      success: true,
      data: { signalCount: 0, semanticContext: semanticCtx, hasEnoughData: !!semanticCtx },
    };
  }
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `画像分析失败: ${result.error}`;
  const d = result.data as { signalCount: number; semanticContext: string; hasEnoughData: boolean; warnings?: string[] };
  const limitations = d.warnings?.length ? `\n读取限制：${d.warnings.join("；")}。这些限制不是用户事实。` : "";

  if (!d.hasEnoughData) {
    return `已保存的画像证据不足，不能据此得出职业方向结论。请继续依据当前对话中用户已提供的经历、技能和约束；缺少哪项关键信息就具体说明，不需要先保存画像。${limitations}`;
  }

  let output = "## 📊 求职画像洞察\n\n";
  output += `已积累 ${d.signalCount} 条行为信号。\n`;
  if (d.semanticContext) {
    output += `\n${d.semanticContext}\n`;
  }
  output += "\n这些是可用的历史证据，不代表当前任务的信息已经充分。结合当前对话核对来源、时效和缺口，再提出待验证的方向假设。";
  output += limitations;
  return output;
}

export const getProfileInsights: ToolDefinition = {
  name: "get_profile_insights",
  description: "从用户历史求职行为中提炼画像洞察：偏好行业、薪资区间、岗位类型、投递行为模式。当用户问'我的求职偏好''我适合什么'时调用此工具。",
  parameters: {
    timeframe: { type: "string", required: false, description: "分析时间范围: 30d/90d/all，默认 all" },
    focus: { type: "string", required: false, description: "聚焦维度: skills/salary/preferences/all，默认 all" },
  },
  category: "query",
  handler,
  formatResult,
};
