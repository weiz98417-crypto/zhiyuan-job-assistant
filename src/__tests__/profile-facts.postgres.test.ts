import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const USER_ID = "profile-facts-user";

const TURNS = [
  "我 29 岁，在杭州，做电商数据 6 年，本科市场营销，2020 年毕业。",
  "Excel 透视表我每天用，独立做；SQL 多表关联和窗口函数每天写；Power BI 只做过一个练习 demo；Python 完全没学过。",
  "薪资底线 14K 月薪，税前；只在杭州；必须全职；不接受 996、大小周和外包派遣，也不接受纯取数岗位。",
  "双 11 复盘是我牵头，跑数调度是 IT 同事部署的。我喜欢分析业务为什么变化。",
  "更正一下：SQL 我写得很熟练，多表关联和窗口函数都没问题。",
];

let database: PostgresFixture | undefined;

async function harness(turns: string[] = TURNS) {
  vi.resetModules();
  database = await createPostgresFixture();
  await database.database.query(
    "INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$2,$3,$4,'member','active')",
    [USER_ID, USER_ID, "fixture-hash", "Profile Facts User"],
  );
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  const service = await import("@/lib/server/profile-fact-service");
  const conversationId = await repositories.sessions.create({
    title: "定位",
    messages: turns.map((content, index) => ({
      role: "user", content, itemId: `turn-${index + 1}`, timestamp: new Date().toISOString(),
    })),
  } as never, USER_ID);
  return { repositories, service, conversationId: Number(conversationId) };
}

const skills = [
  { kind: "skill", sourceQuote: "SQL 多表关联和窗口函数每天写", sourceTurnId: "turn-2", detail: { name: "SQL", level: "practiced" } },
  { kind: "skill", sourceQuote: "Power BI 只做过一个练习 demo", sourceTurnId: "turn-2", detail: { name: "Power BI", level: "aware" } },
  { kind: "skill", sourceQuote: "Python 完全没学过", sourceTurnId: "turn-2", detail: { name: "Python", level: "none" } },
];
const constraints = [
  { kind: "constraint", sourceQuote: TURNS[2], sourceTurnId: "turn-3", detail: { field: "city", value: "杭州" } },
  { kind: "constraint", sourceQuote: TURNS[2], sourceTurnId: "turn-3", detail: { field: "salary_min", value: 14000, period: "month" } },
  { kind: "constraint", sourceQuote: TURNS[2], sourceTurnId: "turn-3", detail: { field: "employment_type", value: "全职" } },
  { kind: "constraint", sourceQuote: TURNS[2], sourceTurnId: "turn-3", detail: { field: "deal_breaker", value: "996" } },
];

afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("profile fact ledger", () => {
  it("records session facts without writing the profile", async () => {
    const { repositories, service, conversationId } = await harness();
    const result = await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: skills as never[], scope: "session",
    });
    expect(result.draft.facts).toHaveLength(3);
    expect(result.profileWritten).toBe(false);
    expect(await repositories.profiles.get(USER_ID)).toBeUndefined();
  });

  it("retracts a deal-breaker with an incomplete key and can record it again later (N-04)", async () => {
    const turns = [...TURNS.slice(0, 3), "撤回误记的排除项「996」，其他底线不变。"];
    const { repositories, service, conversationId } = await harness(turns);

    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: constraints as never[], scope: "profile",
    });
    let goals = JSON.parse((await repositories.profiles.get(USER_ID))!.goals_json);
    expect(goals.dealBreakers).toContain("996");

    const retracted = await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [], retractKeys: ["constraint:996"], scope: "profile",
    });
    expect(retracted.retracted).toEqual(["constraint:deal_breaker:996"]);
    goals = JSON.parse((await repositories.profiles.get(USER_ID))!.goals_json);
    expect(goals.dealBreakers).not.toContain("996");
  });

  it("writes skills, constraints and provenance to the profile on explicit save", async () => {
    const { repositories, service, conversationId } = await harness();
    const result = await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [...skills, ...constraints] as never[], scope: "profile",
    });
    expect(result.profileWritten).toBe(true);
    const profile = await repositories.profiles.get(USER_ID);
    const data = JSON.parse(profile!.data_json);
    const goals = JSON.parse(profile!.goals_json);
    const byName = new Map(data.skills.map((skill: { name: string }) => [skill.name, skill]));
    expect(byName.get("SQL")).toMatchObject({ proficiency: 70, source: "manual" });
    expect(byName.get("Power BI")).toMatchObject({ proficiency: 40, source: "manual" });
    expect(byName.get("Python")).toMatchObject({ proficiency: 0, source: "manual" });
    expect(data.preferences.city).toBe("杭州");
    expect(data.preferences.salaryTarget.min).toBe(14000);
    expect(data.preferences.employmentType).toBe("全职");
    expect(goals.dealBreakers).toContain("996");
    const facts = await database!.database.query(
      "SELECT predicate, object_json, invalid_at FROM memory_facts WHERE user_id=$1 ORDER BY id", [USER_ID],
    );
    expect(facts.rows.some((row) => row.predicate === "skill:sql" && row.invalid_at === null)).toBe(true);
    expect(facts.rows.some((row) => row.predicate === "constraint:salary_min" && JSON.parse(row.object_json).detail.value === 14000)).toBe(true);
  });

  it("merges new constraints into the existing profile instead of overwriting it", async () => {
    const { repositories, service, conversationId } = await harness();
    await repositories.profiles.upsert(USER_ID,
      JSON.stringify({ skills: [{ name: "SQL", proficiency: 70, source: "manual" }],
        preferences: { city: "上海", salaryTarget: { min: 12000, max: 20000 } } }),
      JSON.stringify([{ timestamp: "2026-01-01T00:00:00Z", event: "旧记录", changes: [] }]),
      JSON.stringify({ dealBreakers: ["通勤超过 1 小时"] }));

    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: constraints as never[], scope: "profile",
    });

    const profile = await repositories.profiles.get(USER_ID);
    const data = JSON.parse(profile!.data_json);
    const goals = JSON.parse(profile!.goals_json);
    expect(data.skills).toEqual([expect.objectContaining({ name: "SQL" })]);
    expect(data.preferences).toMatchObject({ city: "杭州", salaryTarget: { min: 14000, max: 20000 } });
    expect(goals.dealBreakers).toEqual(expect.arrayContaining(["通勤超过 1 小时", "996"]));
    expect(JSON.parse(profile!.history_json)).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "旧记录" }),
    ]));
  });

  it("clamps an overstated level to the user's own quote", async () => {
    const { service, conversationId } = await harness();
    const result = await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId,
      facts: [{ kind: "skill", sourceQuote: "Python 完全没学过", detail: { name: "Python", level: "learning" } }] as never[],
      scope: "session",
    });
    expect(result.facts[0]?.level).toBe("none");
  });

  it("supersedes the old fact and keeps the profile in sync on correction", async () => {
    const { repositories, service, conversationId } = await harness();
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [skills[0]] as never[], scope: "profile",
    });
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId,
      facts: [{ kind: "skill", sourceQuote: "SQL 我写得很熟练，多表关联和窗口函数都没问题", sourceTurnId: "turn-5", detail: { name: "SQL", level: "proficient" } }] as never[],
      scope: "profile",
    });
    const data = JSON.parse((await repositories.profiles.get(USER_ID))!.data_json);
    expect(data.skills.find((skill: { name: string }) => skill.name === "SQL")?.proficiency).toBe(90);
    const open = await database!.database.query(
      "SELECT canonical_text FROM memory_facts WHERE user_id=$1 AND predicate='skill:sql' AND invalid_at IS NULL", [USER_ID],
    );
    expect(open.rowCount).toBe(1);
    expect(open.rows[0].canonical_text).toContain("熟练");
    const invalidated = await database!.database.query(
      "SELECT count(*)::int AS count FROM memory_facts WHERE user_id=$1 AND predicate='skill:sql' AND invalid_at IS NOT NULL", [USER_ID],
    );
    expect(invalidated.rows[0].count).toBe(1);
  });

  it("retracts long-term facts by kind and invalidates the ledger", async () => {
    const { repositories, service, conversationId } = await harness();
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [...skills, ...constraints] as never[], scope: "profile",
    });
    const before = JSON.parse((await repositories.profiles.get(USER_ID))!.data_json);
    expect(before.skills.some((skill: { name: string }) => skill.name === "SQL")).toBe(true);
    const result = await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [], scope: "profile", retractKinds: ["skill"],
    });
    expect(result.retracted).toEqual(expect.arrayContaining(["skill:sql", "skill:python"]));
    const after = JSON.parse((await repositories.profiles.get(USER_ID))!.data_json);
    expect(after.skills.some((skill: { name: string }) => skill.name === "SQL")).toBe(false);
    const goals = JSON.parse((await repositories.profiles.get(USER_ID))!.goals_json);
    expect(goals.city).toBe("杭州");
    const invalid = await database!.database.query(
      "SELECT count(*)::int AS count FROM memory_facts WHERE user_id=$1 AND predicate LIKE 'skill:%' AND invalid_at IS NOT NULL", [USER_ID],
    );
    expect(invalid.rows[0].count).toBeGreaterThan(0);
  });

  it("removes retracted skills and their positioning evidence while keeping the direction", async () => {
    const { repositories, service, conversationId } = await harness();
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [...skills, ...constraints] as never[], scope: "profile",
    });
    const { preview } = await service.savePositioningPreview({ userId: USER_ID }, {
      conversationId,
      direction: {
        summary: "电商业务分析，靠判断和口径吃饭。",
        targetRoles: [{ role: "业务分析", level: "待验证", factRefs: [
          { key: "skill:sql", sourceQuote: "SQL 多表关联和窗口函数每天写" },
          { key: "constraint:city", sourceQuote: TURNS[2] },
          { key: "constraint:salary_min", sourceQuote: TURNS[2] },
        ] }],
        alternatives: [], excluded: [], unknowns: [], nextActions: ["写复盘文档"],
      },
    });
    await service.commitPositioning({ userId: USER_ID }, { conversationId, draftHash: preview.hash });
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [], scope: "profile", retractKinds: ["skill"],
    });
    const data = JSON.parse((await repositories.profiles.get(USER_ID))!.data_json);
    expect(data.skills).toEqual([]);
    const goals = JSON.parse((await repositories.profiles.get(USER_ID))!.goals_json);
    expect(goals.targetRoles).toEqual([{ role: "业务分析", level: "待验证" }]);
    expect(goals.positioningSourceEvidence.some((item: { topic?: string }) => item.topic === "skill:sql")).toBe(false);
    expect(goals.positioningSourceEvidence).toHaveLength(2);
    expect(goals.positioningFacts).toHaveLength(2);
  });

  it("previews and commits positioning with source evidence, idempotently", async () => {
    const { repositories, service, conversationId } = await harness();
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [...skills, ...constraints] as never[], scope: "session",
    });
    const { preview } = await service.savePositioningPreview({ userId: USER_ID }, {
      conversationId,
      direction: {
        summary: "品牌电商业务分析，靠判断和口径吃饭。",
        targetRoles: [
          { role: "业务分析", level: "待验证", factRefs: [
            { key: "skill:sql", sourceQuote: "SQL 多表关联和窗口函数每天写" },
            { key: "constraint:city", sourceQuote: TURNS[2] },
          ] },
        ],
        alternatives: [{ role: "经营分析", reason: "财务口径需要补", factRefs: [{ key: "skill:power bi", sourceQuote: "Power BI 只做过一个练习 demo" }] }],
        excluded: [{ role: "纯取数", reason: "用户明确排除", factRefs: [{ key: "constraint:deal_breaker:996", sourceQuote: TURNS[2] }] }],
        unknowns: ["杭州经营分析岗对财务背景的要求"],
        nextActions: ["第 1-4 周写复盘文档", "第 5-9 周投递与模拟面试"],
      },
    });
    expect(preview.hash).toBeTruthy();
    const committed = await service.commitPositioning({ userId: USER_ID }, { conversationId, draftHash: preview.hash });
    expect(committed.readBackVerified).toBe(true);
    const profile = await repositories.profiles.get(USER_ID);
    const goals = JSON.parse(profile!.goals_json);
    expect(goals.targetRoles).toEqual([{ role: "业务分析", level: "待验证" }]);
    expect(goals.positioningSummary).toContain("业务分析");
    expect(goals.positioningSourceEvidence.length).toBeGreaterThanOrEqual(3);
    expect(goals.positioningSourceEvidence.every((item: { sourceQuote?: string }) => Boolean(item.sourceQuote))).toBe(true);
    const again = await service.commitPositioning({ userId: USER_ID }, { conversationId, draftHash: preview.hash });
    expect(again.factIds).toEqual([]);
    const history = JSON.parse((await repositories.profiles.get(USER_ID))!.history_json);
    expect(history.filter((entry: { event: string }) => entry.event === "阶段性职业定位假设")).toHaveLength(1);
  });

  it("resolves a positioning ref by a unique key alone or by a longer normalized quote", async () => {
    const { service, conversationId } = await harness();
    await service.recordProfileFacts({ userId: USER_ID }, {
      conversationId, facts: [...skills, ...constraints] as never[], scope: "session",
    });
    const { preview } = await service.savePositioningPreview({ userId: USER_ID }, {
      conversationId,
      direction: {
        summary: "先用 SQL 和城市事实收敛方向。",
        targetRoles: [{
          role: "业务分析",
          level: "待验证",
          factRefs: [
            { key: "skill:sql", sourceQuote: "SQL" },
            { key: "constraint:city", sourceQuote: "薪资底线 14K 月薪，税前；只在杭州；必须全职；不接受 996、大小周和外包派遣" },
            { key: "constraint:salary_min", sourceQuote: "14K" },
          ],
        }],
        alternatives: [],
        excluded: [],
        unknowns: [],
        nextActions: [],
      },
    });
    expect(preview.targetRoles[0].role).toBe("业务分析");
    expect(preview.factIds.length).toBeGreaterThanOrEqual(2);
  });

  it("refuses to commit a draft that was never previewed", async () => {
    const { service, conversationId } = await harness();
    await expect(service.commitPositioning({ userId: USER_ID }, { conversationId, draftHash: "missing" }))
      .rejects.toThrow(/定位草稿不存在或已变更/);
  });
});
