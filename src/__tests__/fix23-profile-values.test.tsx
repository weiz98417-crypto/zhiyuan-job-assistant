// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import ProfilePage from "@/app/profile/page";

afterEach(() => { cleanup(); setBrowserOwner(null); vi.unstubAllGlobals(); });
it("keeps zero, midpoint, maximum and unknown distinct in profile rows and the editor", async () => {
  setBrowserOwner("fix23-profile-" + crypto.randomUUID());
  const skills = [0, 50, 100, null].map((proficiency, index) => ({ name: "数值技能" + index, proficiency, evidence: [], source: "manual" }));
  vi.stubGlobal("fetch", async (url: unknown) => Response.json({
    success: true, data: String(url) === "/api/data/profile" ? { data: { skills } } : [],
  }));
  render(<ProfilePage />);
  await screen.findByText("数值技能0", { exact: true });
  const row = screen.getByText("数值技能0", { exact: true }).closest(".flex.items-center.gap-3");
  expect(row?.textContent).toContain("0");
  expect(row?.textContent).not.toContain("50");
  expect(screen.getByText("未知", { exact: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "编辑技能" }));
  const dialog = await screen.findByRole("dialog");
  const ranges = within(dialog).getAllByRole("slider") as HTMLInputElement[];
  expect(ranges.map(range => range.value)).toEqual(["0", "50", "100", "0"]);
  expect(ranges[3].getAttribute("aria-valuetext")).toBe("未知");
  expect(within(dialog).getByText("未知", { exact: true })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
