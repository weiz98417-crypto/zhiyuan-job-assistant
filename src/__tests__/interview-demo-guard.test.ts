import { describe, expect, it } from "vitest";
import {
  guardInterviewDemo,
  INTERVIEW_DEMO_GUIDANCE,
  INTERVIEW_DEMO_LABEL,
  INTERVIEW_DEMO_SAFE_NOTE,
} from "@/lib/agent/interview-demo-guard";

const productionReply = [
  "这段回答我先给反馈，再继续下一题。",
  "",
  "评分：6.5/10",
  "",
  "改进示范（可背下来的版本）： \"2024 年 3 到 6 月我主导了商家服务周报的口径梳理。当时 3 个团队各自出数，同一个商家指标能差出两三个版本，业务方不敢用；上线后周报核对从原来的每期半天降到基本不用人工对。\"",
  "",
  "下一题",
  "",
  "题型：行为面试",
  "",
  "问题：你提到过去半年主要在离职和调整，那这半年里，你做过哪一件让自己觉得“没有荒废”的事？",
].join("\n");

const experienceAnswer = "严格说，过去半年没有特别典型的新项目，主要在处理离职和调整。要说投入，是 2024 年 3 到 6 月做商家服务周报流程改进那段时间：我访谈了 3 位使用者、参与梳理需求，自己用 Excel 和 SQL 核对口径。不过正式系统是开发同事上线的，我不是独立主导研发。";

describe("EXEC-002 面试示范事实边界", () => {
  it("removes an unprompted first-person demo instead of inventing the user's facts", () => {
    const guarded = guardInterviewDemo(productionReply, experienceAnswer);
    expect(guarded).not.toContain("改进示范");
    expect(guarded).not.toContain("我主导了");
    expect(guarded).not.toContain("3 个团队");
    expect(guarded).not.toContain("每期半天");
    expect(guarded).toContain(INTERVIEW_DEMO_SAFE_NOTE);
    expect(guarded).toContain("这段回答我先给反馈");
    expect(guarded).toContain("下一题");
  });

  it("keeps a requested demo but labels it as fictional and requires placeholders", () => {
    const reply = "改进示范（可背下来的版本）：\"2024 年 3 到 6 月我主导了周报口径梳理，3 个团队各自出数。\"";
    const guarded = guardInterviewDemo(reply, "这题我不会，给我一个示例吧");
    expect(guarded).toContain("改进示范");
    expect(guarded).toContain(INTERVIEW_DEMO_LABEL);
    expect(guarded).toContain("【待补】");
    expect(guarded).toContain(INTERVIEW_DEMO_GUIDANCE);
  });

  it("does not touch a normal answer without a demo", () => {
    const reply = "先讲背景，再讲你的行动和结果；没有数字就如实说明。";
    expect(guardInterviewDemo(reply, "怎么答")).toBe(reply);
  });

  it("keeps a structural '示例' mention when the user did not ask for a full demo", () => {
    const reply = "示例：先讲背景，再讲行动，最后讲结果。";
    expect(guardInterviewDemo(reply, "继续")).toBe(reply);
  });

  it("returns a safe note when the entire reply is an unprompted demo", () => {
    const guarded = guardInterviewDemo("改进示范（可背下来的版本）：我主导了项目，3 个团队都听我的。", "继续");
    expect(guarded).toBe(INTERVIEW_DEMO_SAFE_NOTE);
  });
});
