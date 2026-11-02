// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => { vi.resetModules(); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function downloadBoundary() {
  const createObjectURL = vi.fn(() => "blob:synthetic-export");
  vi.stubGlobal("URL", class extends URL { static createObjectURL = createObjectURL; static revokeObjectURL = vi.fn(); });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return { createObjectURL, click };
}

describe("FIX-22 browser export effects preserve the initiating account", () => {
  it("does not download stale page data when another tab changes the account", async () => {
    const { setBrowserOwner, BROWSER_OWNER_KEY } = await import("@/lib/browser-owner");
    const { downloadAsFile } = await import("@/lib/exporters");
    const effects = downloadBoundary();
    setBrowserOwner("download-A");
    localStorage.setItem(BROWSER_OWNER_KEY, JSON.stringify({ ownerId: "download-B", sessionKey: "other-tab" }));
    expect(() => downloadAsFile("A_PRIVATE_APPLICATION", "applications.md")).toThrow("账号");
    expect(effects.createObjectURL).not.toHaveBeenCalled();
    expect(effects.click).not.toHaveBeenCalled();
  });

  it("does not download or upload A's export after switching to B during hashing", async () => {
    let complete!: (digest: ArrayBuffer) => void;
    vi.stubGlobal("crypto", { randomUUID, subtle: { digest: vi.fn(() => new Promise<ArrayBuffer>(resolve => { complete = resolve; })) } });
    const { setBrowserOwner } = await import("@/lib/browser-owner");
    const { exportFile } = await import("@/lib/agent/tools/action/export-file");
    const effects = downloadBoundary();
    const network = vi.fn(async () => Response.json({ success: true, data: { readBackVerified: true } }));
    vi.stubGlobal("fetch", network);
    setBrowserOwner("export-A");
    const pending = exportFile.handler({ content: "A_PRIVATE_EXPORT", filename: "private", format: "md" });
    setBrowserOwner("export-B");
    complete(new Uint8Array(32).buffer);
    const result = await pending;
    expect(result.success).toBe(false);
    expect(result.error).toContain("账号");
    expect(effects.createObjectURL).not.toHaveBeenCalled();
    expect(effects.click).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });

  it("downloads the active owner's export and reads back server acknowledgement", async () => {
    vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async () => new Uint8Array(32).buffer } });
    const { setBrowserOwner } = await import("@/lib/browser-owner");
    const { exportFile } = await import("@/lib/agent/tools/action/export-file");
    const effects = downloadBoundary();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { readBackVerified: true } })));
    setBrowserOwner("export-active");
    const result = await exportFile.handler({ content: "ACTIVE_EXPORT", filename: "active", format: "md" });
    expect(result).toMatchObject({ success: true, data: { downloaded: true, filename: "active.md", serverReadBackVerified: true } });
    expect(effects.click).toHaveBeenCalledTimes(1);
  });
});
