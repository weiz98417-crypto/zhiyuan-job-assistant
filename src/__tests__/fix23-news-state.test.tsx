// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import CompanyNews from "@/components/home/CompanyNews";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("distinguishes unavailable news from an empty collection and retries to display the actual company", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ success: true, hasTargets: true, data: [{ id: 17, source: "目标企业", title: "实际公告", summary: "已验证招聘动态" }] }));
  vi.stubGlobal("fetch", request);
  render(<CompanyNews />);
  expect((await screen.findByRole("alert")).textContent).toContain("企业动态读取失败");
  expect(screen.queryByText("暂无目标企业动态")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试企业动态" }));
  expect(await screen.findByText("已验证招聘动态")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request).toHaveBeenLastCalledWith("/api/news/company?force=1");
});
