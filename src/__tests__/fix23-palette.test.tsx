// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkbenchShell from "@/components/shell/WorkbenchShell";
import { setBrowserOwner } from "@/lib/browser-owner";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => navigation }));
afterEach(() => { cleanup(); setBrowserOwner(null); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each(["keyboard", "click"])("loads actual sessions using %s and selects the clicked result without hover", async (entry) => {
  setBrowserOwner("fix23-search");
  const request = vi.fn(async (url: unknown) => String(url) === "/api/sessions"
    ? Response.json({ success: true, data: [{ id: "71", title: "实际本人对话" }, { id: 72, title: "另一个本人对话" }, { id: "71oops", title: "非法ID" }, { id: 0, title: "零ID" }] })
    : Response.json(null));
  vi.stubGlobal("fetch", request);
  render(<WorkbenchShell><p>首页内容</p></WorkbenchShell>);
  if (entry === "keyboard") fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  else fireEvent.click(screen.getAllByRole("button", { name: "⌘K 唤起命令面板" })[0]);
  expect(await screen.findByRole("button", { name: /实际本人对话/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /非法ID|零ID/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /另一个本人对话/ }));
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/agent?sessionId=72");
});

it("does not install a late session list after the browser owner changes", async () => {
  setBrowserOwner("fix23-search-A");
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((url: unknown) => String(url) === "/api/sessions"
    ? new Promise<Response>(resolve => { finish = resolve; }) : Promise.resolve(Response.json(null))));
  render(<WorkbenchShell><p>首页内容</p></WorkbenchShell>);
  fireEvent.click(screen.getAllByRole("button", { name: "⌘K 唤起命令面板" })[0]);
  setBrowserOwner("fix23-search-B");
  finish(Response.json({ success: true, data: [{ id: 71, title: "旧账号私密会话" }] }));
  await waitFor(() => expect(screen.queryByText("旧账号私密会话")).toBeNull());
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(screen.queryByText("旧账号私密会话")).toBeNull();
});
