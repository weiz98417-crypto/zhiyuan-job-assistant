// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GoalHandoffCard } from "@/components/agent/assistant-ui/GoalHandoffCard";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("waits for explicit confirmation, freezes the handoff ID and keeps a rejected handoff retryable", async () => {
  let respond!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { respond = resolve; });
  const fetch = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(new Response(JSON.stringify({
    success: true, data: { readBackVerified: false },
  })));
  vi.stubGlobal("fetch", fetch);
  render(<GoalHandoffCard payload={{ runId: "source-17", handoffId: "goal-handoff-frozen", goal: "解释求职市场趋势" }} />);
  expect(fetch).not.toHaveBeenCalled();
  const confirm = screen.getByRole("button", { name: "确认暂停当前任务并开始新任务" });
  fireEvent.click(confirm);
  expect(screen.getByRole("button", { name: "正在切换…" }).getAttribute("disabled")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "正在切换…" }));
  expect(fetch).toHaveBeenCalledTimes(1);
  respond(new Response(JSON.stringify({ success: false, error: "交接来源已变更，请重新确认" }), { status: 409 }));
  expect((await screen.findByRole("alert")).textContent).toContain("交接来源已变更");
  fireEvent.click(screen.getByRole("button", { name: "确认暂停当前任务并开始新任务" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("交接暂未确认"));
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toBe("/api/agent/runs/source-17/handoff");
    expect(JSON.parse(init.body)).toEqual({ confirm: true, handoffId: "goal-handoff-frozen" });
  }
});
