// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import { captureOwnerDatabase } from "@/lib/db";
import { pinSession, softDeleteSession, undoDeleteSession } from "@/lib/agent/sessions";

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  Dexie.dependencies.indexedDB = indexedDB;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  setBrowserOwner("fix17-client-" + crypto.randomUUID());
  await captureOwnerDatabase().chatSessions.put({ id: 71, title: "retained", messages: [], pinned: false, createdAt: "2026-10-29T00:00:00Z", updatedAt: "2026-10-29T00:00:00Z" });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("FIX-17 browser session mutations", () => {
  it("persists pin through HTTP and leaves the cache unchanged on a rejected unpin", async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ success: true }));
    vi.stubGlobal("fetch", send);
    await pinSession(71, true);
    expect(send).toHaveBeenCalledWith("/api/sessions/71", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ pinned: true }) }));
    expect((await captureOwnerDatabase().chatSessions.get(71))?.pinned).toBe(true);
    send.mockResolvedValue(Response.json({ success: false, error: "storage unavailable" }, { status: 503 }));
    await expect(pinSession(71, false)).rejects.toThrow("storage unavailable");
    expect((await captureOwnerDatabase().chatSessions.get(71))?.pinned).toBe(true);
  });
  it("awaits deletion and sends its exact server receipt when undoing", async () => {
    const receipt = { deletionToken: "fixture-deletion-revision", undoUntil: new Date(Date.now() + 5000).toISOString() };
    const send = vi.fn<typeof fetch>(async () => Response.json({ success: true, data: receipt }));
    vi.stubGlobal("fetch", send);
    await softDeleteSession(71);
    expect((await captureOwnerDatabase().chatSessions.get(71))?.deletedAt).toBeTruthy();
    await undoDeleteSession(71);
    expect(JSON.parse(String(send.mock.calls[1]?.[1]?.body))).toEqual({ deleted: false, deletionToken: receipt.deletionToken });
    expect((await captureOwnerDatabase().chatSessions.get(71))?.deletedAt).toBeUndefined();
  });
  it("does not hide a conversation after a network failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await expect(softDeleteSession(71)).rejects.toThrow("offline");
    expect((await captureOwnerDatabase().chatSessions.get(71))?.deletedAt).toBeUndefined();
  });
  it("keeps the conversation hidden when undo fails and reuses its receipt on retry", async () => {
    const receipt = { deletionToken: "same-deletion-revision", undoUntil: new Date(Date.now() + 5000).toISOString() };
    const send = vi.fn<typeof fetch>(async () => Response.json({ success: true, data: receipt }));
    vi.stubGlobal("fetch", send);
    await softDeleteSession(71);
    send.mockRejectedValueOnce(new Error("undo offline"));
    await expect(undoDeleteSession(71)).rejects.toThrow("undo offline");
    expect((await captureOwnerDatabase().chatSessions.get(71))?.deletedAt).toBeTruthy();
    await undoDeleteSession(71);
    expect(JSON.parse(String(send.mock.calls[2]?.[1]?.body))).toEqual({ deleted: false, deletionToken: receipt.deletionToken });
    expect((await captureOwnerDatabase().chatSessions.get(71))?.deletedAt).toBeUndefined();
  });
});
