import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const execute = promisify(execFile);
let fixture: PostgresFixture | undefined;
afterEach(async () => { await fixture?.close(); fixture = undefined; });

function createAdmin(driver = "postgres") {
  return execute(process.execPath, ["scripts/create-admin.mjs", "fixture-admin", "synthetic-admin-password", "Fixture Admin"], {
    env: { ...process.env, DB_DRIVER: driver }, timeout: 10_000,
  });
}

describe("PostgreSQL administrator initialization", () => {
  it("creates the first superadmin without claiming unowned historical data", async () => {
    fixture = await createPostgresFixture();
    await fixture.database.query("INSERT INTO applications(company,role) VALUES ('Historical Co','PM')");
    await createAdmin();
    const users = await fixture.database.query("SELECT username,role,status,password_hash FROM users");
    expect(users.rows).toEqual([expect.objectContaining({ username: "fixture-admin", role: "superadmin", status: "active" })]);
    expect(users.rows[0].password_hash).not.toContain("synthetic-admin-password");
    expect((await fixture.database.query("SELECT user_id FROM applications")).rows).toEqual([{ user_id: null }]);
  });

  it("refuses initialization when a privileged account already exists", async () => {
    fixture = await createPostgresFixture();
    await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,role,status) VALUES ('existing','existing','synthetic','Existing','admin','pending')");
    await expect(createAdmin()).rejects.toThrow("privileged account already exists");
    expect((await fixture.database.query("SELECT username,role,status FROM users")).rows).toEqual([{ username: "existing", role: "admin", status: "pending" }]);
  });

  it("rejects a removed driver before writing a user", async () => {
    fixture = await createPostgresFixture();
    await expect(createAdmin("sqlite")).rejects.toThrow("Only PostgreSQL is supported");
    expect((await fixture.database.query("SELECT count(*) AS count FROM users")).rows[0].count).toBe(0);
  });
});
