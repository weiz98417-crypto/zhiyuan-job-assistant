import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
const jdText = "负责 AI 产品规划、用户研究、需求分析、方案设计和跨团队交付，要求有真实项目经验、数据分析能力及长期业务迭代经验。";
const longJdText = jdText.repeat(10);

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('jd-reuse','jd-reuse','fixture','JD','active')");
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

describe("JD evaluation reuse", () => {
  it("reuses the same JD row across evaluations of the same text", async () => {
    const { persistJDEvaluation } = await import("@/lib/server/jd-evaluation-persistence");
    const first = await persistJDEvaluation({ userId: "jd-reuse" }, {
      company: "云脉科技", role: "AI 产品经理", overallScore: 3.8, jdText: longJdText, forceReportNum: 1,
    });
    const second = await persistJDEvaluation({ userId: "jd-reuse" }, {
      company: "云脉科技", role: "AI 产品经理", overallScore: 4.0,
      jdText: `${longJdText}补充说明：团队规模 20 人，直接向产品负责人汇报。`,
      forceReportNum: 2,
    });

    expect(first.jdId).toBe(second.jdId);
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM jds")).rows[0].n).toBe(1);
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM reports")).rows[0].n).toBe(2);
    expect((await fixture.database.query("SELECT report_id FROM jds")).rows[0].report_id).toBe(2);

    const different = await persistJDEvaluation({ userId: "jd-reuse" }, {
      company: "云脉科技", role: "AI 产品经理", overallScore: 4.0,
      jdText: longJdText.replace("负责 AI 产品规划", "负责数据平台规划"),
      forceReportNum: 3,
    });
    expect(different.jdId).not.toBe(second.jdId);
    expect((await fixture.database.query("SELECT count(*)::int AS n FROM jds")).rows[0].n).toBe(2);
  });
});
