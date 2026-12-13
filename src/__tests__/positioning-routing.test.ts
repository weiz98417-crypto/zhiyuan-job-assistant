import { describe, expect, it } from "vitest";
import { admitAgentRun } from "@/lib/agent/run-admission";

// 回归：这条请求曾被识别成强制 save_profile（无 draftHash），跳过定位预览直接失败。
// 定位类请求必须先走 preview_positioning → 审批 → save_profile。
describe("positioning requests are not forced into a bare save_profile command", () => {
  it.each([
    "请基于已保存的画像事实做自我定位并保存：主方向 业务向数据分析师（电商/增长）。",
    "帮我做一次职业定位，确认后保存到画像。",
    "请把求职方向保存到画像：主方向 数据分析师，备选 数据治理。",
  ])("keeps the guided positioning flow: %s", (content) => {
    const decision = admitAgentRun({ conversationId: 700, input: { content } });
    expect(decision.taskType).toBe("career_positioning_guidance");
    expect(decision.contract?.routing?.command).toBeUndefined();
    expect(decision.contract?.routing?.allowedTools).toEqual(expect.arrayContaining(["self_positioning"]));
  });

  it("still freezes a constraint save when the user only states bottom lines", () => {
    const decision = admitAgentRun({ conversationId: 701, input: { content: "我的求职底线：城市杭州；最低月薪 14000；排除 996、大小周。" } });
    expect(decision.contract?.routing?.command).toBe("save_profile");
    expect(decision.contract?.routing?.commandTool).toBe("save_profile_constraints");
  });
});
