// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SessionList from "@/components/agent/SessionList";

afterEach(cleanup);

const baseProps = {
  sessions: [],
  currentSessionId: null,
  onSelect: () => undefined,
  onNew: () => undefined,
  onDelete: () => undefined,
  onUndoDelete: () => undefined,
  onPin: () => undefined,
  showUndoToast: null,
};

describe("SessionList load states", () => {
  it("shows a load failure with retry instead of the empty state", () => {
    const onRetry = vi.fn();
    render(<SessionList {...baseProps} loadError="对话列表加载失败，请重试。" onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toContain("对话列表加载失败");
    expect(screen.queryByText("暂无对话")).toBeNull();
    screen.getByRole("button", { name: "重试" }).click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state only when the load succeeded", () => {
    render(<SessionList {...baseProps} />);
    expect(screen.getByText("暂无对话")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
