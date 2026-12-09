import { getToolDisplay } from "@/lib/agent/tool-display-names";

export interface ToolLimitStep {
  tool: string;
  summary: string;
  category: string;
}

/**
 * N-22：达到单轮工具上限时给用户看的收尾文案。
 * 不暴露内部 category（ok/permanent…）和原始工具名，只保留可核对的动作。
 */
export function formatToolLimitSummary(steps: readonly ToolLimitStep[], succeeded: number): string {
  const lines = steps.map((step) => `- ${getToolDisplay(step.tool).label}：${step.summary}`);
  const head = `这轮操作步骤较多，我先停在这里。已执行 ${steps.length} 次工具调用（${succeeded} 次成功），以下动作可能已经生效，请先核对：`;
  const tail = "核对后告诉我下一步；涉及保存或提交的操作，我不会自行重复执行。";
  return `${head}\n${lines.join("\n")}\n\n${tail}`;
}
