import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function read(relative: string): string {
  return readFileSync(path.join(process.cwd(), relative), "utf8");
}

describe("user-visible chat copy", () => {
  it("does not expose run ids, worker jargon, or duplicate send-failure prompts", () => {
    const hook = read("src/components/agent/use-agent-conversation.tsx");
    expect(hook).not.toContain("Agent run #");
    expect(hook).not.toContain("这条消息暂时未确认送达");
    expect(hook).not.toContain("Worker 会在安全位置停止");
  });

  it("does not render raw ISO timestamps in the rollback banner", () => {
    const toolbar = read("src/components/agent/AgentRunToolbar.tsx");
    expect(toolbar).not.toContain("updated:");
    expect(toolbar).toContain("部分：");
  });
});
