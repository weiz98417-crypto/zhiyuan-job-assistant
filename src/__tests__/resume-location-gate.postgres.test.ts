import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const USER_ID = "resume-location-gate-user";
let database: PostgresFixture | undefined;

afterEach(async () => {
  await database?.close();
  database = undefined;
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe("resume location preference gate", () => {
  it("rejects an unconfirmed remote-location claim and accepts an explicit confirmation", async () => {
    vi.resetModules();
    database = await createPostgresFixture();
    await database.database.query(
      "INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$2,$3,$4,'member','active')",
      [USER_ID, USER_ID, "fixture-hash", "Location Gate User"],
    );
    const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
    await repositories.profiles.upsert(USER_ID, "{}", "[]", JSON.stringify({ city: "杭州" }));

    const { createResumeDraft } = await import("@/lib/agent/tools/action/create-resume-draft");
    const sections = {
      summary: "林知遥 | 29 岁 | 杭州（本人确认可接受上海杨浦办公）\n6 年电商数据支持经验，熟练使用 Excel、SQL、PPT 完成取数、口径梳理与结论呈现。",
    };

    const rejected = await createResumeDraft.handler({ sections }, {
      principal: { userId: USER_ID },
      runId: "run-location-gate-rejected",
      allowlist: ["create_resume_draft"],
      latestUserInput: "当作冲刺机会，仍然投，不要改我的底线城市",
    });

    expect(rejected.success).toBe(false);
    expect(rejected.errorCategory).toBe("need_user_input");
    expect(rejected.error).toContain("上海杨浦");
    const drafts = await database.database.query("SELECT count(*)::int AS count FROM resume_drafts WHERE user_id=$1", [USER_ID]);
    expect(drafts.rows[0].count).toBe(0);

    const accepted = await createResumeDraft.handler({ sections }, {
      principal: { userId: USER_ID },
      runId: "run-location-gate-accepted",
      allowlist: ["create_resume_draft"],
      latestUserInput: "我确认可以接受上海杨浦办公，仍然以杭州为底线城市",
    });

    expect(accepted.success).toBe(true);
    const saved = await database.database.query("SELECT count(*)::int AS count FROM resume_drafts WHERE user_id=$1", [USER_ID]);
    expect(saved.rows[0].count).toBeGreaterThan(0);
  });
});
