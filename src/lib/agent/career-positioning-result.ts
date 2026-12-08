import type { AgentMessage } from "@/types";
import { stableContentHash } from "@/lib/agent/verified-action";

/**
 * 定位场次边界与开场兜底。
 *
 * 定位结果本身不再由代码按人物模板重建：事实由 save_profile_facts 记录，
 * 方向由 preview_positioning 生成、save_profile 在审批后落库。
 */

export type PositioningMessage = Pick<AgentMessage, "role" | "content"> & Partial<Pick<AgentMessage, "itemId" | "toolName" | "toolResult">>;

export type CareerPositioningScene = {
  kind: "career_positioning_scene";
  version: 1;
  startAfterTurnId: string;
  startAfterContent: string;
  startAfterContentHash: string;
};

export function isCareerPositioningReset(text: string): boolean {
  return /^(?:(?:请|帮我|我想|我要|我们)\s*)?(?:重新(?:开始|做|进行)(?:一次)?(?:职业|自我)?定位|重新定位|重置(?:职业|自我)?定位|重新开始)[。.!！\s]*$/.test(text.trim());
}

export function parseCareerPositioningScene(value: unknown): CareerPositioningScene | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("定位场次边界损坏，请复核来源会话");
  const scene = value as Record<string, unknown>;
  if (scene.kind !== "career_positioning_scene" || scene.version !== 1
    || typeof scene.startAfterTurnId !== "string" || !scene.startAfterTurnId.trim()
    || typeof scene.startAfterContent !== "string" || !isCareerPositioningReset(scene.startAfterContent)
    || scene.startAfterContentHash !== stableContentHash(scene.startAfterContent)) {
    throw new Error("定位场次边界损坏，请复核来源会话");
  }
  return scene as CareerPositioningScene;
}

export function scopeCareerPositioningMessages<Message extends { role: string; content: string; itemId?: string; id?: string; toolName?: string; toolResult?: unknown }>(
  messages: Message[],
  scene: CareerPositioningScene | null,
): Message[] {
  const boundaryIndex = (boundaryScene: CareerPositioningScene): number => {
    const boundaries = messages.flatMap((message, index) => (message.itemId || message.id) === boundaryScene.startAfterTurnId ? [index] : []);
    const boundary = messages[boundaries[0]];
    if (boundaries.length !== 1 || boundary?.role !== "user"
      || boundary.content !== boundaryScene.startAfterContent
      || stableContentHash(boundary.content) !== boundaryScene.startAfterContentHash) {
      throw new Error("定位场次边界缺失或已变更，请复核来源会话");
    }
    return boundaries[0];
  };
  return scene ? messages.slice(boundaryIndex(scene) + 1) : messages;
}

export function buildCareerPositioningOpeningQuestion(): string {
  return [
    "好，我们从第一阶段开始，先对齐你的期望。",
    "",
    "这次自我定位结束时，你最希望得到什么？",
    "",
    "1. 明确一个或几个目标岗位",
    "2. 排除明显不适合的方向",
    "3. 形成未来一个月的求职行动方案",
    "4. 其他目标（请直接说）",
    "",
    "你可以选一项，也可以按优先级排序。",
  ].join("\n");
}

const GENERIC_COMPLETION_RE = /^(操作完成|完成|已完成|done|success)[。.!！]*$/i;

export function isGenericCareerPositioningCompletion(text: string): boolean {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return true;
  if (normalized.includes("<!-- system:task-incomplete -->") || /「职业定位」还没有完成/.test(normalized)) return true;
  return GENERIC_COMPLETION_RE.test(normalized);
}

/**
 * 只处理一种情况：模型在冷启动第一轮返回空文本/通用完成语时，补上开场问题。
 * 其余情况一律保留模型自己的回复——不再用代码模板覆盖真实对话。
 */
export function buildCareerPositioningFallback(params: {
  messages: PositioningMessage[];
  assistantText?: string;
}): string | null {
  const text = (params.assistantText || "").trim();
  if (text && !isGenericCareerPositioningCompletion(text)) return null;
  const userTurns = params.messages.filter((message) => message.role === "user" && message.content.trim()).length;
  if (userTurns <= 1) return buildCareerPositioningOpeningQuestion();
  // 模型在工具调用后返回空文本时，不能把“任务未完成”的内部标记直接丢给用户。
  return "我先把已记录的事实放在这儿。接下来你想先推进哪一步：确认主方向、比较备选，还是先补充一条经历或底线？";
}
