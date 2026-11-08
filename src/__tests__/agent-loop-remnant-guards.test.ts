import { describe, expect, it } from "vitest";
import { generalAgent } from "@/lib/agent/registry/agents/general-agent";
import { isInternalFailureNotice } from "@/lib/agent/run-recovery-message";
import { projectAgentMessages } from "@/lib/agent/surface-projection";
import { extractAssistantToolProtocols, safeAssistantText } from "@/lib/agent/assistant-text-projection";
import { mergeServerTranscript } from "@/lib/agent/transcript-merge";

describe("removed browser loop remnants", () => {
  it("does not put the legacy <<TOOL>> protocol back into the general agent prompt", async () => {
    const prompt = await generalAgent.buildSystemPrompt({
      careerDNA: "",
      agentKnowledge: "",
      currentMessages: [],
    });
    expect(prompt).not.toContain("<<TOOL>>");
    expect(prompt).not.toContain("每次回复第一行是工具调用");
    expect(prompt).not.toContain("评估JD/分析职位 → evaluate_jd");
  });

  it("strips the legacy <<TOOL>> protocol from visible assistant text", () => {
    const visible = safeAssistantText('前文\n<<TOOL>>scan_portals\n{"query":"AI"}\n<</TOOL>>\n后文');
    expect(visible).toContain("前文");
    expect(visible).toContain("后文");
    expect(visible).not.toContain("<<TOOL>>");
    expect(visible).not.toContain("scan_portals");
  });

  it("flags an unfinished legacy tool block as incomplete instead of showing it", () => {
    const parsed = extractAssistantToolProtocols('<<TOOL>>scan_portals\n{"query":"AI"}');
    expect(parsed.invalid).toBe(true);
    expect(parsed.text).toBe("");
  });

  it("treats loop diagnostics as internal failure notices", () => {
    for (const message of [
      "工具连续失败 2 次",
      "工具自动重试达到上限（2 次）",
      "达到处理上限（5/5）",
      "模型回复未完整生成，已停止本轮输出，请重试。",
      "模型返回的工具调用协议不完整，未执行操作，请重试。",
      "模型未返回可展示的答案或有效工具调用，请重试。",
      "模型回复包含敏感凭据，已阻止展示，请重试。",
      "Resume diagnosis model returned an empty response",
    ]) {
      expect(isInternalFailureNotice(message), message).toBe(true);
    }
  });

  it("keeps run recovery status out of the user transcript", () => {
    const projected = projectAgentMessages([
      { role: "user", content: "继续", timestamp: "2026-11-08T00:00:00.000Z" },
      {
        role: "assistant",
        content: "已查看 Agent run #abc 的运行状态。快照版本：3，事件游标：42。",
        timestamp: "2026-11-08T00:00:01.000Z",
        toolName: "agent_run_status",
        toolResult: { recoveryKey: "agent-run-recovery:abc" },
      },
      {
        role: "assistant",
        content: "真正的业务回复。",
        timestamp: "2026-11-08T00:00:02.000Z",
      },
    ]);
    expect(projected.map((message) => message.content)).toEqual(["继续", "真正的业务回复。"]);
  });

  it("drops stale recovery bubbles during server transcript merge", () => {
    const local = [
      { role: "user", content: "继续", timestamp: "2026-11-08T00:00:00.000Z" },
      {
        role: "assistant",
        content: "已查看 Agent run #abc 的运行状态。",
        timestamp: "2026-11-08T00:00:01.000Z",
        toolName: "agent_run_status",
      },
    ];
    const server = [
      { role: "user", content: "继续", timestamp: "2026-11-08T00:00:00.000Z" },
      { role: "assistant", content: "最终回复。", timestamp: "2026-11-08T00:00:02.000Z" },
    ];
    const merged = mergeServerTranscript(local, server);
    expect(merged.map((message) => message.content)).toEqual(["继续", "最终回复。"]);
  });
});
