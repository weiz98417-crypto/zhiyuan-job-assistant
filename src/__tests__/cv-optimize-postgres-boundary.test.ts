import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture | undefined;
afterEach(async () => { await fixture?.close(); fixture = undefined; });

function source(file: string): string {
  return fs.readFileSync(path.join(process.cwd(), file), "utf8");
}

describe("CV optimization database boundary", () => {
  it("keeps judge-engine pure so PostgreSQL runtime does not touch SQLite getDb", () => {
    const judgeEngine = source("src/lib/judge-engine.ts");
    const optimizeService = source("src/lib/server/resume-optimization-service.ts");

    expect(judgeEngine).not.toContain("@/lib/server-db");
    expect(judgeEngine).not.toContain("getReferenceResume(");
    expect(judgeEngine).not.toContain("getRecentPreferences(");

    expect(optimizeService).toContain("getDataRepositories");
    expect(optimizeService).toContain("referenceResumes.get");
    expect(optimizeService).toContain("preferences.listRecent");
    expect(optimizeService).toContain("referenceResumes: explicitReferences");
    expect(optimizeService).toContain("preferences");
  });

  it("reads recent optimization preferences only for the current owner on PostgreSQL", async () => {
    fixture = await createPostgresFixture();
    await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name) VALUES ('owner-a','owner-a','synthetic','A'), ('owner-b','owner-b','synthetic','B')");
    await fixture.database.query(`
      INSERT INTO optimization_preferences(user_id,section_id,variant_type,action,created_at) VALUES
      ('owner-a','old','concise','accept','2026-10-01'),
      ('owner-a','new','concise','accept','2026-10-02'),
      ('owner-b','private','concise','reject','2026-10-03'),
      (NULL,'unowned','concise','reject','2026-10-04')
    `);
    const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    expect((await repositories.preferences.listRecent("owner-a", 1)).map((row) => row.section_id)).toEqual(["new"]);
    expect((await repositories.preferences.listRecent("owner-a")).map((row) => row.section_id)).toEqual(["new", "old"]);
    expect((await repositories.preferences.listRecent("owner-b")).map((row) => row.section_id)).toEqual(["private"]);
  });
});
