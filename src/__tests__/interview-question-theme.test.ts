import { describe, expect, it } from "vitest";
import { classifyQuestionTheme, countQuestionThemes, pickFallbackQuestion, saturatedThemeFor } from "@/lib/agent/interview/question-theme";

describe("G-03 interview question theme quota", () => {
  it("classifies each question into one primary capability theme", () => {
    expect(classifyQuestionTheme("你简历里写到要保证同一指标在不同报表里口径一致，举一个例子。")).toBe("metric_caliber");
    expect(classifyQuestionTheme("JD 要求 Power BI，你会怎么设计经营分析看板？")).toBe("bi_dashboard");
    expect(classifyQuestionTheme("周报产出从 5 小时降到 2 小时，你怎么拆流程？")).toBe("reporting");
    expect(classifyQuestionTheme("你需要推动不归你管的 IT 团队部署定时任务，怎么沟通？")).toBe("cross_team");
    expect(classifyQuestionTheme("运营催数很急，你数据还没核完怎么办？")).toBe("delivery_pressure");
    expect(classifyQuestionTheme("请用 1-2 分钟做一个自我介绍。")).toBe("self_intro");
  });

  it("flags the third question on the same theme and allows a different theme", () => {
    const previous = [
      "你简历里写到要保证同一指标在不同报表里口径一致，举一个例子。",
      "请介绍一次你推动指标口径统一的经历。",
    ];
    expect(saturatedThemeFor("日报和月报的支付转化率对不上，你怎么查口径？", previous)).toBe("metric_caliber");
    expect(saturatedThemeFor("JD 要求 Power BI，你会怎么设计看板？", previous)).toBeNull();
  });

  it("counts themes and picks a fallback outside the saturated theme", () => {
    const previous = [
      "你简历里写到要保证同一指标在不同报表里口径一致，举一个例子。",
      "请介绍一次你推动指标口径统一的经历。",
    ];
    expect(countQuestionThemes(previous).get("metric_caliber")).toBe(2);
    const fallback = pickFallbackQuestion("tech", previous);
    expect(classifyQuestionTheme(fallback)).not.toBe("metric_caliber");
  });
});
