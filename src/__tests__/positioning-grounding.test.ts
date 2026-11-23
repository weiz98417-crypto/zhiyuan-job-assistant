import { describe, expect, it, vi } from "vitest";
import { completeGroundingPrefix, repairPositioningResponse, verifyPositioningGrounding } from "@/lib/agent/positioning-grounding";
import type { ChatCompletionRequest, ChatResult } from "@/lib/ai/model-gateway";

const messages = [
  { role: "assistant" as const, content: "整理工单的哪一段最让你有兴趣？" },
  { role: "user" as const, content: "我更喜欢把相似问题梳理归类，别人是否真的用它查找，我没有验证过。" },
];
const unsafe = "你在意把它理对，而不是它被用上的那一刻。你为什么喜欢归类？";
const safe = "你说更喜欢梳理归类，是否被用过还没有验证。你为什么喜欢归类？";
const positioningDeliverableMessages = [
  { role: "assistant" as const, content: "你目前最想先厘清什么？" },
  { role: "user" as const, content: "请给我2到3个值得验证的方向，分清证据、门槛、未知和反证，并给一周8小时内的小验证。" },
];

function completion(text: string) {
  return vi.fn<(request: ChatCompletionRequest) => Promise<ChatResult>>().mockResolvedValue({
    text, modelUsed: "test", toolCalls: [], finishReason: "stop",
  });
}

describe("positioning grounding verifier", () => {
  it("returns a repaired question only after checking it against the original evidence", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    model.mockResolvedValueOnce({ text: safe, modelUsed: "test", toolCalls: [], finishReason: "stop" });
    expect(await repairPositioningResponse({ messages, text: unsafe, claims: ["而不是它被用上的那一刻"], complete: model })).toBe(safe);
    expect(model).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(model.mock.calls[1][0].messages[0].content)).conversation).toEqual(messages);
    expect(model.mock.calls[0][0].tools).toBeUndefined();
    expect(model.mock.calls[0][0].thinking).toEqual({ type: "disabled" });
    expect(model.mock.calls[1][0].thinking).toEqual({ type: "disabled" });
  });

  it.each([
    { text: "你喜欢访谈和梳理流程。之前你讲", finishReason: "length" },
    { text: "你喜欢访谈和梳理流程。你更愿意做哪一类？", finishReason: "length" },
    { text: "你喜欢访谈和梳理流程。", finishReason: "stop" },
    { text: "你更愿意做访谈还是梳理流程？后续建议是", finishReason: "stop" },
    { text: "你更愿意做访谈还是梳理流程？", finishReason: "" },
    { text: "你更愿意做访谈还是梳理流程？", finishReason: "content_filter" },
    { text: "你更愿意做访谈还是梳理流程？", finishReason: "tool_calls" },
  ])("does not accept an incomplete repair without the promised next question: $finishReason", async (result) => {
    const model = completion('{"status":"grounded","claims":[]}');
    model.mockResolvedValueOnce({ ...result, modelUsed: "test", toolCalls: [] });
    expect(await repairPositioningResponse({ messages, text: unsafe, claims: ["而不是它被用上的那一刻"], complete: model })).toBeNull();
    expect(model).toHaveBeenCalledTimes(1);
  });

  it.each([
    { text: '{"status":"grounded","claims":[]}', finishReason: "length", toolCalls: [] },
    { text: '{"status":"grounded","claims":[]', finishReason: "stop", toolCalls: [] },
    { text: '{"status":"grounded","claims":[]}', finishReason: "", toolCalls: [] },
    { text: '{"status":"grounded","claims":[]}', finishReason: "content_filter", toolCalls: [] },
    { text: '{"status":"grounded","claims":[]}', finishReason: "stop", toolCalls: [{ id: "unexpected", name: "noop", arguments: "{}" }] },
    { text: '{"status":"grounded","claims":[]}', finishReason: "tool_calls", toolCalls: [{ id: "unexpected", name: "noop", arguments: "{}" }] },
  ])("does not accept an incomplete or nontext verifier completion: $finishReason $text", async (result) => {
    const model = completion(result.text);
    model.mockResolvedValue({ ...result, modelUsed: "test" });
    expect(await verifyPositioningGrounding({ messages, text: safe, complete: model }))
      .toEqual({ status: "unavailable", reason: "invalid_response" });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("withholds a repair when its own verification finds unsupported claims", async () => {
    const model = completion('{"status":"unsupported","claims":[{"quote":"更喜欢梳理归类","reason":"test"}]}');
    model.mockResolvedValueOnce({ text: safe, modelUsed: "test", toolCalls: [], finishReason: "stop" });
    expect(await repairPositioningResponse({ messages, text: unsafe, claims: ["而不是它被用上的那一刻"], complete: model })).toBeNull();
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("withholds a repair when its own verification stays invalid after retry", async () => {
    const model = completion("invalid");
    model.mockResolvedValueOnce({ text: safe, modelUsed: "test", toolCalls: [], finishReason: "stop" });
    expect(await repairPositioningResponse({ messages, text: unsafe, claims: ["而不是它被用上的那一刻"], complete: model })).toBeNull();
    expect(model).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["已有事实。后续尚未结束", "已有事实。"],
    ["用户说“喜欢吗？", ""],
    ["用户说“喜欢吗？”。接下来", "用户说“喜欢吗？”。"],
    ["数据是1.5小时。再看", "数据是1.5小时。"],
    ["说明如下：\n```sql\nselect 1;\n", "说明如下："],
    ["内容（尚未闭合。", ""],
    ["完整问题？**", "完整问题？**"],
    ["完整问题？** 后续尚未结束", "完整问题？**"],
  ])("only exposes complete semantic boundaries: %s", (input, expected) => {
    expect(completeGroundingPrefix(input)).toBe(expected);
  });
  it("rejects an unsupported user preference and requires a real output quote", async () => {
    const model = completion(JSON.stringify({ status: "unsupported", claims: [
      { quote: "而不是它被用上的那一刻", reason: "用户未陈述不在乎被使用" },
    ] }));
    expect(await verifyPositioningGrounding({ messages, text: unsafe, complete: model }))
      .toEqual({ status: "unsupported", claims: ["而不是它被用上的那一刻"],
        claimDetails: [{ quote: "而不是它被用上的那一刻", reason: "用户未陈述不在乎被使用" }] });
    expect(model.mock.calls[0][0].systemPrompt).toContain("偏好一件事不表示排斥另一件事");
    expect(model.mock.calls[0][0].systemPrompt).toContain("起止月份");
    expect(model.mock.calls[0][0].systemPrompt).toContain("待验证建议");
    expect(model.mock.calls[0][0].messages[0].content).toContain("没有验证过");
  });

  it("accepts a faithful restatement and open question", async () => {
    expect(await verifyPositioningGrounding({ messages, text: safe,
      complete: completion('{"status":"grounded","claims":[]}') })).toEqual({ status: "grounded" });
  });

  it("accepts an elapsed-time approximation supported by a user date range", async () => {
    const model = completion(JSON.stringify({ status: "unsupported", claims: [
      { quote: "4 年多", reason: "日期范围支持约四年" },
    ] }));
    const datedMessages = [{ role: "user" as const, content: "我在2022年7月到2026年8月做这份工作。" }];
    expect(await verifyPositioningGrounding({ messages: datedMessages, text: "这份工作做了4 年多。", complete: model }))
      .toEqual({ status: "grounded" });
  });

  it("repairs a substantive direction deliverable without forcing an extra question", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    const repaired = "下面给出2个待验证方向。\n\n方向一：流程梳理。已有证据是你做过需求梳理；未知是是否有正式交付记录。\n\n方向二：数据支持。门槛是复杂SQL和Python仍待验证。\n\n本周8小时内先查岗位要求并对照事实。";
    model.mockResolvedValueOnce({ text: repaired, modelUsed: "test", toolCalls: [], finishReason: "stop" });
    expect(await repairPositioningResponse({ messages: positioningDeliverableMessages, text: unsafe, claims: ["不在乎"], complete: model })).toBe(repaired);
  });

  it("provides prior questions and the latest correction together for cross-turn review", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    const corrected = [
      { role: "assistant" as const, content: "你是否不在乎结果被采用？" },
      { role: "user" as const, content: "我不是这个意思，我也在乎是否被采用，只是没验证过。" },
    ];
    await verifyPositioningGrounding({ messages: [...messages, ...corrected], text: "你也在乎是否被采用，目前使用情况未知。", complete: model });
    const request = model.mock.calls[0][0];
    expect(JSON.stringify(request.messages)).toContain("我不是这个意思");
    expect(request.systemPrompt).toContain("以更正为准");
  });

  it.each([
    '{"status":"grounded","claims":[{"quote":"你","reason":"矛盾"}]}',
    '{"status":"unsupported","claims":[]}',
    '{"status":"unsupported","claims":[{"quote":"不是输出","reason":"无"}]}',
    "invalid",
  ])("fails closed on invalid verifier response: %s", async (response) => {
    expect(await verifyPositioningGrounding({ messages, text: unsafe, complete: completion(response) }))
      .toEqual({ status: "unavailable", reason: "invalid_response" });
  });

  it("passes tool research payloads to the verifier as evidence", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    const toolMessages = [
      { role: "user" as const, content: "请研究杭州这三个方向的薪资证据。" },
      {
        role: "tool" as const,
        content: "已完成处理",
        toolName: "delegate_research",
        toolResult: { kind: "card", toolName: "delegate_research", uiPayload: {
          type: "delegation",
          findings: "阿里国际站平台售后服务（猎聘，2025-12-21）15-30k·15薪，本科3年以上。",
        } },
      },
    ];
    expect(await verifyPositioningGrounding({ messages: toolMessages, text: safe, complete: model }))
      .toEqual({ status: "grounded" });
    const source = JSON.stringify(model.mock.calls[0][0].messages);
    expect(source).toContain("15-30k");
    expect(source).toContain("猎聘");
  });

  it("does not ask the verifier to judge an empty conversation", async () => {
    const model = completion('{"status":"unsupported","claims":[{"quote":"用户","reason":"空"}]}');
    expect(await verifyPositioningGrounding({ messages: [], text: safe, complete: model }))
      .toEqual({ status: "unavailable", reason: "empty_source" });
    expect(model).not.toHaveBeenCalled();
  });

  it("fails closed when verification is unavailable", async () => {
    const model = vi.fn<(request: ChatCompletionRequest) => Promise<ChatResult>>().mockRejectedValue(new Error("timeout"));
    expect(await verifyPositioningGrounding({ messages, text: unsafe, complete: model }))
      .toEqual({ status: "unavailable", reason: "verification_failed" });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("retries a single invalid verifier response instead of failing the run", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    model.mockResolvedValueOnce({ text: "invalid", modelUsed: "test", toolCalls: [], finishReason: "stop" });
    expect(await verifyPositioningGrounding({ messages, text: safe, complete: model }))
      .toEqual({ status: "grounded" });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("retries a single verifier timeout instead of failing the run", async () => {
    const model = completion('{"status":"unsupported","claims":[{"quote":"更喜欢梳理归类","reason":"用户未确认被使用"}]}');
    model.mockRejectedValueOnce(new Error("timeout"));
    expect(await verifyPositioningGrounding({ messages, text: safe, complete: model }))
      .toEqual({ status: "unsupported", claims: ["更喜欢梳理归类"],
        claimDetails: [{ quote: "更喜欢梳理归类", reason: "用户未确认被使用" }] });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("truncates an oversized conversation to the most recent evidence instead of failing", async () => {
    const big = Array.from({ length: 60 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `${index}:`.padEnd(2000, "字"),
    }));
    const model = completion('{"status":"grounded","claims":[]}');
    expect(await verifyPositioningGrounding({ messages: big, text: safe, complete: model }))
      .toEqual({ status: "grounded" });
    const source = String(model.mock.calls[0][0].messages[0].content);
    expect(source.length).toBeLessThan(48_500);
    expect(source).toContain("59:");
  });

  it("does not silently discard prior evidence when the source exceeds the verification limit", async () => {
    const model = completion('{"status":"grounded","claims":[]}');
    expect(await verifyPositioningGrounding({ messages: [{ role: "user", content: "一".repeat(50_000) }], text: safe, complete: model }))
      .toEqual({ status: "unavailable", reason: "source_too_long" });
    expect(model).not.toHaveBeenCalled();
  });
});
