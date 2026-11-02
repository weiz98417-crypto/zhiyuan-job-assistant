// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AdminMemoryPage from "@/app/admin/memory/page";
import { ToastProvider } from "@/lib/use-toast";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("requires the exact reference confirmation, cancels without PATCH, and deletes only the newly selected target", async () => {
  let references = [17, 18].map(id => ({
    id, ownerUserId: "fixture-owner", ownerLabel: "材料所属人", name: "参考材料" + id,
    source: "manual", visibility: "team", status: "active", roleCategory: "", qualityScore: 80,
    anonymized: true, tags: [], notes: "", previewText: "", riskReasons: [],
    updatedAt: "2026-11-02T00:00:00.000Z", usage: { total: 0, accepted: 0, rejected: 0, recent: [] },
  }));
  const patches: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      const patch = JSON.parse(String(options.body));
      patches.push(patch);
      references = references.filter(reference => reference.id !== patch.id);
      return Response.json({ success: true, data: { id: patch.id } });
    }
    return Response.json({ success: true, data: {
      driver: "postgres", vectorStoreAvailable: false, references,
      health: { referencesTotal: references.length, referenceChunks: {}, memoryItems: {} },
      queues: { pendingTeamReferences: [], embeddingHealth: [], candidatePatterns: [], riskyReferences: [] },
    } });
  });
  render(<ToastProvider><AdminMemoryPage /></ToastProvider>);
  const firstRow = (await screen.findByText("参考材料17")).closest("tr")!;
  fireEvent.click(within(firstRow).getByRole("button", { name: "删除" }));
  const firstDialog = await screen.findByRole("alertdialog");
  expect(firstDialog.textContent).toContain("参考材料17");
  expect(firstDialog.textContent).toContain("材料所属人");
  expect(firstDialog.textContent).toContain("17");
  expect(patches).toEqual([]);
  fireEvent.click(within(firstDialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(patches).toEqual([]);
  fireEvent.click(within(screen.getByText("参考材料18").closest("tr")!).getByRole("button", { name: "删除" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "确认删除" }));
  await waitFor(() => expect(patches).toEqual([{ id: 18, action: "delete_reference" }]));
  await waitFor(() => expect(screen.queryByText("参考材料18")).toBeNull());
  expect(screen.getByText("参考材料17")).toBeTruthy();
});
