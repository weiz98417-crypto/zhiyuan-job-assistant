// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import InterviewLaunchPanel from "@/app/interview/InterviewLaunchPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["empty", "jd-error", "loading"])("does not create any session when materials are %s", async (state) => {
  setBrowserOwner("fix23-readiness-" + state);
  const writes = vi.fn();
  vi.stubGlobal("fetch", async (url: unknown, options?: RequestInit) => {
    if (options?.method === "POST") { writes(); return Response.json({ success: true }); }
    if (state === "loading") return new Promise<Response>(() => {});
    if (String(url) === "/api/data/jds") return state === "jd-error"
      ? Response.json({ success: false }, { status: 503 })
      : Response.json({ success: true, data: [{ id: 17, company: "本人", role: "PM", body: "准确JD" }] });
    return Response.json({ success: true, data: null });
  });
  render(<InterviewLaunchPanel />);
  if (state === "empty") await screen.findByText("简历为空");
  if (state === "jd-error") await screen.findByRole("alert");
  expect((screen.getByRole("button", { name: "开始模拟" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "开始模拟" }));
  expect(writes).not.toHaveBeenCalled();
});

it("blocks starting on a failed CV read, then reloads the owned material before creating a session", async () => {
  setBrowserOwner("fix23-readiness");
  let available = false;
  const writes: Record<string, unknown>[] = [];
  const request = vi.fn(async (url: unknown, options?: RequestInit) => {
    if (options?.method === "POST") {
      writes.push(JSON.parse(String(options.body)));
      return Response.json({ success: true, data: { id: 71 } });
    }
    if (String(url) === "/api/data/jds") return Response.json({ success: true, data: [{ id: 17, company: "本人目标", role: "PM", body: "本人选定的岗位要求", keywords: [], sourceType: "manual" }] });
    return available
      ? Response.json({ success: true, data: { activeVersion: "v1", versions: { v1: { id: "v1", sections: [{ id: "summary", title: "概述", content: "本人真实SQL经历" }] } } } })
      : Response.json({ success: false }, { status: 503 });
  });
  vi.stubGlobal("fetch", request);
  vi.spyOn(window, "open").mockImplementation(() => null);
  render(<InterviewLaunchPanel />);
  await screen.findByText(/简历读取失败/);
  expect((screen.getByRole("button", { name: "开始模拟" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("简历为空")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "开始模拟" }));
  expect(writes).toHaveLength(0);
  available = true;
  fireEvent.click(screen.getByRole("button", { name: "刷新素材" }));
  await screen.findByText("已读取当前简历");
  fireEvent.click(screen.getByRole("button", { name: "开始模拟" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.stringify(writes[0])).toContain("本人真实SQL经历");
  expect(JSON.stringify(writes[0])).toContain("本人选定的岗位要求");
});
