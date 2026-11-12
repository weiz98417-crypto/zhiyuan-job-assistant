import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { buildCareerPositioningArtifact, type PositioningMessage } from "@/lib/agent/career-positioning-result";
import { stableContentHash } from "@/lib/agent/verified-action";

let database: PostgresFixture | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("lifecycle career positioning confirmation", () => {
  it("saves the user's arbitrary chosen role and exact project/constraint sources only after presentation and confirmation", async () => {
    vi.resetModules();
    database = await createPostgresFixture();
    const userId = "lifecycle-positioning-confirmation";
    await database.database.query("INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1, $1, 'fixture', '林澄', 'member', 'active')", [userId]);
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const { confirmCareerPositioning } = await import("@/lib/server/career-positioning-service");
    const { runProfileSop } = await import("@/lib/server/profile-sop-service");
    const messages: PositioningMessage[] = [
      { role: "user", itemId: "education-work", content: "我在江城学院读信息管理与信息系统本科。2022年7月到2026年8月在禾木服务公司做运营支持专员，不是管理岗。" },
      { role: "user", itemId: "two-projects", content: "我参与周报流程改进，开发同事负责系统上线。我负责的周报从5小时降到2小时，不是团队效率提高60%。我把80条历史工单整理成FAQ分类，没有响应时长改善数据。" },
      { role: "user", itemId: "constraints", content: "我希望杭州优先、宁波备选，正式全职，税前月薪底线18K、目标22K，排除外包派遣，不接受固定996。" },
      { role: "user", itemId: "chosen-role", content: "我选择业务分析作为主方向。" },
    ];
    const artifact = buildCareerPositioningArtifact(messages)!;
    const presented = { role: "assistant", content: [artifact.positioningSummary,
      ...artifact.sourceEvidence.map((source) => `${source.evidenceId} ${source.claim}`)].join("\n") };
    const conversationId = await repositories.sessions.create({ title: "林澄定位确认", messages: [
      { role: "user", itemId: "scene-start", content: "重新开始定位" },
      ...messages, presented, { role: "user", itemId: "explicit-confirmation", content: "确认保存" },
    ], agentState: { careerPositioningScene: { kind: "career_positioning_scene", version: 1,
      startAfterTurnId: "scene-start", startAfterContent: "重新开始定位", startAfterContentHash: stableContentHash("重新开始定位") } } }, userId);

    await expect(confirmCareerPositioning({ userId }, { artifact: { ...artifact,
      targetRoles: [{ role: "高级架构师", level: "高级" }] }, conversationId, confirmation: "确认保存" }))
      .rejects.toThrow(/来源不一致/);
    expect(await repositories.profiles.get(userId)).toBeUndefined();
    expect(await repositories.signals.query({}, userId)).toEqual([]);

    await expect(runProfileSop({ userId }, { action: "complete", conversationId }))
      .resolves.toMatchObject({ done: true, readBackVerified: true, role: "业务分析" });
    const saved = (await repositories.profiles.get(userId))!;
    const goals = JSON.parse(saved.goals_json!);
    expect(goals.targetRoles).toEqual([{ role: "业务分析", level: "待验证" }]);
    expect(goals.positioningSourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "goal:selected_role", claim: "用户选择的主方向：业务分析", sourceTurnId: "chosen-role" }),
      expect.objectContaining({ claim: "我把80条历史工单整理成FAQ分类", sourceTurnId: "two-projects" }),
      expect.objectContaining({ claim: "我负责的周报从5小时降到2小时", sourceTurnId: "two-projects" }),
      expect.objectContaining({ topic: "constraint:location", claim: "我希望杭州优先、宁波备选", sourceTurnId: "constraints" }),
      expect.objectContaining({ topic: "constraint:salary", claim: "税前月薪底线18K、目标22K", sourceTurnId: "constraints" }),
      expect.objectContaining({ topic: "constraint:employment", claim: "正式全职", sourceTurnId: "constraints" }),
      expect.objectContaining({ topic: "constraint:excluded_work", claim: "排除外包派遣", sourceTurnId: "constraints" }),
    ]));
    const claims = goals.positioningSourceEvidence.map((fact: { claim: string }) => fact.claim).join("\n");
    expect(claims).not.toContain("开发同事负责系统上线");
    expect(claims).toContain("没有响应时长改善数据");
    expect(goals.positioningSummary).not.toContain("个人技能和经历证据不足");
    await runProfileSop({ userId }, { action: "complete", conversationId });
    const signals = await repositories.signals.query({ source: "dingwei", signal_type: "role_preference" }, userId);
    expect(signals).toHaveLength(1);
    expect(JSON.parse(signals[0].content_json)).toMatchObject({ role: "业务分析", provenanceCategory: "hypothesis", status: "confirmed" });
    expect(signals[0].session_id).toBe(String(conversationId));
  });
});
