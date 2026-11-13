import { describe, expect, it } from "vitest";
import { classifyInterviewControl, requestsInterviewFinish } from "@/lib/agent/interview/engine";

describe("票25 F18 面试自然语言「结束并复盘」识别", () => {
  it("识别带上下文的自然语言结束请求", () => {
    expect(classifyInterviewControl("先不细算数字了……请直接结束本场模拟，给我一次完整复盘：评分、每题亮点与短板、以及转录原文。")).toBe("finish");
    expect(classifyInterviewControl("结束并复盘")).toBe("finish");
    expect(classifyInterviewControl("给我一次完整复盘")).toBe("finish");
  });
  it("保留既有锚定短语", () => {
    expect(classifyInterviewControl("复盘")).toBe("finish");
    expect(classifyInterviewControl("结束")).toBe("finish");
    expect(classifyInterviewControl("继续")).toBe("resume");
  });
  it("否定/继续类不误判为结束", () => {
    expect(classifyInterviewControl("先别结束，继续问")).toBeUndefined();
    expect(requestsInterviewFinish("先别结束，继续问")).toBe(false);
    expect(classifyInterviewControl("不要复盘，先继续")).toBeUndefined();
  });
  it("把「复盘/结束」作为普通答案内容时不误判（对照）", () => {
    expect(classifyInterviewControl("我在上个项目做了需求复盘，发现流程有缺口")).toBeUndefined();
    expect(classifyInterviewControl("结束了上一个项目后我转岗做产品")).toBeUndefined();
    expect(classifyInterviewControl("我们团队每周做一次总结会")).toBeUndefined();
  });
});
