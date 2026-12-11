/**
 * Transcript 合并（0.11.0-C，ADR-0036）。
 *
 * Worker 是 transcript 唯一写者；本地乐观层只存在于渲染内存。刷新时按稳定
 * 条目标识、附件、内容和时间逐条对账：
 * - 服务端有对应条目 → 以服务端为准（权威落库版本）
 * - 服务端没有、本地有 → 保留（可能是尚未落库的乐观项）
 * - 顺序以服务端为骨架，本地乐观项按时间就近插入尾部
 */

export interface MergeableMessage {
  itemId?: string;
  role: string;
  content: string;
  timestamp?: string;
  images?: string[];
  toolName?: string;
  toolResult?: unknown;
}

function pseudoId(message: MergeableMessage): string {
  const minute = (message.timestamp || "").slice(0, 16);
  return `${message.role}|${minute}|${message.content.slice(0, 64)}`;
}

function keyOf(message: MergeableMessage): string {
  return message.itemId || pseudoId(message);
}

function semanticToolKey(message: MergeableMessage): string | null {
  if (message.role !== "tool" || !message.toolResult || typeof message.toolResult !== "object") return null;
  const result = message.toolResult as Record<string, unknown>;
  const safeView = result.safeView && typeof result.safeView === "object" && !Array.isArray(result.safeView)
    ? result.safeView as Record<string, unknown>
    : result;
  const payload = safeView.uiPayload && typeof safeView.uiPayload === "object" && !Array.isArray(safeView.uiPayload)
    ? safeView.uiPayload as Record<string, unknown>
    : null;
  const type = typeof payload?.type === "string" ? payload.type : "";
  if (!type) return null;
  const runId = typeof result.durableRunId === "string"
    ? result.durableRunId
    : typeof safeView.durableRunId === "string" ? safeView.durableRunId : "";
  return [runId, message.toolName || safeView.toolName || "", type, stableValue(payload)].join("|");
}

export function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value) || "";
  return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableValue((value as Record<string, unknown>)[key])}`).join(",")}}`;
}

function closeEnough(left: MergeableMessage, right: MergeableMessage): boolean {
  const leftTime = Date.parse(left.timestamp || "");
  const rightTime = Date.parse(right.timestamp || "");
  return Number.isFinite(leftTime) && Number.isFinite(rightTime) && Math.abs(leftTime - rightTime) <= 30_000;
}

function isStreamingAssistantItem(message: MergeableMessage): boolean {
  return message.role === "assistant" && typeof message.itemId === "string" && message.itemId.startsWith("run:");
}

function sameConversationTurn(left: MergeableMessage, right: MergeableMessage): boolean {
  if (left.role !== right.role || (left.role !== "user" && left.role !== "assistant")) return false;
  if (!closeEnough(left, right)) return false;
  const leftImages = left.images || [];
  const rightImages = right.images || [];
  const sameImages = leftImages.length === rightImages.length
    && leftImages.every((image, index) => image === rightImages[index]);
  if (left.content && left.content === right.content) {
    if (sameImages) return true;
    // 乐观层保存的是本地原图，服务端 transcript 可能不存图片或重新编码；
    // 同内容、同时间窗的用户消息按条数与内容对账，避免同一请求显示两遍。
    if (left.role === "user") {
      if (leftImages.length === 0 || rightImages.length === 0) return true;
      return leftImages.length === rightImages.length;
    }
    return false;
  }
  if (left.role === "assistant") {
    // A live stream item (`run:<id>:assistant`) is superseded by the durable
    // transcript item even when the stream stopped at a partial prefix.
    const streamingPair = isStreamingAssistantItem(left) !== isStreamingAssistantItem(right);
    return sameImages && streamingPair
      && Boolean(left.content && right.content)
      && (left.content.startsWith(right.content) || right.content.startsWith(left.content));
  }
  if (!left.content && leftImages.length > 0 && sameImages) return true;
  return leftImages.some((image) => image.startsWith("data:application/pdf"))
    && rightImages.length === 0
    && right.content.startsWith(`${left.content}\n\n---\n`);
}

/**
 * Collapse repeated copies of the same stable item id. Optimistic renders and
 * server read-backs can both append the same item; the last copy is the
 * authoritative one. Messages without an item id are left untouched so two
 * genuinely identical user turns are not merged.
 */
function dedupeByItemId<T extends MergeableMessage>(messages: readonly T[]): T[] {
  const indexById = new Map<string, number>();
  const result: T[] = [];
  for (const message of messages) {
    if (!message.itemId) {
      result.push(message);
      continue;
    }
    const existing = indexById.get(message.itemId);
    if (existing === undefined) {
      indexById.set(message.itemId, result.length);
      result.push(message);
    } else {
      result[existing] = message;
    }
  }
  return result;
}

export function mergeServerTranscript<
  T extends MergeableMessage,
>(local: readonly T[], server: readonly T[]): Array<T | MergeableMessage> {
  const localItems = dedupeByItemId(local);
  const serverItems = dedupeByItemId(server);
  const matchedLocal = new Set<number>();
  for (const serverItem of serverItems) {
    const semanticKey = semanticToolKey(serverItem);
    const match = localItems.findIndex((localItem, index) => !matchedLocal.has(index) && (
      keyOf(localItem) === keyOf(serverItem)
      || Boolean(semanticKey && semanticKey === semanticToolKey(localItem)
        && (semanticKey.split("|", 1)[0] || closeEnough(localItem, serverItem)))
      || sameConversationTurn(localItem, serverItem)
    ));
    if (match >= 0) matchedLocal.add(match);
  }
  const merged: Array<T | MergeableMessage> = [];
  const emittedLocal = new Set<number>();

  for (let index = 0; index < serverItems.length; index += 1) {
    const serverItem = serverItems[index];
    // Attach trailing local optimistic items that belong before this server item.
    for (let localIndex = 0; localIndex < localItems.length; localIndex += 1) {
      if (matchedLocal.has(localIndex) || emittedLocal.has(localIndex)) continue;
      const localItem = localItems[localIndex];
      const localTs = Date.parse(localItem.timestamp || "") || 0;
      const serverTs = Date.parse(serverItem.timestamp || "") || Number.MAX_SAFE_INTEGER;
      if (localTs <= serverTs) {
        merged.push(localItem);
        emittedLocal.add(localIndex);
      }
    }
    merged.push(serverItem);
  }
  // Any remaining local items (never acknowledged by the server) keep render state.
  for (let localIndex = 0; localIndex < localItems.length; localIndex += 1) {
    if (matchedLocal.has(localIndex) || emittedLocal.has(localIndex)) continue;
    merged.push(localItems[localIndex]);
  }
  return dedupeByItemId(merged);
}
