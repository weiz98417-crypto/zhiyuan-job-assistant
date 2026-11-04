import { describe, expect, it } from "vitest";
import { buildCareerPositioningArtifact, type PositioningMessage } from "@/lib/agent/career-positioning-result";

const lifecycleBackground: PositioningMessage[] = [
  { role: "user", itemId: "background", content: "我叫林澄，26岁。2018年9月到2022年6月在江城学院读信息管理与信息系统本科。2022年7月到2026年8月在禾木服务公司的电商商家服务团队做运营支持专员，因业务调整离职，不是管理岗。平时做商家工单整理、Excel周报、SQL查询和跨部门需求沟通。我还没确定做什么岗位。" },
  { role: "user", itemId: "projects", content: "2024年3到6月，我参与商家服务周报流程改进，访谈3位使用者、梳理需求，自己用Excel和SQL核对口径，开发同事负责正式系统上线。我不是独立主导研发。我的固定周报从5小时降到2小时，只说明这个环节省时，不代表全团队效率或营收。2025年2到4月，我把80条历史工单整理成FAQ分类和检索草图，没有响应时长或满意度改善数据。" },
  { role: "user", itemId: "preferences", content: "我喜欢访谈、梳流程、用数据验证，不喜欢重复录入、强销售KPI和应酬。杭州优先、宁波备选，正式全职，税前月薪底线18K、目标22K，排除外包派遣，不接受固定996。" },
];

describe("career positioning natural source evidence", () => {
  it("reads the exact lifecycle skill answer without turning no Python experience into learning", () => {
    const artifact = buildCareerPositioningArtifact([...lifecycleBackground,
      { role: "user", content: "SQL的join、group by有工作实践，复杂查询优化不熟；Excel会透视表和Power Query。Python完全没经验也没在学，React最近刚入门，没有真实项目。会流程和低保真原型，不是专业视觉设计。" },
    ]);
    expect(artifact!.sourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "skill:SQL" }),
      expect.objectContaining({ topic: "skill:Excel" }),
      expect.objectContaining({ topic: "skill:Power Query" }),
      expect.objectContaining({ topic: "skill:Python", claim: "Python 尚未掌握" }),
      expect.objectContaining({ topic: "skill:React", claim: "React 正在学习" }),
    ]));
  });

  it("withdraws an old target and applies the user's latest project and conditions without importing third-party examples", () => {
    const artifact = buildCareerPositioningArtifact([...lifecycleBackground,
      { role: "user", content: "我选择业务分析作为主方向。" },
      { role: "user", content: "同事选择数据科学作为主方向，他在上海做AI产品。他整理了800条FAQ。假设我选择高级架构师作为主方向，仅是示例。" },
      { role: "user", itemId: "correction", content: "我不再选择业务分析作为主方向。我现在只考虑宁波，税前月薪底线20K、目标24K。我负责的周报从6小时降到2小时，之前5小时有误。" },
    ]);
    expect(artifact!.targetRoles[0].role).toBe("职业方向探索（待验证）");
    const claims = artifact!.sourceEvidence.map((fact) => fact.claim).join("\n");
    expect(claims).toContain("我现在只考虑宁波");
    expect(claims).toContain("税前月薪底线20K、目标24K");
    expect(claims).toContain("我负责的周报从6小时降到2小时");
    expect(claims).not.toContain("杭州优先");
    expect(claims).not.toContain("底线18K");
    expect(claims).not.toContain("5小时降到2小时");
    expect(claims).not.toMatch(/800条|上海|高级架构师|用户选择的主方向：业务分析/);
    expect(artifact!.sourceEvidence.find((fact) => fact.topic === "constraint:salary")?.sourceTurnId).toBe("correction");
  });

  it("keeps an explicitly chosen arbitrary target as a user choice rather than an AI or React inference", () => {
    const artifact = buildCareerPositioningArtifact([...lifecycleBackground,
      { role: "user", itemId: "chosen-direction", content: "我选择业务分析作为主方向，但还需要用岗位要求验证能力。" },
    ]);
    expect(artifact!.targetRoles).toEqual([{ role: "业务分析", level: "待验证" }]);
    expect(artifact!.sourceEvidence).toContainEqual(expect.objectContaining({
      topic: "goal:selected_role", claim: "用户选择的主方向：业务分析", sourceTurnId: "chosen-direction",
    }));
    expect(artifact!.positioningSummary).toContain("业务分析");
    expect(artifact!.positioningSummary).toContain("不代表已具备岗位能力或职级");
  });

  it("preserves the lifecycle user's work, separate projects and exact search constraints without declaring their evidence missing", () => {
    const artifact = buildCareerPositioningArtifact(lifecycleBackground);
    const claims = artifact!.sourceEvidence.map((fact) => fact.claim).join("\n");
    expect(claims).toContain("2022年7月到2026年8月在禾木服务公司的电商商家服务团队做运营支持专员");
    expect(claims).toContain("我把80条历史工单整理成FAQ分类和检索草图");
    expect(claims).toContain("我的固定周报从5小时降到2小时");
    expect(claims).toContain("杭州优先、宁波备选");
    expect(claims).toContain("税前月薪底线18K、目标22K");
    expect(claims).toContain("正式全职");
    expect(claims).toContain("排除外包派遣");
    expect(claims).toContain("没有响应时长或满意度改善数据");
    expect(claims).not.toContain("开发同事负责正式系统上线");
    expect(artifact!.positioningSummary).not.toContain("个人技能和经历证据不足");
    expect(artifact!.positioningSummary).toContain("匹配待验证");
    expect(artifact!.nextActions.join("\n")).not.toContain("补充一个本人真实项目");
  });

  it("captures education, spreadsheet and SQL practice while preserving personal result scope", () => {
    const artifact = buildCareerPositioningArtifact([
      { role: "user", content: "2018年到2022年，我在江城学院读信息管理与信息系统本科。" },
      { role: "user", content: "我用Excel透视表和Power Query做周报，SQL会用join和group by。" },
      { role: "user", content: "不是团队效率提高60%，是我负责的那份周报从5小时降到2小时。" },
    ]);
    expect(artifact?.sourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "education:本科" }),
      expect.objectContaining({ topic: "skill:Excel" }),
      expect.objectContaining({ topic: "skill:Power Query" }),
      expect.objectContaining({ topic: "skill:SQL" }),
    ]));
    expect(artifact?.sourceEvidence.find((item) => item.topic === "contribution:team")).toBeUndefined();
    expect(artifact?.sourceEvidence.find((item) => item.topic === "contribution:personal")).toBeDefined();
    expect(artifact?.nextActions.join(" ")).not.toContain("补充一个本人真实项目");
  });

  it("keeps personal education context across natural comma-separated clauses", () => {
    const artifact = buildCareerPositioningArtifact([
      { role: "user", content: "我2018年入学，2022年毕业，江城学院信息管理与信息系统本科。" },
      { role: "user", content: "我负责过周报" },
      { role: "user", content: "先给阶段性结果" },
    ]);
    expect(artifact?.sourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "education:本科", claim: "江城学院信息管理与信息系统本科" }),
    ]));
  });

  it("resumes explicit personal statements after a coworker clause without importing coworker skills", () => {
    const artifact = buildCareerPositioningArtifact([
      { role: "user", content: "我之前做运营支持" },
      { role: "user", content: "开发同事负责正式上线，我负责Excel口径核对。SQL用过join和group by，但不会Python。" },
      { role: "user", content: "先整理已知事实" },
    ]);
    expect(artifact?.sourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "contribution:personal", claim: "我负责Excel口径核对" }),
      expect.objectContaining({ topic: "skill:Excel" }),
      expect.objectContaining({ topic: "skill:SQL" }),
      expect.objectContaining({ topic: "skill:Python", claim: "Python 尚未掌握" }),
    ]));
    expect(artifact?.sourceEvidence.map((item) => item.claim).join(" ")).not.toContain("负责正式上线");
  });

  it("removes an earlier team outcome when the user corrects its scope", () => {
    const artifact = buildCareerPositioningArtifact([
      { role: "user", content: "我们团队效率提高60%" },
      { role: "user", content: "纠正：不是团队效率提高60%，是我负责的那份周报从5小时降到2小时。" },
      { role: "user", content: "先给阶段性结论" },
    ]);
    expect(artifact?.sourceEvidence.find((item) => item.topic === "contribution:team")).toBeUndefined();
    expect(artifact?.sourceEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: "contribution:personal", claim: "是我负责的那份周报从5小时降到2小时" }),
    ]));
  });
});
