import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import { parseCareerPositioningScene, type CareerPositioningScene } from "@/lib/agent/career-positioning-result";

function parseObject(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

export async function loadCareerPositioningScene(
  principal: ExecutionPrincipal,
  conversationId: number | null,
): Promise<CareerPositioningScene | null> {
  if (conversationId === null) return null;
  const conversation = await getDataRepositories().sessions.get(conversationId, principal.userId);
  if (!conversation) throw new Error("定位来源会话不存在或不属于当前账号");
  return parseCareerPositioningScene(parseObject(conversation.agent_state_json ?? conversation.agentState).careerPositioningScene);
}
