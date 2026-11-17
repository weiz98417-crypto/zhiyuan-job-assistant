import { describe, expect, it } from "vitest";
import { readCollaborationAuthorization } from "@/lib/agent/runtime/collaboration-authorization";

const user = (content: string) => [{ role: "user", id: "turn-1", content }];

describe("collaboration authorization (EXEC-007)", () => {
  it("accepts a natural expert research request without the literal 委派 verb", () => {
    const content = "请相关业务专家实际研究这些方向的市场门槛、工作内容和薪资证据，给来源日期、各自发现和你的整合。仍只在本对话使用，不要自动保存。";
    const result = readCollaborationAuthorization(user(content), "research", "general",
      "研究三个方向在杭州、宁波的市场门槛、工作内容和薪资证据");
    expect(result.turnId).toBe("turn-1");
    expect(result.quote).toBe(content);
  });

  it("accepts an explicit authorization prefix and a goal expanded with parenthetical examples", () => {
    const content = "我明确授权并委派 general 专家研究：这三个方向在杭州、宁波的市场门槛、工作内容和薪资证据，给出源日期、各自发现和整合结论。只在本对话使用，不要保存。";
    const goal = "研究三个方向在杭州、宁波的市场门槛、工作内容和薪资证据，给出源日期、各自发现和整合结论（方向一：数据运营；方向二：需求分析）";
    expect(readCollaborationAuthorization(user(content), "research", "general", goal).turnId).toBe("turn-1");
  });

  it("still rejects a correction turn that does not authorize research", () => {
    const content = "确认一下：我26岁。Python完全不会且没在学，在学的是React且无实际项目。保留已答经历和限制，继续当前问题，不要整套重问。";
    expect(() => readCollaborationAuthorization(user(content), "research", "general",
      "研究这三个方向在杭州、宁波的市场门槛、工作内容和薪资证据")).toThrow();
  });

  it("rejects conditional or interrogative delegations", () => {
    expect(() => readCollaborationAuthorization(user("如果可以，请委派 general 专家研究市场门槛。"), "research", "general", "研究市场门槛")).toThrow();
    expect(() => readCollaborationAuthorization(user("请委派 general 专家研究市场门槛吗？"), "research", "general", "研究市场门槛")).toThrow();
  });

  it("does not let a natural research request authorize a handoff", () => {
    const content = "请相关业务专家实际研究这些方向的市场门槛、工作内容和薪资证据。";
    expect(() => readCollaborationAuthorization(user(content), "handoff", "general", "研究市场门槛")).toThrow();
  });

  it("keeps explicit handoff authorization strict", () => {
    const content = "请把当前任务交接给 resume 专家，目标：整理基础简历。";
    expect(readCollaborationAuthorization(user(content), "handoff", "resume", "整理基础简历").turnId).toBe("turn-1");
  });
});
