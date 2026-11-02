// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/overlay";
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogCancel, AlertDialogAction } from "@/components/ui/overlay";
afterEach(cleanup);
it("opens confirmation without a different dialog context and returns focus on cancel without performing the action", async () => {
  const remove = vi.fn();
  render(<AlertDialog><AlertDialogTrigger>删除目标</AlertDialogTrigger><AlertDialogContent><AlertDialogTitle>确认删除目标17</AlertDialogTitle><AlertDialogDescription>只处理目标17</AlertDialogDescription><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={remove}>确认</AlertDialogAction></AlertDialogContent></AlertDialog>);
  const trigger = screen.getByRole("button", { name: "删除目标" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(remove).not.toHaveBeenCalled();
});

it.each(["dialog", "alertdialog"])("returns a controlled %s to the actual opening button even without a primitive Trigger", async (kind) => {
  function Page() {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>打开详情</button>{kind === "dialog"
      ? <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>详情</DialogTitle><button>详情操作</button></DialogContent></Dialog>
      : <AlertDialog open={open} onOpenChange={setOpen}><AlertDialogContent><AlertDialogTitle>确认</AlertDialogTitle><AlertDialogDescription>确认详情</AlertDialogDescription><AlertDialogCancel>关闭</AlertDialogCancel></AlertDialogContent></AlertDialog>}</>;
  }
  render(<Page />);
  const trigger = screen.getByRole("button", { name: "打开详情" });
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByRole(kind);
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});
