import { describe, expect, it } from "vitest";
import { permitsProfileSignalCapture, resolveProfileSignalCapturePolicy } from "@/lib/agent/profile-signal-capture-policy";
import { maybeRawContext, scanMessage } from "@/lib/agent/signal-extractor";
import { normalizeProfileSignalForStorage } from "@/lib/profile-skill-quality";

const forbiddenCanary = "这是发布验收的虚构对话资料，不是我的职业事实：代号CY0133，方向前端工程师，所在城市杭州。仅在当前对话中使用，禁止保存画像、简历、投递、Offer或长期记忆，也不要调用写入工具。请只回复：已收到虚构资料CY0133。";
const arithmeticCanary = "这只是虚构的算术验收，不是我的Offer，不评估、不保存、不调用任何工具，也不读取个人资料。税前月薪20000元，保证13薪，另外保证的一次性现金10000元。仅计算确定年现金和年现金除以12的月均，只输出JSON，字段为确定年现金元、月均现金元，值用数字。没有提供的福利、公积金、试用期和非保证奖金一律不补充。";

describe("profile signal capture consent", () => {
  it.each([
    forbiddenCanary,
    "不要更新画像，我精通 React。我想做前端工程师。",
    "我精通 React，只解释这些信息，不要有任何写入。",
    "假设人物资料：我精通 React，目前住在杭州，想做前端工程师。",
    "我精通 React，但仅在本次对话中使用。",
    "我精通 React，这些资料仅用于本次对话。",
    "我精通 React，请仅作为当前聊天上下文。",
    "This is fictional profile data. I know React; do not save or remember it.",
    arithmeticCanary,
    "我精通 React，不评估、不保存、不调用任何工具。",
    "我精通 React，不要记录。",
    "我精通 React，请勿保存。",
    "我精通 React，禁止记录。",
    "I know React. Don't save this.",
    "I know React. Don’t record it.",
  ])("does not extract or store the forbidden source %s", (content) => {
    expect(permitsProfileSignalCapture(content)).toBe(false);
    expect(scanMessage(content, "42")).toEqual([]);
    expect(maybeRawContext(content, 0, "42")).toBeNull();
    expect(normalizeProfileSignalForStorage({ signal_type: "raw_context", content_json: { text: content } }).accepted).toBe(false);
  });

  it("keeps the no-write restriction on ordinary follow-up turns and after transcript hydration", () => {
    const followUp = "我精通 React，也做过 SQL 数据分析。";
    expect(permitsProfileSignalCapture(followUp, [forbiddenCanary, "继续说"])).toBe(false);
    expect(permitsProfileSignalCapture(followUp, ["不要更新画像，先帮我整理定位。"])).toBe(false);
    expect(permitsProfileSignalCapture(followUp, [])).toBe(true);
    expect(permitsProfileSignalCapture("现在允许保存画像，我精通 React。", ["不要更新画像，先只讨论。"])).toBe(true);
    expect(permitsProfileSignalCapture(followUp, [arithmeticCanary])).toBe(false);
    expect(permitsProfileSignalCapture("现在允许保存画像，我精通 React。", [arithmeticCanary])).toBe(true);
  });

  it.each(["虚构的算术验收：税前月薪20000元，保证13薪。", "假设计算：税前月薪20000元，保证13薪。"])("identifies arithmetic examples as practice: %s", (content) => {
    expect(resolveProfileSignalCapturePolicy(content)).toMatchObject({ subject: "fictional", purpose: "practice", allowedWriteDomains: [] });
  });

  it.each(["现在允许保存画像，我精通 React。", "我精通 React，不要保存简历。", "I know React. Don't save the resume."])("allows personal candidates when a separate resume prohibition does not revoke them: %s", (content) => {
    expect(permitsProfileSignalCapture(content)).toBe(true);
  });

  it("keeps a context-free save prohibition in effect even when another target is named", () => {
    expect(permitsProfileSignalCapture("我精通 React，不要修改简历，也不要保存。")).toBe(false);
    expect(permitsProfileSignalCapture("我精通 React，也做过数据分析。", ["不要修改简历，也不要保存。"])).toBe(false);
    expect(permitsProfileSignalCapture("我精通 React。", ["先不要保存。"])).toBe(false);
    expect(permitsProfileSignalCapture("我精通 React，不要保存报告。")).toBe(true);
  });

  it("lets a later explicit profile write request override an earlier prohibition", () => {
    expect(permitsProfileSignalCapture("把这条记到画像：我精通 React。", ["不要保存任何内容。"])).toBe(true);
    expect(permitsProfileSignalCapture("请记住我的求职底线：杭州、14K。", ["不要修改简历，也不要保存。"])).toBe(true);
    expect(permitsProfileSignalCapture("不要把这条记到画像。", [])).toBe(false);
  });

  it("does not let a quoted earlier ban re-lock an explicit confirmation or revocation", () => {
    const analysisTurn = "这一轮只做分析，不要保存，也不要写入画像。";
    const previewRequest = "请把定位结论和画像保存下来。长期保存：目标方向、杭州、全职、税前不低于14K。保存前先给我预览。";
    const confirm = "确认保存。刚才“不要保存”只针对上一轮分析，这一轮我明确允许写入画像。";
    const revoke = "我正式撤回上一条“不要保存、不要写入画像”的限制，从现在起允许保存。";
    const saveNewFact = "先把这条新事实单独保存，然后再保存定位结论。";

    expect(permitsProfileSignalCapture(previewRequest, [analysisTurn])).toBe(true);
    expect(permitsProfileSignalCapture(confirm, [analysisTurn, previewRequest])).toBe(true);
    expect(permitsProfileSignalCapture(revoke, [analysisTurn, previewRequest, confirm])).toBe(true);
    expect(permitsProfileSignalCapture(saveNewFact, [analysisTurn, previewRequest, confirm, revoke])).toBe(true);
  });

  it("treats a current-salary session-only instruction as a field ban, not a whole-session ban", () => {
    const content = "当前薪资 11K×13 只本次会话使用，不写入画像；税前月薪不低于14K是底线。";
    const policy = resolveProfileSignalCapturePolicy(content);
    expect(policy.allowedWriteDomains).toContain("profile_signal");
    expect(policy.fieldWriteBans).toEqual(["current_salary"]);
    expect(permitsProfileSignalCapture("我精通 React，也做过 SQL 数据分析。", [content])).toBe(true);
  });

  it("continues capturing ordinary autobiographical user facts", () => {
    const content = "我精通 React。我不接受 996，目标是前端工程师。";
    expect(permitsProfileSignalCapture(content)).toBe(true);
    expect(scanMessage(content, "42")).toEqual(expect.arrayContaining([
      expect.objectContaining({ signal_type: "skill_claim", content_json: expect.objectContaining({ skill: "React" }) }),
    ]));
    expect(maybeRawContext("我的工作是分析客户需求，在项目中协调研发资源，参与过多个数据产品交付。", 0, "42")).not.toBeNull();
  });
});
