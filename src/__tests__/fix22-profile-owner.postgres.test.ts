import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const browser = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => browser.token ? { value: browser.token } : undefined }) }));

let fixture: PostgresFixture;
let directory: string;
let profile: typeof import("@/app/api/data/profile/route");
let dna: typeof import("@/app/api/profile/dna/route");
let memory: typeof import("@/app/api/memory/retrieve/route");
let auth: typeof import("@/lib/auth");
const source = "candidate:\n  full_name: Synthetic CLI Owner A\ntarget_roles:\n  primary:\n    - Private owner A role\n";
const snapshot = async () => (await fixture.database.query("SELECT user_id,data_json,goals_json,history_json FROM profiles ORDER BY user_id")).rows;
const request = (method: string, body: unknown) => new Request("http://localhost/api/data/profile", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sign = async (id = "owner-a") => { browser.token = await auth.signToken({ id, username: id, role: "member", tokenVersion: 0 }); };

beforeAll(async () => {
  vi.stubEnv("JWT_SECRET", "fix22-profile-synthetic-signing-secret-long-enough");
  vi.stubEnv("MEMORY_EMBEDDING_PROVIDER", "disabled");
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('owner-a','owner-a','synthetic','A','active'),('owner-b','owner-b','synthetic','B','active')");
  const { getDataRepositories } = await import("@/lib/data-repositories");
  await getDataRepositories().assertReady();
  auth = await import("@/lib/auth");
  profile = await import("@/app/api/data/profile/route");
  dna = await import("@/app/api/profile/dna/route");
  memory = await import("@/app/api/memory/retrieve/route");
  directory = await mkdtemp(path.join(os.tmpdir(), "fix22-profile-"));
  await mkdir(path.join(directory, "config"));
  await writeFile(path.join(directory, "config/profile.yml"), source);
  vi.spyOn(process, "cwd").mockReturnValue(directory);
});
beforeEach(async () => {
  await fixture.database.query("UPDATE users SET token_version=0,status='active'");
  await fixture.database.query("DELETE FROM profiles");
  await rm(path.join(directory, "config/cli-import-manifest.json"), { force: true });
  await sign();
});
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fixture?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("FIX22 real JWT profile and memory ownership at HTTP and PostgreSQL seams", () => {
  it("returns null without inventing a profile or claiming an unowned global CLI source", async () => {
    const response = await profile.GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: null });
    expect(await snapshot()).toEqual([]);
  });

  it("reads only the current account profile across A to B to A without mutations", async () => {
    await fixture.database.query("INSERT INTO profiles(user_id,data_json,goals_json) VALUES('owner-a',$1,$2),('owner-b',$3,$4)", [JSON.stringify({ fullName: "A private" }), JSON.stringify({ targetRoles: [{ role: "A role" }] }), JSON.stringify({ fullName: "B private" }), JSON.stringify({ targetRoles: [{ role: "B role" }] })]);
    const before = await snapshot();
    for (const id of ["owner-a", "owner-b", "owner-a"]) {
      await sign(id);
      const response = await profile.GET();
      expect(response.status).toBe(200);
      expect((await response.json()).data.data.fullName).toBe(id === "owner-a" ? "A private" : "B private");
    }
    expect(await snapshot()).toEqual(before);
  });

  it("refuses global DNA without ownership proof and never returns source bytes", async () => {
    const response = await dna.GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { summary: "" } });
    expect(await snapshot()).toEqual([]);
  });

  it("preserves goals and profile fields together in a single authenticated update", async () => {
    const response = await profile.PATCH(request("PATCH", { data: { fullName: "A candidate" }, goals: { targetRoles: [{ role: "A role" }] }, source: "user" }));
    expect(response.status).toBe(200);
    const readback = await profile.GET();
    expect((await readback.json()).data).toMatchObject({ data: { fullName: "A candidate", source: "user" }, goals: { targetRoles: [{ role: "A role" }], source: "user" } });
    expect(await snapshot()).toHaveLength(1);
    expect((await snapshot())[0].user_id).toBe("owner-a");
  });

  it("keeps unowned and foreign CLI material out of actual Agent get_profile output", async () => {
    const { getProfile } = await import("@/lib/agent/tools/query/get-profile");
    const invoke = (userId: string) => getProfile.handler({}, { principal: { userId }, runId: "fix22-owner-proof", allowlist: ["get_profile"] });
    const unowned = await invoke("owner-a");
    expect(unowned.success).toBe(true);
    expect(JSON.stringify(unowned)).not.toContain("Private owner A role");
    await writeFile(path.join(directory, "config/cli-import-manifest.json"), JSON.stringify({ version: 1, ownerId: "owner-a", files: { "config/profile.yml": createHash("sha256").update(source).digest("hex") } }));
    const owned = await invoke("owner-a");
    expect(owned.success).toBe(true);
    expect(owned.uiPayload?.dnaSummary).toBe("");
    const foreign = await invoke("owner-b");
    expect(foreign.success).toBe(true);
    expect(JSON.stringify(foreign)).not.toContain("Private owner A role");
    expect(await snapshot()).toEqual([]);
  });

  it("reads DNA only from the owner's PostgreSQL profile even when global files have a manifest", async () => {
    await writeFile(path.join(directory, "config/cli-import-manifest.json"), JSON.stringify({ version: 1, ownerId: "owner-a", files: { "config/profile.yml": createHash("sha256").update(source).digest("hex") } }));
    await fixture.database.query("INSERT INTO profiles(user_id,data_json,goals_json) VALUES('owner-a',$1,$2)", [JSON.stringify({ fullName: "PostgreSQL owner A" }), JSON.stringify({ targetRoles: [{ role: "Verified PG role" }] })]);
    const response = await dna.GET();
    expect(response.status).toBe(200);
    expect((await response.json()).data.summary).toContain("Verified PG role");
    await sign("owner-b");
    const denied = await dna.GET();
    expect(denied.status).toBe(200);
    expect(await denied.text()).not.toContain("Private owner A role");
    await sign();
    await writeFile(path.join(directory, "config/profile.yml"), source + "changed: private\n");
    const unchanged = await dna.GET();
    expect(unchanged.status).toBe(200);
    expect((await unchanged.json()).data.summary).toContain("Verified PG role");
    await writeFile(path.join(directory, "config/profile.yml"), source);
    expect(await snapshot()).toHaveLength(1);
  });

  it.each(["revoked", "inactive", "missing"])("rejects a %s real JWT on profile reads, writes, DNA and retrieval without mutations", async state => {
    if (state === "revoked") await fixture.database.query("UPDATE users SET token_version=1 WHERE id='owner-a'");
    if (state === "inactive") await fixture.database.query("UPDATE users SET status='pending' WHERE id='owner-a'");
    if (state === "missing") await sign("missing-user");
    const before = await snapshot();
    const responses = [await profile.GET(), await profile.PUT(request("PUT", { data: { fullName: "must not save" } })), await profile.PATCH(request("PATCH", { goals: { targetRoles: [] } })), await profile.DELETE(), await dna.GET(), await memory.POST(request("POST", { query: "private" }))];
    expect(responses.map(response => response.status)).toEqual([401, 401, 401, 401, 401, 401]);
    expect(await snapshot()).toEqual(before);
  });

  it("revokes old cookies on legacy report read routes that depend on getCurrentUser", async () => {
    const reports = await import("@/app/api/data/reports/route");
    const { getCurrentUser } = await import("@/lib/auth");
    expect((await reports.GET()).status).toBe(200);
    await fixture.database.query("UPDATE users SET token_version=1 WHERE id='owner-a'");
    await expect(getCurrentUser()).rejects.toThrow("Token has been revoked");
    const response = await reports.GET();
    expect(response.status).toBe(401);
    expect(await snapshot()).toEqual([]);
  });

  it.each([null, [], { goals: [] }, { data: "invalid" }, { lockedFields: { salary: 42 } }, { lockedFields: { salary: {} } }])("rejects malformed profile writes without partial persistence: %j", async body => {
    const before = await snapshot();
    expect((await profile.PUT(request("PUT", body))).status).toBe(400);
    expect((await profile.PATCH(request("PATCH", body))).status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });
});
