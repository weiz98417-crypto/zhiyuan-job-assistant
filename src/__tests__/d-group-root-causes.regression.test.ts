import { describe, expect, it } from "vitest";
import { hasProfileWriteIntent } from "@/lib/agent/write-intent";
import { evaluateJobDescription } from "@/lib/server/jd-evaluation-service";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { guardOfferEvaluationForPreApplyDecision } from "@/lib/agent/intent-envelope";

describe("D-group root-cause regressions (LF-29 to LF-35)", () => {
  it("LF-34: does not hijack baseline-referenced decision requests as profile_update", () => {
    const decisionPrompt =
      "请基于目前机会 A（星河消费品·电商业务分析师，报告 #3）和机会 B（青禾品牌管理·商业数据分析师，工作制待核实）的已知信息和我的不可妥协底线，给我一个清晰的投递决策建议：应该先投 A、先投 B、两个都投，还是暂缓？请明确说明底线、机会成本和风险，不要因为分数高就建议我违背不可妥协项。";
    expect(hasProfileWriteIntent(decisionPrompt)).toBe(false);

    const admission = admitAgentRun({ conversationId: 292, input: { content: decisionPrompt } });
    expect(admission.taskType).not.toBe("profile_update");
    expect(admission.contract?.routing?.commandTool).not.toBe("save_profile_constraints");
    expect(guardOfferEvaluationForPreApplyDecision("offer_evaluation", decisionPrompt)).toBe("general_chat");
    expect(guardOfferEvaluationForPreApplyDecision("offer_evaluation", "我拿到了两家公司的 Offer，帮我比较年包和期权")).toBe("offer_evaluation");
  });

  it("LF-34: still detects genuine new baseline writes", () => {
    expect(hasProfileWriteIntent("补充底线：薪资底线 15K，必须双休")).toBe(true);
    expect(hasProfileWriteIntent("我的底线是：只在杭州，不接受外包派遣")).toBe(true);
  });

  it("LF-31: wraps JD text in <jd_document> and rejects hollow 0/5 '未执行' reports", async () => {
    let seenUserContent = "";
    const jdText =
      "（暂不跑完整评估）公司：杭州星河消费品有限公司；岗位：电商业务分析师；地点：杭州；职责：负责全品类电商经营周报与大促复盘框架搭建，输出经营结论推动运营与投放调整；要求：3年以上电商数据分析经验，熟练 SQL 与 Excel。";

    await expect(
      evaluateJobDescription(
        {
          jdText,
          cvText: "林晓，6年电商数据经验，熟练SQL、Excel透视表、PPT汇报，负责双11复盘框架。",
          matchResume: true,
        },
        {
          completion: {
            async complete({ userContent }) {
              seenUserContent = userContent;
              return JSON.stringify({
                company: "杭州星河消费品有限公司",
                role: "电商业务分析师",
                archetype: "电商业务分析",
                overallScore: 0,
                legitimacy: "不确定",
                scores: { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: "未评估" },
                blocks: {
                  a: "摘要",
                  b: "未执行。按用户指令暂不跑完整评估。",
                  c: "未执行。未做职级判定。",
                  d: "",
                  e: "未执行。",
                  f: "未执行。",
                  g: "未评估。",
                },
                keywords: ["SQL", "Excel"],
              });
            },
          },
        },
      ),
    ).rejects.toThrow(/评估返回不完整/);

    expect(seenUserContent).toContain("<jd_document>");
    expect(seenUserContent).toContain("</jd_document>");
  });

  it("LF-33: retries concisely and recovers when model output is truncated (finishReason=length)", async () => {
    let calls = 0;
    const jdText =
      "公司：杭州青禾品牌管理有限公司；岗位：商业数据分析师；地点：杭州（西湖区）；薪资：15-18K·13薪；职责：负责核心消费品类专题分析、大促复盘与经营诊断；要求：熟练 SQL、Excel，了解 BI 工具。";
    const result = await evaluateJobDescription(
      {
        jdText,
        cvText: "林晓，6年电商数据经验，熟练SQL、Excel透视表、PPT汇报，负责双11复盘框架。",
        matchResume: true,
      },
      {
        completion: {
          async complete({ userContent }) {
            calls++;
            if (calls === 1) {
              return { content: '{"company":"杭州青禾品牌管理有限公司","role":"商业数据分析师","blocks":{"a":"截断了...', finishReason: "length" };
            }
            expect(userContent).toContain("长度上限被截断");
            return {
              finishReason: "stop",
              content: JSON.stringify({
                company: "杭州青禾品牌管理有限公司",
                role: "商业数据分析师",
                archetype: "商业数据分析师",
                overallScore: 4.1,
                legitimacy: "不确定",
                scores: { a: 4, b: 4, c: 4, d: 0, e: 4, f: 4, g: "不确定" },
                blocks: {
                  a: "杭州消费品牌商业数据分析师。",
                  b: "SQL 与 Excel 透视表匹配，BI 仅 demo。",
                  c: "6 年经验覆盖 2 年以上要求。",
                  d: "",
                  e: "突出双 11 复盘框架。",
                  f: "准备消费品类复购诊断案例。",
                  g: "工作制原文未写明，待核实。",
                },
                keywords: ["SQL", "Excel", "商业数据分析"],
              }),
            };
          },
        },
      },
    );

    expect(calls).toBe(2);
    expect(result.company).toBe("杭州青禾品牌管理有限公司");
    expect(result.overallScore).toBeGreaterThanOrEqual(3.5);
  });
});
