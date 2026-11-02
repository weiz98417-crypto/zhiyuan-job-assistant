// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import Dexie from "dexie";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import AgentChat from "@/components/agent/AgentChat";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  Dexie.dependencies.indexedDB = indexedDB;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  setBrowserOwner("fix23-attachment-" + crypto.randomUUID());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = () => {};
});
afterEach(() => { cleanup(); setBrowserOwner(null); vi.unstubAllGlobals(); });
async function open(onSend: (content: string, images?: string[]) => Promise<void> = vi.fn(async () => {})) {
  render(<AgentChat currentSessionId={71} messages={[]} streaming={false} phase={null} onSend={onSend} emptyState={null} />);
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
}
function attach(files: File[]) { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } }); }
it("reports every invalid file while keeping valid bytes, including the count boundary", async () => {
  await open();
  attach([
    new File(["bad"], "unsupported.txt", { type: "text/plain" }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], "oversize.png", { type: "image/png" }),
    ...Array.from({ length: 6 }, (_, index) => new File(["image-" + index], "valid-" + index + ".png", { type: "image/png" })),
  ]);
  await screen.findByText(/unsupported.txt.*不支持/);
  await screen.findByText(/oversize.png.*5 MB/);
  await screen.findByText(/valid-5.png.*最多.*5/);
  expect(screen.getByText("共 5 个文件")).toBeTruthy();
  const { captureOwnerDatabase } = await import("@/lib/db");
  await waitFor(async () => expect((await captureOwnerDatabase().chatDrafts.get("71"))?.images).toHaveLength(5));
  const saved = (await captureOwnerDatabase().chatDrafts.get("71"))!;
  expect(atob(saved.images[0].base64.split(",")[1])).toBe("image-0");
  expect(saved.images.map(image => image.name)).toEqual(["valid-0.png", "valid-1.png", "valid-2.png", "valid-3.png", "valid-4.png"]);
});
it("sends an image-only draft once and preserves its exact bytes on failure", async () => {
  let reject!: (error: Error) => void;
  const send = vi.fn((_content: string, _images?: string[]) => new Promise<void>((_resolve, rejectRequest) => { reject = rejectRequest; }));
  await open(send);
  attach([new File(["exact-image-bytes"], "only-image.png", { type: "image/png" })]);
  await screen.findByText("共 1 个文件");
  const button = screen.getByRole("button", { name: "发送消息" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0][0]).toBe("");
  expect(atob(send.mock.calls[0][1]![0].split(",")[1])).toBe("exact-image-bytes");
  reject(new Error("temporary admission failure"));
  await screen.findByRole("alert");
  expect(screen.getByText("共 1 个文件")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "移除附件 1" }));
  expect((screen.getByRole("button", { name: "发送消息" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  expect(send).toHaveBeenCalledTimes(1);
});
