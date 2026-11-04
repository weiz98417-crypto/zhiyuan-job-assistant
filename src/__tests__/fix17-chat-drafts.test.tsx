// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import Dexie from "dexie";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBrowserOwner } from "@/lib/browser-owner";
import AgentChat from "@/components/agent/AgentChat";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  Dexie.dependencies.indexedDB = indexedDB;
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  setBrowserOwner("fix17-draft-" + crypto.randomUUID());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function chat(id: number) { return <AgentChat currentSessionId={id} messages={[]} streaming={false} phase={null} onSend={async () => {}} emptyState={null} />; }

describe("FIX-17 actual composer drafts", () => {
  it("restores A and B text independently after switching and after unmounting for SPA navigation", async () => {
    const view = render(chat(71));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "A draft retained" } });
    view.rerender(chat(72));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(""));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "B draft retained" } });
    view.rerender(chat(71));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("A draft retained"));
    view.unmount();
    render(chat(72));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("B draft retained"));
  });

  it("keeps attachment bytes and cleared text with their conversation across SPA unmounts", async () => {
    const view = render(chat(81));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    const file = new File(["%PDF-fixture-content"], "draft-A.pdf", { type: "application/pdf" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText("共 1 个文件")).toBeTruthy());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "old text" } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "" } });
    view.unmount();
    const other = render(chat(82));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    expect(screen.queryByText("共 1 个文件")).toBeNull();
    other.unmount();
    render(chat(81));
    await waitFor(() => expect(screen.getByText("共 1 个文件")).toBeTruthy());
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    const { captureOwnerDatabase } = await import("@/lib/db");
    const saved = await captureOwnerDatabase().chatDrafts.get("81");
    expect(atob(saved!.images[0].base64.split(",")[1])).toBe("%PDF-fixture-content");
  });

  it("isolates matching session IDs across accounts and restores the original account's draft", async () => {
    const ownerA = "draft-owner-A-" + crypto.randomUUID();
    const ownerB = "draft-owner-B-" + crypto.randomUUID();
    setBrowserOwner(ownerA);
    const view = render(chat(91));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "A private" } });
    const { captureOwnerDatabase } = await import("@/lib/db");
    await waitFor(async () => expect((await captureOwnerDatabase().chatDrafts.get("91"))?.input).toBe("A private"));
    setBrowserOwner(ownerB);
    view.rerender(chat(91));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "B private" } });
    await waitFor(async () => expect((await captureOwnerDatabase().chatDrafts.get("91"))?.input).toBe("B private"));
    setBrowserOwner(ownerA);
    view.rerender(chat(91));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("A private"));
  });

  it("does not let an old failed send overwrite a new draft after leaving and returning to the same session", async () => {
    let rejectSend!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, reject) => { rejectSend = reject; });
    const onSend = vi.fn(() => pending);
    const original = <AgentChat currentSessionId={101} messages={[]} streaming={false} phase={null} onSend={onSend} emptyState={null} />;
    const view = render(original);
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "old pending turn" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    view.rerender(chat(102));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    view.rerender(chat(101));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "new draft survives" } });
    await act(async () => { rejectSend(new Error("old network failure")); await pending.catch(() => {}); });
    view.unmount();
    render(chat(101));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("new draft survives"));
  });
  it("ignores attachment reads from an unmounted instance after returning to the same conversation", async () => {
    let finishRead!: () => void;
    vi.stubGlobal("FileReader", class {
      result = "data:application/pdf;base64,JVBERi1vbGQ=";
      onload?: () => void;
      readAsDataURL() { finishRead = () => this.onload?.(); }
    });
    const view = render(chat(111));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["%PDF-old"], "old.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(typeof finishRead).toBe("function"));
    view.rerender(chat(112));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    view.rerender(chat(111));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "new instance" } });
    await act(async () => { finishRead(); });
    view.unmount();
    render(chat(111));
    await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("new instance"));
    expect(screen.queryByText("共 1 个文件")).toBeNull();
  });
});
