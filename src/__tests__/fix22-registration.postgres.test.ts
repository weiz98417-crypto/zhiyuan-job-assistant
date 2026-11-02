import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
let register: typeof import("@/app/api/auth/register/route").POST;
const password = "Synthetic#7Wq-plain-test-only";
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES('fixture-admin','fixture-admin','synthetic','Fixture admin','superadmin','active')");
  register = (await import("@/app/api/auth/register/route")).POST;
});
afterAll(async () => { await fixture?.close(); });
function request(body: unknown) {
  return new NextRequest("http://localhost/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}
function valid() { return { username: "user" + randomUUID().replaceAll("-", "").slice(0, 12), password, displayName: "求职者" }; }
const snapshot = async () => (await fixture.database.query("SELECT id,username,password_hash,display_name,role,status FROM users ORDER BY id")).rows;

describe("FIX-22 registration HTTP validation with independent PostgreSQL proof", () => {
  it("rejects whitespace-only display names before creating a user", async () => {
    const stable = await snapshot();
    const response = await register(request({ ...valid(), displayName: " \t\n\u3000\u00a0 " }));
    expect(response.status).toBe(400);
    expect(await snapshot()).toEqual(stable);
  });

  it.each([null, [], "invalid", { displayName: ["姓名"] }, { displayName: { label: "姓名" } }, { displayName: 42 }, { password: { value: password } }, { username: ["newmember"] }, { email: ["person@example.test"] }])("rejects malformed registration input %j with no user mutation", async patch => {
    const stable = await snapshot();
    const body = patch && typeof patch === "object" && !Array.isArray(patch) ? { ...valid(), ...patch } : patch;
    const response = await register(request(body));
    expect(response.status).toBe(400);
    expect(await snapshot()).toEqual(stable);
  });

  it.each(["\u200b\u200e\ufe0f", "x".repeat(65), "姓名\u0000中间", "bad\nname", "bad\ud800name"])("rejects invisible, unsafe or oversized display names without creating a user", async displayName => {
    const stable = await snapshot();
    expect((await register(request({ ...valid(), displayName }))).status).toBe(400);
    expect(await snapshot()).toEqual(stable);
  });

  it.each(["求职者·张三", "Élodie O’Connor", "👩‍💻 求职", "字".repeat(64), "😀".repeat(64)])("preserves a valid Unicode display name and verifies persisted credentials", async displayName => {
    const input = { ...valid(), displayName: ` \u3000${displayName}\u00a0 ` };
    const response = await register(request(input));
    expect(response.status).toBe(200);
    const saved = (await fixture.database.query("SELECT display_name,password_hash,role,status FROM users WHERE username=$1", [input.username])).rows;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ display_name: displayName, role: "member", status: "pending" });
    const { comparePassword } = await import("@/lib/auth");
    expect(await comparePassword(password, saved[0].password_hash)).toBe(true);
    expect(saved[0].password_hash).not.toBe(password);
  });
});
