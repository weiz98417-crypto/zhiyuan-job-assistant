// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import ProfilePage from "@/app/profile/page";

afterEach(() => { cleanup(); setBrowserOwner(null); vi.unstubAllGlobals(); });

it("票35 F1：无画像（data:null）显示引导空态，而不是加载失败", async () => {
  setBrowserOwner("fix35-profile-empty-" + crypto.randomUUID());
  vi.stubGlobal("fetch", async (url: unknown) => Response.json(
    String(url) === "/api/data/profile" ? { success: true, data: null } : { success: true, data: [] },
  ));
  render(<ProfilePage />);
  await screen.findByText(/AI 会通过几轮对话帮你梳理求职方向/);
  expect(screen.queryByText(/画像数据加载失败/)).toBeNull();
  expect(screen.getByRole("link", { name: /去纸鸢 Agent 开始自我定位/ })).toBeTruthy();
});
