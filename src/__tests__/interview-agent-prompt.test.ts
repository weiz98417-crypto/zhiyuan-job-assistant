import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildInterviewCoachOverlay } from "@/lib/agent/interview-coach-prompt";

function readAgentMd(): string {
  return readFileSync(
    path.join(process.cwd(), "src/lib/agent/registry/agents/interview/agent.md"),
    "utf-8",
  );
}

describe("Interview Agent prompt contract", () => {
  it("forbids inventing facts in feedback demos", () => {
    const agentMd = readAgentMd();
    expect(agentMd).toContain("反馈与示范事实边界");
    expect(agentMd).toContain("示例（虚构");
    expect(agentMd).toContain("【待补】");
    expect(agentMd).toContain("不得把“参与”升级为“主导");
    expect(agentMd).toContain("用户没有主动要示例时");

    const overlay = buildInterviewCoachOverlay({});
    expect(overlay).toContain("反馈与示范事实边界");
    expect(overlay).toContain("示例（虚构");
    expect(overlay).toContain("【待补】");
    expect(overlay).toContain("不得把“参与”升级为“主导");
  });

  it("treats active interview session state as the source of truth", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/lib/agent/registry/agents/interview-agent.ts"),
      "utf-8",
    );

    expect(source).toContain("面试会话状态优先级");
    expect(source).toContain("Active Interview Session");
    expect(source).toContain("planSnapshot");
    expect(source).toContain("questionGraph");
    expect(source).toContain("transcript");
    expect(source).toContain("不要重新生成整套题目计划");
    expect(source).toContain("不要要求用户重新粘贴");
    expect(source).toContain("不能静默切换");
  });
});
