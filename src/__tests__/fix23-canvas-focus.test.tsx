// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AnalystCanvas } from "@/components/agent/AnalystCanvas";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it.each(["escape", "button"])("moves focus into the canvas and restores the opening control after %s", async (method) => {
  function Page() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>查看分析</button>{open && <AnalystCanvas payload={{ kind: "empty" }} onClose={() => setOpen(false)} />}</>;
  }
  render(<Page />);
  const trigger = screen.getByRole("button", { name: "查看分析" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  if (method === "escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  else fireEvent.click(screen.getByRole("button", { name: "收起分析面" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
