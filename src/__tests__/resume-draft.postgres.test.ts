import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const USER_ID = "zero-start-draft-user";

let database: PostgresFixture | undefined;

async function harness() {
  vi.resetModules();
  database = await createPostgresFixture();
  await database.database.query(
    "INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES ($1,$2,$3,$4,'member','active')",
    [USER_ID, USER_ID, "fixture-hash", "Zero Start User"],
  );
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  const service = await import("@/lib/server/resume-draft-service");
  const { readFile } = await import("@/lib/agent/tools/query/read-file");
  return { repositories, service, readFile };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await database?.close();
  database = undefined;
  vi.unstubAllEnvs();
  vi.resetModules();
});

const INITIAL_SECTIONS = {
  summary: "林晓 | 杭州 | 13800000000 | linxiao.test@example.com\n6 年电商业务数据分析经验，聚焦经营周报、专题复盘与指标口径治理。",
  experience: "云帆电商｜数据部｜业务数据分析（汇报对象：运营总监）\n- 负责全品类约 20 名运营的经营周报与专题分析，周报制作时间从 5 小时降至 2 小时（降幅 60%）。\n- 主导双 11 复盘分析框架与结论输出（具体业绩数字待补）。\n\n橙海电商｜数据部｜数据分析（汇报对象：数据主管）\n- 支持 3 个品类约 8 名运营的品类日报与活动周报。\n- 推动统一 GMV 等核心指标口径，形成指标字典。",
  education: "浙江工商大学｜市场营销｜本科｜2016.09 - 2020.06",
  skills: "Excel 透视表（独立熟练）、SQL 多表关联与窗口函数（熟练）、PPT 汇报（熟练）、Power BI（了解/做过练习 demo）",
};

describe("zero-start resume draft persistence and commit (postgres)", () => {
  it("persists a recoverable base CV draft without activating a formal CV, and read_file recovers it clearly marked as draft", async () => {
    const { repositories, service, readFile } = await harness();

    const created = await service.createResumeDraftForUser({ userId: USER_ID }, {
      title: "林晓-通用基础简历草稿",
      sections: INITIAL_SECTIONS,
      requestKey: "lf17-first-draft",
    });

    expect(created.readBackVerified).toBe(true);
    expect(created.artifactId).toMatch(/^draft_base_cv_/);
    expect(created.drafts.map((item) => item.sectionId)).toEqual(["summary", "experience", "education", "skills"]);
    expect(created.contentHash).toBeTruthy();

    // Formal CV must remain empty until user approves commit
    expect(await repositories.cv.get(USER_ID)).toBeUndefined();
    expect(await repositories.resumeDocuments.getActive(USER_ID)).toBeUndefined();

    // Independent read-back from repository
    const latest = await repositories.resumeDrafts.listLatestByUser(USER_ID, { status: "draft" });
    expect(latest.length).toBe(4);
    expect(latest[0]?.artifact_id).toBe(created.artifactId);

    // read_file("我的简历") recovers the draft without pretending it is a formal CV
    const readResult = await readFile.handler(
      { path: "我的简历" },
      { principal: { userId: USER_ID }, runId: "run-read", allowlist: ["read_file"] },
    );
    expect(readResult.success).toBe(true);
    expect(readResult.llmSummary).toContain("未批准");
    expect(readResult.llmSummary).toContain(created.artifactId);
    expect(readResult.llmSummary).toContain("林晓");
    expect(readResult.llmSummary).toContain("浙江工商大学");
  });

  it("revises only targeted sections when baseArtifactId is provided and returns per-section diff", async () => {
    const { service } = await harness();

    const first = await service.createResumeDraftForUser({ userId: USER_ID }, {
      sections: INITIAL_SECTIONS,
      requestKey: "lf17-v1",
    });

    const revised = await service.createResumeDraftForUser({ userId: USER_ID }, {
      baseArtifactId: first.artifactId,
      sections: {
        education: "浙江工商大学｜市场营销｜全日制本科｜2016.09 - 2020.06",
      },
      requestKey: "lf19-v2",
    });

    expect(revised.readBackVerified).toBe(true);
    expect(revised.artifactId).not.toBe(first.artifactId);
    const bySection = Object.fromEntries(revised.drafts.map((item) => [item.sectionId, item.content]));
    expect(bySection.education).toContain("全日制本科");
    expect(bySection.experience).toBe(INITIAL_SECTIONS.experience);
    expect(bySection.summary).toBe(INITIAL_SECTIONS.summary);
    expect(bySection.skills).toBe(INITIAL_SECTIONS.skills);
    expect(revised.diffs).toEqual([
      expect.objectContaining({
        sectionId: "education",
        previousContent: INITIAL_SECTIONS.education,
        nextContent: "浙江工商大学｜市场营销｜全日制本科｜2016.09 - 2020.06",
      }),
    ]);
  });

  it("freezes and commits an approved draft into formal CV with read-back verification and idempotent reconcile", async () => {
    const { repositories, service } = await harness();

    const created = await service.createResumeDraftForUser({ userId: USER_ID }, {
      title: "林晓-基础简历",
      sections: INITIAL_SECTIONS,
      requestKey: "lf17-commit-draft",
    });

    const frozen = await service.freezeResumeDraftCommitForUser({ userId: USER_ID }, {
      artifactId: created.artifactId,
      label: "基础简历",
    });
    expect(frozen.artifactId).toBe(created.artifactId);
    expect(frozen.contentHash).toBe(created.contentHash);

    const committed = await service.commitResumeDraftForUser({ userId: USER_ID }, frozen);
    expect(committed.readBackVerified).toBe(true);
    expect(committed.versionId).toBe("v1");
    expect(committed.contentHash).toBe(created.contentHash);

    // Formal CV and canonical resume document are persisted and match
    const cvRow = await repositories.cv.get(USER_ID);
    expect(cvRow).toBeDefined();
    const cvData = JSON.parse(cvRow!.data_json) as { activeVersion: string; versions: Record<string, { sections: Array<{ id: string; content: string }> }> };
    expect(cvData.activeVersion).toBe("v1");
    const sections = Object.fromEntries(cvData.versions.v1.sections.map((s) => [s.id, s.content]));
    expect(sections.summary).toBe(INITIAL_SECTIONS.summary);
    expect(sections.experience).toBe(INITIAL_SECTIONS.experience);
    expect(sections.education).toBe(INITIAL_SECTIONS.education);
    expect(sections.skills).toBe(INITIAL_SECTIONS.skills);

    const activeDoc = await repositories.resumeDocuments.getActive(USER_ID);
    expect(activeDoc).toBeDefined();
    expect(activeDoc?.version_id).toBe("v1");

    // Draft rows are marked applied
    const draftsAfter = await repositories.resumeDrafts.listByArtifact(created.artifactId, USER_ID);
    expect(draftsAfter.every((row) => row.status === "applied")).toBe(true);

    // Reconcile and repeat commit are idempotent
    const reconciled = await service.reconcileResumeDraftCommitForUser({ userId: USER_ID }, created.artifactId);
    expect(reconciled.state).toBe("verified");

    const repeated = await service.commitResumeDraftForUser({ userId: USER_ID }, frozen);
    expect(repeated.readBackVerified).toBe(true);
    expect(repeated.versionId).toBe("v1");
  });
});
