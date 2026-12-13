import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const OWNER = "jd-delete-owner";
const OTHER = "jd-delete-other";
let database: PostgresFixture | undefined;

afterEach(async () => {
  await database?.close();
  database = undefined;
  vi.resetModules();
  vi.unstubAllEnvs();
});

async function setup() {
  vi.resetModules();
  database = await createPostgresFixture();
  for (const id of [OWNER, OTHER]) {
    await database.database.query(
      "INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$2,$3,$4,'member','active')",
      [id, id, "fixture-hash", id],
    );
  }
  const jd = await database.database.query(
    "INSERT INTO jds (user_id, company, role, body) VALUES ($1,$2,$3,$4) RETURNING id",
    [OWNER, "Acme", "AI 产品经理", "负责 AI 产品的规划与交付，要求三年以上经验。"],
  );
  const jdId = jd.rows[0].id as number;
  for (const id of [OWNER, OTHER]) {
    await database.database.query("INSERT INTO scan_queue (id, user_id) VALUES ($1,$2)", [`scan-${id}`, id]);
    await database.database.query(
      "INSERT INTO scan_jobs (scan_id, user_id, jd_id, company, title, url, status, dedup_key) VALUES ($1,$2,$3,$4,$5,$6,'saved',$7)",
      [`scan-${id}`, id, jdId, "Acme", "AI 产品经理", "https://example.com/jd/1", `dedup-${id}`],
    );
  }
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  return { repositories, jdId };
}

const links = async (jdId: number) =>
  (await database!.database.query(
    "SELECT user_id, jd_id, status FROM scan_jobs WHERE jd_id = $1 ORDER BY user_id",
    [jdId],
  )).rows;

describe("JD delete ownership", () => {
  // 回归：旧实现先解开所有用户扫描记录与该 JD 的关联，再判断是不是本人的 JD。
  it("leaves every scan record untouched when the caller does not own the JD", async () => {
    const { repositories, jdId } = await setup();

    const deleted = await repositories.jds.delete(jdId, OTHER);

    expect(deleted).toBe(0);
    expect((await links(jdId)).map((row) => row.user_id).sort()).toEqual([OTHER, OWNER]);
    expect((await database!.database.query("SELECT count(*)::int AS count FROM jds WHERE id=$1", [jdId])).rows[0].count).toBe(1);
  });

  it("refuses to delete a JD that another user's scan record still references", async () => {
    const { repositories, jdId } = await setup();

    const deleted = await repositories.jds.delete(jdId, OWNER);

    expect(deleted).toBe(0);
    expect((await links(jdId)).map((row) => row.status)).toEqual(["saved", "saved"]);
  });

  it("unlinks only the caller's scan records and deletes the JD when nobody else references it", async () => {
    const { repositories, jdId } = await setup();
    await database!.database.query("UPDATE scan_jobs SET jd_id = NULL WHERE user_id = $1", [OTHER]);

    const deleted = await repositories.jds.delete(jdId, OWNER);

    expect(deleted).toBe(1);
    expect(await links(jdId)).toEqual([]);
    expect((await database!.database.query("SELECT jd_id, status FROM scan_jobs WHERE user_id = $1", [OWNER])).rows[0])
      .toEqual({ jd_id: null, status: "viewed" });
    expect((await database!.database.query("SELECT count(*)::int AS count FROM jds WHERE id=$1", [jdId])).rows[0].count).toBe(0);
  });
});
