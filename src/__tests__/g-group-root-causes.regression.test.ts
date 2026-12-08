import { describe, expect, it } from "vitest";
import { isActiveRunCancelIntent, isExplicitGuidedTaskCancel } from "@/lib/agent/guided-session-state";
import { classifyInterviewControl } from "@/lib/agent/interview/engine";

describe("G-group root cause regressions (LF-52 to LF-63)", () => {
  it("LF-56: interview answers mentioning '大促结束后' or '暂停投放' must NOT cancel active interview", () => {
    const answer1 = "面试官您好，我是林晓，6年电商数据背景。关于双11复盘，当时背景是大促结束后运营需要判断哪些环节掉队、下一轮备货和投放怎么调。我独立设计了复盘框架，按品类、流量、转化三个维度拆了指标。";
    const answer2 = "我们在活动暂停期间重新核对了指标口径，项目结束后汇总给运营总监，总监决定取消部分低效渠道的投放预算。";

    expect(isExplicitGuidedTaskCancel(answer1)).toBe(false);
    expect(isActiveRunCancelIntent(answer1)).toBe(false);
    expect(isExplicitGuidedTaskCancel(answer2)).toBe(false);
    expect(isActiveRunCancelIntent(answer2)).toBe(false);
  });

  it("still recognizes explicit cancel commands for guided flows", () => {
    for (const cmd of ["取消", "退出", "不做了", "结束模拟面试", "退出当前面试", "请取消当前任务"]) {
      expect(isExplicitGuidedTaskCancel(cmd), `expected cancel for: ${cmd}`).toBe(true);
    }
  });

  it("LF-60: mid-interview clarification requests are classified as help control, not scored answers", () => {
    const clarify = "我先确认一下题意：您这道追问是更想听我拆解「异常归因的排查路径」，还是更看重「跟运营总监沟通推动落地的方式」？请先帮我确认一下考察重点，这句不是我的正式回答。";
    expect(classifyInterviewControl(clarify)).toBe("help");
  });

  it("LF-62: '结束模拟面试' / '复盘' is classified as finish control so backend generates recap", () => {
    expect(classifyInterviewControl("结束模拟面试")).toBe("finish");
    expect(classifyInterviewControl("结束面试")).toBe("finish");
    expect(classifyInterviewControl("面试复盘")).toBe("finish");
  });
});
