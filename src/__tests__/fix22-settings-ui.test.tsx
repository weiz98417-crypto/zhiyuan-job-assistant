// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => cookie.value ? { value: cookie.value } : undefined }) }));
let owners: typeof import("@/lib/browser-owner");
let databases: typeof import("@/lib/db");
let Settings: typeof import("@/app/settings/page").default;

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  owners = await import("@/lib/browser-owner");
  databases = await import("@/lib/db");
  owners.setBrowserOwner("settings-A");
  Settings = (await import("@/app/settings/page")).default;
  await databases.captureOwnerDatabase().applications.clear();
  await databases.captureOwnerDatabase().reports.clear();
});
afterEach(() => {
  cleanup();
  if (owners.getBrowserOwner()) databases.captureOwnerDatabase().close();
  owners.setBrowserOwner(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function response(data: Record<string, unknown>) { return Response.json({ success: true, data: { ownerId: "settings-A", applications: [], reports: [], profile: {}, hasData: true, ...data } }); }
const application = { num: 1, date: "2026-10-31", company: "Synthetic CLI Co", role: "PM", score: "4/5", status: "已投递", pdf: "✅", report: "reports/001.md", notes: "Owner A note" };

describe("FIX22 settings imports and local clearing through UI with independent browser persistence", () => {
  it("does not truncate a malformed CLI salary into a valid saved preference", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ profile: { full_name: "CLI person", salary_min_k: "30oops", salary_max_k: "40" } })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "导入中..." })).toBeNull());
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
    expect(screen.getByText(/画像无效 1/)).toBeTruthy();
  });

  it("preserves canonical application output, counts duplicates and invalid rows on reimport", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ invalidApplications: 1, applications: [application, application, { ...application, num: 2, status: "unknown-state" }] })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "导入中..." })).toBeNull());
    const saved = await databases.captureOwnerDatabase().applications.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ company: "Synthetic CLI Co", status: "applied", score: 4, pdfGenerated: true, reportPath: "reports/001.md", notes: "Owner A note" });
    expect(screen.getByText(/投递：新增 1，重复 1，无效 2/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/投递：新增 0，重复 2，无效 2/)).toBeTruthy());
    expect(await databases.captureOwnerDatabase().applications.count()).toBe(1);
  });

  it("does not show a late CLI result after the browser switches owner", async () => {
    let resolveFetch!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { resolveFetch = resolve; })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    owners.setBrowserOwner("settings-B");
    resolveFetch(response({ applications: [application], profile: { full_name: "Private A" } }));
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(screen.queryByText(/CLI 导入失败/)).toBeNull();
    expect(screen.queryByText(/CLI.*导入完成/)).toBeNull();
    expect(await databases.captureOwnerDatabase().applications.count()).toBe(0);
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
  });

  it("rolls back applications when an associated report write fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ applications: [application], profile: { full_name: "Must roll back", salary_min_k: "0", salary_max_k: "0" }, reports: [{ reportNum: 1, header: { overallScore: "4.2", company: "Synthetic CLI Co", role: "PM" } }] })));
    vi.spyOn(databases.captureOwnerDatabase().reports, "add").mockRejectedValueOnce(new Error("Synthetic report quota failure"));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/CLI 导入失败/)).toBeTruthy());
    expect(await databases.captureOwnerDatabase().applications.count()).toBe(0);
    expect(await databases.captureOwnerDatabase().reports.count()).toBe(0);
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
  });

  it("preserves report body and source metadata rather than importing an empty report", async () => {
    const rawContent = "**日期:** 2026-10-31\n**Company:** Synthetic Report Co\n**Role:** Analyst\n**Score:** 4.2/5\n**Archetype:** Pathfinder\n\n## A. 职位概览\nActual source overview\n\n## B. 简历匹配\nEvidence match\n\n## C. 职级与策略\nLevel details\n\n## D. 薪资与市场\nSalary details\n\n## E. 定制化方案\nTailoring details\n\n## F. 面试准备\nInterview details\n\n## G. 职位合法性\nSource uncertain\n";
    vi.stubGlobal("fetch", vi.fn(async () => response({ reports: [{ reportNum: 7, rawContent, header: { "日期": "2026-10-31", Company: "Synthetic Report Co", Role: "Analyst", Score: "4.2/5", Archetype: "Pathfinder" } }] })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "导入中..." })).toBeNull());
    const saved = await databases.captureOwnerDatabase().reports.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ reportNum: 7, company: "Synthetic Report Co", role: "Analyst", overallScore: 4.2, archetype: "Pathfinder", blocks: { a: "Actual source overview", b: "Evidence match", g: "Source uncertain" } });
  });

  it.each([["-1", "40"], ["30", "20"]])("refuses invalid CLI salary %s–%s without storing a profile", async (min, max) => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ profile: { full_name: "Invalid range", salary_min_k: min, salary_max_k: max } })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/画像无效 1/)).toBeTruthy());
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
  });

  it("accepts an explicit zero salary boundary and reports the profile import", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ profile: { full_name: "Zero range", salary_min_k: "0", salary_max_k: "0" } })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/画像：新增 1，重复 0，无效 0/)).toBeTruthy());
    expect(JSON.parse(owners.ownerLocalStorage().getItem("zhiyuan-profile")!)).toMatchObject({ fullName: "Zero range", salaryMinK: 0, salaryMaxK: 0 });
    expect(screen.getAllByRole("spinbutton").map(input => (input as HTMLInputElement).value)).toEqual(["0", "0"]);
  });

  it("flushes a pending salary save on pagehide before the debounce expires", async () => {
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") writes.push(JSON.parse(String(init.body)));
      return Response.json({ success: true, data: { data: {} } });
    }));
    render(<Settings />);
    const salaryInputs = screen.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(salaryInputs[0], { target: { value: "25" } });
    fireEvent.change(salaryInputs[1], { target: { value: "30" } });
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toMatchObject({ data: { salaryMinK: 25, salaryMaxK: 30 } });
  });

  it("associates every settings input with an accessible label", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { data: {} } })));
    render(<Settings />);
    expect(await screen.findByLabelText("职业故事")).toBeTruthy();
    expect(screen.getByLabelText("核心优势")).toBeTruthy();
    expect(screen.getByLabelText("最低 (K)")).toBeTruthy();
    expect(screen.getByLabelText("最高 (K)")).toBeTruthy();
    expect(screen.getByLabelText("目标公司")).toBeTruthy();
    expect(screen.getByRole("group", { name: "刷新频次" })).toBeTruthy();
  });

  it("prefills salary from the server even when a stale local profile exists", async () => {
    owners.ownerLocalStorage().setItem("zhiyuan-profile", JSON.stringify({ fullName: "Local", email: "", phone: "", location: "北京", linkedin: "", github: "", portfolioUrl: "", targetRoles: [], headline: "", exitStory: "", superpowers: [], salaryMinK: 0, salaryMaxK: 0, salaryFlexibility: "open" }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, data: { data: { fullName: "Server", location: "上海", salaryMinK: 25, salaryMaxK: 30 } } })));
    render(<Settings />);
    await waitFor(() => expect((screen.getAllByRole("spinbutton") as HTMLInputElement[]).map(input => input.value)).toEqual(["25", "30"]));
    expect((screen.getByLabelText("姓名") as HTMLInputElement).value).toBe("Server");
  });

  it("saves manual salary boundaries, rejects negative and inverted ranges, and restores the last valid values", async () => {
    let view = render(<Settings />);
    const salaryInputs = () => screen.getAllByRole("spinbutton") as HTMLInputElement[];
    const stored = () => JSON.parse(owners.ownerLocalStorage().getItem("zhiyuan-profile")!);
    expect(salaryInputs().map(input => input.value)).toEqual(["0", "0"]);
    fireEvent.change(salaryInputs()[1], { target: { value: "40" } });
    fireEvent.change(salaryInputs()[0], { target: { value: "30" } });
    expect(stored()).toMatchObject({ salaryMinK: 30, salaryMaxK: 40 });
    for (const invalidMinimum of ["-1", "50"]) {
      fireEvent.change(salaryInputs()[0], { target: { value: invalidMinimum } });
      expect(screen.getByText(/无效值未保存/)).toBeTruthy();
      expect(stored()).toMatchObject({ salaryMinK: 30, salaryMaxK: 40 });
      view.unmount();
      view = render(<Settings />);
      expect(salaryInputs().map(input => input.value)).toEqual(["30", "40"]);
    }
    fireEvent.change(salaryInputs()[0], { target: { value: "0" } });
    fireEvent.change(salaryInputs()[1], { target: { value: "0" } });
    expect(stored()).toMatchObject({ salaryMinK: 0, salaryMaxK: 0 });
    view.unmount();
    render(<Settings />);
    expect(salaryInputs().map(input => input.value)).toEqual(["0", "0"]);
  });

  it("imports every exported Chinese status as the correct canonical state", async () => {
    const states = ["已评估", "已投递", "已回复", "面试中", "已获Offer", "已拒绝", "已放弃", "跳过"];
    vi.stubGlobal("fetch", vi.fn(async () => response({ applications: states.map((status, index) => ({ ...application, num: index + 1, company: `Status-${index}`, status })) })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "导入中..." })).toBeNull());
    const saved = await databases.captureOwnerDatabase().applications.orderBy("num").toArray();
    expect(saved.map(row => row.status)).toEqual(["evaluated", "applied", "responded", "interview", "offer", "rejected", "discarded", "skip"]);
  });

  it("rolls back applications when profile storage rejects the same CLI import", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ applications: [application], profile: { full_name: "Quota profile", salary_min_k: "0", salary_max_k: "0" } })));
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key.endsWith(":zhiyuan-profile")) throw new DOMException("Synthetic profile quota", "QuotaExceededError");
      return originalSetItem.call(this, key, value);
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/CLI 导入失败/)).toBeTruthy());
    expect(await databases.captureOwnerDatabase().applications.count()).toBe(0);
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
  });

  it("does not create a second row for a conflicting imported application number", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ applications: [application, { ...application, company: "Conflicting number" }] })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/投递：新增 1，重复 1，无效 0/)).toBeTruthy());
    const saved = await databases.captureOwnerDatabase().applications.toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0].company).toBe("Synthetic CLI Co");
  });

  it("accepts CLI-exported bold five-point scores without losing report links", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ applications: [{ ...application, score: "**4.0/5**", report: "[1](reports/001.md)" }] })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "导入中..." })).toBeNull());
    expect(await databases.captureOwnerDatabase().applications.toArray()).toMatchObject([{ score: 4, reportPath: "reports/001.md" }]);
  });

  it("shows the safe ownership recovery error returned by the CLI endpoint", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false, code: "CLI_IMPORT_OWNERSHIP_REQUIRED", error: "CLI 资料尚无可信账号归属，请先由管理员核验归属与文件清单。" }, { status: 409 })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/请先由管理员核验归属与文件清单/)).toBeTruthy());
    expect(await databases.captureOwnerDatabase().applications.count()).toBe(0);
  });

  it("does not clear any local markers when the user cancels", async () => {
    const database = databases.captureOwnerDatabase();
    await database.applications.add({ ...application, num: 41, score: 4, status: "applied", pdfGenerated: true, createdAt: new Date(), updatedAt: new Date() });
    owners.ownerLocalStorage().setItem("clear-marker", "KEEP");
    vi.stubGlobal("confirm", () => false);
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "清除本地数据" }));
    expect(await database.applications.count()).toBe(1);
    expect(owners.ownerLocalStorage().getItem("clear-marker")).toBe("KEEP");
    expect(screen.queryByText(/本地资料已清除/)).toBeNull();
  });

  it("does not announce clearing success when a declared local table refuses deletion", async () => {
    const database = databases.captureOwnerDatabase();
    await database.applications.add({ ...application, num: 42, score: 4, status: "applied", pdfGenerated: true, createdAt: new Date(), updatedAt: new Date() });
    owners.ownerLocalStorage().setItem("clear-marker", "KEEP");
    vi.spyOn(database, "transaction").mockImplementation(() => { throw new Error("Synthetic clear failure"); });
    vi.stubGlobal("confirm", () => true);
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "清除本地数据" }));
    await waitFor(() => expect(screen.getByText("Synthetic clear failure")).toBeTruthy());
    expect(await database.applications.count()).toBe(1);
    expect(owners.ownerLocalStorage().getItem("clear-marker")).toBe("KEEP");
    expect(screen.queryByText(/本地资料已清除/)).toBeNull();
  });

  it("maps a verified nested YAML profile from the real HTTP route into the local UI without changing PostgreSQL", async () => {
    const { createPostgresFixture } = await import("./helpers/postgres-fixture");
    const fixture = await createPostgresFixture();
    const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
    const { createHash } = await import("node:crypto");
    const path = await import("node:path");
    const os = await import("node:os");
    const directory = await mkdtemp(path.join(os.tmpdir(), "fix22-nested-profile-"));
    try {
      vi.stubEnv("JWT_SECRET", "fix22-ui-synthetic-real-cookie-with-more-than-32-characters");
      vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
      await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('settings-A','settings-A','synthetic','Owner','active')");
      cookie.value = await (await import("@/lib/auth")).signToken({ id: "settings-A", username: "settings-A", role: "member", tokenVersion: 0 });
      const yaml = "candidate:\n  full_name: Nested owner\n  email: owner@example.test\n  location: Shanghai\ncompensation:\n  target_monthly_salary_min: 30\n  target_monthly_salary_max: 45\ntarget_roles:\n  primary:\n    - AI Product Manager\n    - Platform PM\n  archetypes:\n    - name: AI Product Manager\n      level: Senior\n      fit: primary\n";
      await mkdir(path.join(directory, "config"));
      await writeFile(path.join(directory, "config/profile.yml"), yaml);
      await writeFile(path.join(directory, "config/cli-import-manifest.json"), JSON.stringify({ version: 1, ownerId: "settings-A", files: { "config/profile.yml": createHash("sha256").update(yaml).digest("hex") } }));
      const currentDirectory = vi.spyOn(process, "cwd").mockReturnValue(directory);
      const GET = (await import("@/app/api/data/import/route")).GET;
      vi.stubGlobal("fetch", vi.fn(() => GET()));
      render(<Settings />);
      fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
      await waitFor(() => expect(screen.getByText(/画像：新增 1，重复 0，无效 0/)).toBeTruthy());
      expect(JSON.parse(owners.ownerLocalStorage().getItem("zhiyuan-profile")!)).toMatchObject({ fullName: "Nested owner", email: "owner@example.test", location: "Shanghai", salaryMinK: 30, salaryMaxK: 45, targetRoles: [{ name: "AI Product Manager", level: "Senior", fit: "primary" }, { name: "Platform PM", level: "", fit: "primary" }] });
      expect((await fixture.database.query("SELECT * FROM profiles")).rows).toHaveLength(0);
      currentDirectory.mockRestore();
    } finally {
      vi.restoreAllMocks();
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  });

  it.each([
    { candidate: { full_name: "Unknown salary" }, compensation: { target_monthly_salary_min: null, target_monthly_salary_max: 40 } },
    { candidate: { full_name: "Broken roles" }, compensation: { target_monthly_salary_min: 30, target_monthly_salary_max: 40 }, target_roles: { primary: "not-an-array" } },
  ])("does not turn incomplete or malformed nested preferences into a zero-valued profile", async profile => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ profile })));
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "从 CLI 导入" }));
    await waitFor(() => expect(screen.getByText(/画像无效 1/)).toBeTruthy());
    expect(owners.ownerLocalStorage().getItem("zhiyuan-profile")).toBeNull();
  });
});
