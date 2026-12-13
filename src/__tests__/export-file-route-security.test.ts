import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => {
    if (!session.userId) throw new Error("Not authenticated");
    return { userId: session.userId, role: "member", tokenVersion: 0 };
  },
}));

import { GET, POST } from "@/app/api/export-file/route";

const PROBE = "TRAVERSAL-PROBE-DO-NOT-SERVE";
let root = "";
let cwdSpy: { mockRestore(): void } | undefined;

beforeEach(() => {
  session.userId = "";
  root = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyuan-export-route-"));
  fs.mkdirSync(path.join(root, "output"));
  fs.writeFileSync(path.join(root, "secret-probe.md"), PROBE);
  cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(root);
});

afterEach(() => {
  cwdSpy?.mockRestore();
  fs.rmSync(root, { recursive: true, force: true });
});

const get = (rawQuery: string) =>
  GET(new Request(`http://localhost/api/export-file?file=${rawQuery}`));

const post = (filename: string, content: string) =>
  POST(new Request("http://localhost/api/export-file", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, filename, format: "md" }),
  }));

describe("legacy export-file route boundary", () => {
  // 回归：旧实现只做一遍 "../" 替换，`....//x` 会变成 `../x`，任何登录用户都能读到应用目录外的文件。
  it.each([
    ["doubled-dot traversal", "....//secret-probe.md"],
    ["encoded slash", "..%2Fsecret-probe.md"],
    ["nested traversal", "output/..%2F..%2Fsecret-probe.md"],
    ["backslash traversal", "..%5Csecret-probe.md"],
    ["absolute path", "%2Fetc%2Fpasswd"],
    ["deeper traversal", "....//....//....//etc/hosts"],
  ])("refuses %s and never serves a file outside the user's export directory", async (_label, query) => {
    session.userId = "user-a";
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(PROBE);
  });

  it("serves an export only to the user who created it", async () => {
    session.userId = "user-a";
    const content = "# Decision\n\n- private numbers\n";
    const created = await post("decision-pack", content);
    expect(created.status).toBe(200);
    const data = (await created.json()).data as { filename: string; readBackVerified: boolean };
    expect(data.readBackVerified).toBe(true);

    const own = await get(encodeURIComponent(data.filename));
    expect(own.status).toBe(200);
    expect(await own.text()).toBe(content);

    session.userId = "user-b";
    const foreign = await get(encodeURIComponent(data.filename));
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain("private numbers");
  });

  it("requires a signed-in user for both writing and reading", async () => {
    session.userId = "";
    expect((await post("pack", "# x\n")).status).toBe(401);
    expect((await get("pack.md")).status).toBe(401);
  });

  it.each([
    ["dotfile", ".hidden.md"],
    ["unexpected extension", "notes.exe"],
    ["double dot inside the name", "a..b.md"],
    ["scope directory of another user", "0123456789abcdef0123456789abcdef/decision-pack.md"],
  ])("refuses an unsafe file name: %s", async (_label, query) => {
    session.userId = "user-a";
    const response = await get(query);
    expect(response.status).toBe(400);
  });
});
