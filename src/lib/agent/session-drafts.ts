import type { BrowserOwner } from "@/lib/browser-owner";
import { assertBrowserOwner } from "@/lib/browser-owner";
import { captureOwnerDatabase } from "@/lib/db";
import type { ComposerAttachment } from "@/components/agent/assistant-ui/AgentComposer";

export interface ChatDraft { input: string; images: ComposerAttachment[]; evalPlaceholder: boolean }
export interface ChatDraftRecord extends ChatDraft { sessionId: string }
export const EMPTY_CHAT_DRAFT: ChatDraft = { input: "", images: [], evalPlaceholder: false };
const pendingSaves = new Map<string, Promise<unknown>>();
function draftIdentity(sessionId: string, owner: BrowserOwner) { return `${owner.ownerId}:${owner.generation}:${sessionId}`; }

export async function loadSessionDraft(sessionId: string, owner: BrowserOwner): Promise<ChatDraft> {
  await pendingSaves.get(draftIdentity(sessionId, owner));
  assertBrowserOwner(owner);
  const row = await captureOwnerDatabase(owner).chatDrafts.get(sessionId);
  return row ? { input: row.input, images: row.images, evalPlaceholder: row.evalPlaceholder } : EMPTY_CHAT_DRAFT;
}

export async function saveSessionDraft(sessionId: string, owner: BrowserOwner, draft: ChatDraft): Promise<void> {
  assertBrowserOwner(owner);
  const database = captureOwnerDatabase(owner);
  const key = draftIdentity(sessionId, owner);
  const previous = pendingSaves.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(() => database.chatDrafts.put({ ...draft, sessionId }));
  pendingSaves.set(key, pending);
  try { await pending; } finally { if (pendingSaves.get(key) === pending) pendingSaves.delete(key); }
}
