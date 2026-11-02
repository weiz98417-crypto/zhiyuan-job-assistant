import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const cookie = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => cookie.value ? { value: cookie.value } : undefined }) }));
let fixture: PostgresFixture;
let directory: string;
let GET: typeof import("@/app/api/data/import/route").GET;
let signToken: typeof import("@/lib/auth").signToken;
const apps = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-10-31 | Private CLI Co | PM | 4/5 | 已投递 | ✅ | | sourced note |\n";

beforeAll(async () => {
  vi.stubEnv("JWT_SECRET", "fix22-cli-synthetic-key-with-more-than-32-characters");
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('cli-owner','cli-owner','synthetic','Owner','active'),('cli-other','cli-other','synthetic','Other','active')");
  signToken = (await import("@/lib/auth")).signToken;
  GET = (await import("@/app/api/data/import/route")).GET;
});

beforeEach(async () => {
  cookie.value = await signToken({ id: "cli-owner", role: "member", username: "cli-owner", tokenVersion: 0 });
  directory = await mkdtemp(path.join(os.tmpdir(), "fix22-cli-"));
  await mkdir(path.join(directory, "data"));
  await mkdir(path.join(directory, "config"));
  await writeFile(path.join(directory, "data/applications.md"), apps);
  vi.spyOn(process, "cwd").mockReturnValue(directory);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});
afterAll(async () => { await fixture?.close(); vi.unstubAllEnvs(); });

async function manifest(ownerId = "cli-owner", entries = ["data/applications.md"]) {
  const files = Object.fromEntries(await Promise.all(entries.map(async file => [file, createHash("sha256").update(await readFile(path.join(directory, file))).digest("hex")])));
  await writeFile(path.join(directory, "config/cli-import-manifest.json"), JSON.stringify({ version: 1, ownerId, files }));
}

describe("FIX22 CLI source ownership through HTTP with independent PostgreSQL read-back", () => {
  it("does not assign unowned repository files to the currently logged-in user", async () => {
    const before = (await fixture.database.query("SELECT * FROM applications ORDER BY id")).rows;
    const response = await GET();
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).not.toContain("Private CLI Co");
    expect(text).not.toContain("sourced note");
    expect((await fixture.database.query("SELECT * FROM applications ORDER BY id")).rows).toEqual(before);
    expect(await readFile(path.join(directory, "data/applications.md"), "utf8")).toBe(apps);
  });

  it("returns only manifest-listed source bytes for their verified owner without persisting them", async () => {
    await writeFile(path.join(directory, "config/profile.yml"), "name: Private profile\n");
    await manifest();
    const before = (await fixture.database.query("SELECT * FROM profiles ORDER BY user_id")).rows;
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({ ownerId: "cli-owner", profile: {}, applications: [{ company: "Private CLI Co", status: "已投递" }] });
    expect(JSON.stringify(body)).not.toContain("Private profile");
    expect((await fixture.database.query("SELECT * FROM profiles ORDER BY user_id")).rows).toEqual(before);
    expect((await fixture.database.query("SELECT * FROM applications")).rows).toHaveLength(0);
  });

  it("does not expose a verified owner's sources to another account", async () => {
    await manifest();
    cookie.value = await signToken({ id: "cli-other", role: "member", username: "cli-other", tokenVersion: 0 });
    const response = await GET();
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("Private CLI Co");
    expect((await fixture.database.query("SELECT * FROM applications")).rows).toHaveLength(0);
  });

  it("rejects bytes changed after ownership verification", async () => {
    await manifest();
    await writeFile(path.join(directory, "data/applications.md"), apps + "sensitive changed bytes");
    const response = await GET();
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("sensitive changed bytes");
    expect((await fixture.database.query("SELECT * FROM applications")).rows).toHaveLength(0);
  });

  it("reports malformed CLI rows instead of silently counting them as absent", async () => {
    await writeFile(path.join(directory, "data/applications.md"), apps + "| broken | row |\n");
    await manifest();
    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.applications).toHaveLength(1);
    expect(body.data.invalidApplications).toBe(1);
    expect((await fixture.database.query("SELECT * FROM applications")).rows).toHaveLength(0);
  });

  it("rejects an ownership manifest symlink outside the application root", async () => {
    const { symlink } = await import("node:fs/promises");
    const external = await mkdtemp(path.join(os.tmpdir(), "fix22-cli-manifest-"));
    try {
      const data = JSON.stringify({ version: 1, ownerId: "cli-owner", files: { "data/applications.md": createHash("sha256").update(apps).digest("hex") } });
      await writeFile(path.join(external, "cli-import-manifest.json"), data);
      await rm(path.join(directory, "config"), { recursive: true, force: true });
      await symlink(external, path.join(directory, "config"), "junction");
      const response = await GET();
      expect(response.status).toBe(409);
      expect(await response.text()).not.toContain("Private CLI Co");
    } finally { await rm(external, { recursive: true, force: true }); }
  });
});
