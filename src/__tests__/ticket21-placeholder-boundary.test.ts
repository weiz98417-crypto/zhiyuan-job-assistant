import { describe, expect, it } from "vitest";
import { countResumePlaceholders, findNonNumericPlaceholders, RESUME_PLACEHOLDER_PATTERN } from "@/lib/server/resume-factuality";
import { buildEvidenceBoundaryRules, buildJudgePrompt } from "@/lib/judge-engine";

describe("票21 Q4/Q32：占位符封闭白名单（确定性认定）", () => {
  it("认得白名单四种写法", () => {
    expect(countResumePlaceholders("日均支撑 [XX] 次取数")).toBe(1);
    expect(countResumePlaceholders("提升 [XX: 行业参考 30%]")).toBe(1);
    expect(countResumePlaceholders("覆盖率 [待补充]")).toBe(1);
    expect(countResumePlaceholders("团队规模 [待确认]")).toBe(1);
    expect(countResumePlaceholders("[XX] 与 [待补充] 与 [待确认] 与 [XX: 依据]")).toBe(4);
  });

  it("不认白名单外的写法，避免模型用自然语言绕过占位要求", () => {
    expect(countResumePlaceholders("大约提升了若干")).toBe(0);
    expect(countResumePlaceholders("提升了 XX%")).toBe(0);
    expect(countResumePlaceholders("[待定]")).toBe(0);
    expect(countResumePlaceholders("[占位]")).toBe(0);
    expect(countResumePlaceholders("（待补充）")).toBe(0);
  });

  it("空内容安全返回 0", () => {
    expect(countResumePlaceholders("")).toBe(0);
    expect(countResumePlaceholders(undefined as unknown as string)).toBe(0);
  });

  it("白名单正则可重复用于 match 而不受 lastIndex 影响", () => {
    const text = "[XX] 和 [待确认]";
    expect((text.match(RESUME_PLACEHOLDER_PATTERN) || []).length).toBe(2);
    expect((text.match(RESUME_PLACEHOLDER_PATTERN) || []).length).toBe(2);
  });
});

describe("票21 Q32：占位只对数值生效（确定性校验）", () => {
  it("数值语境的占位合法", () => {
    expect(findNonNumericPlaceholders("日均支撑 [XX] 次业务取数需求")).toEqual([]);
    expect(findNonNumericPlaceholders("覆盖率提升 [XX] 个百分点")).toEqual([]);
    expect(findNonNumericPlaceholders("命中率从 71% 提升至 [XX]%")).toEqual([]);
    expect(findNonNumericPlaceholders("管理 [XX] 人团队，周期缩短 [XX] 天")).toEqual([]);
    expect(findNonNumericPlaceholders("累计阅读 [XX] 篇以上英文资料")).toEqual([]);
    expect(findNonNumericPlaceholders("日均处理 [XX: 行业参考 10k+] 次请求")).toEqual([]);
  });

  it("占位替代名词/技能/工具名判违规（实测模型曾产出「[XX] 类协作工具」）", () => {
    expect(findNonNumericPlaceholders("工具：[XX] 类协作工具")).toHaveLength(1);
    expect(findNonNumericPlaceholders("熟悉 [XX] 平台")).toHaveLength(1);
    expect(findNonNumericPlaceholders("掌握 [待补充] 技能")).toHaveLength(1);
  });

  it("混合内容只报违规的那一个", () => {
    const offenders = findNonNumericPlaceholders("日均支撑 [XX] 次取数；工具：[XX] 类协作工具");
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toContain("类协作工具");
  });

  it("无占位或空内容返回空数组", () => {
    expect(findNonNumericPlaceholders("数据：SQL（熟练）、Python 数据分析")).toEqual([]);
    expect(findNonNumericPlaceholders("")).toEqual([]);
  });
});

describe("票21 Q1/Q5/Q30：生成端证据边界约束（F30）", () => {
  it("禁止把 JD 要求写成候选人能力、禁止抬高职责与扩大范围", () => {
    const rules = buildEvidenceBoundaryRules(true);
    expect(rules).toContain("不得写成候选人已具备的能力");
    expect(rules).toContain("协助/协同/参与");
    expect(rules).toContain("主导/负责/定义/搭建");
    expect(rules).toContain("占位符只遮");
    expect(rules).toContain("最高优先级");
  });

  it("开启量化推断时只放宽数值，经历/技能/职责仍不得新增", () => {
    const rules = buildEvidenceBoundaryRules(true);
    expect(rules).toContain("允许补充的只有**量化数值**");
    expect(rules).toContain("经历、技能、职责、公司、时间一律不得新增");
    expect(rules).toContain("[待补充]");
    expect(rules).toContain("[待确认]");
  });

  it("未开启量化推断时不得新增任何事实或数字", () => {
    const rules = buildEvidenceBoundaryRules(false);
    expect(rules).toContain("不得新增任何原文没有的事实、技能、职责或数字");
    expect(rules).not.toContain("允许补充的只有");
  });

  it("约束进入实际 system prompt，且要求保留原文标题结构", () => {
    const prompt = buildJudgePrompt({
      sectionId: "skills",
      sectionContent: "## 技能\n\n- 数据：SQL（熟练）、Python 数据分析（pandas）",
      fullCV: { skills: "## 技能\n\n- 数据：SQL（熟练）" },
      operation: "keywords",
      effort: 3,
      enablePlaceholders: true,
      targetJD: { role: "大模型产品经理", company: "甲公司", keywords: ["RAG", "向量检索"] },
    });
    expect(prompt).toContain("证据边界（最高优先级");
    expect(prompt).toContain("不得写成候选人已具备的能力");
    expect(prompt).toContain("保留原文的板块标题");
    expect(prompt).not.toContain("content 字段中是纯文本（不要用 markdown）");
  });
});
