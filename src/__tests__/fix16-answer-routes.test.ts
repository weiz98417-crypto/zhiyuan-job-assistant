import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as agentChat } from "@/app/api/agent/chat/route";
import { POST as think } from "@/app/api/agent/think/route";
import { POST as chatStream } from "@/app/api/chat/stream/route";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("FIX-16 HTTP answer boundaries", () => {
  beforeEach(() => { vi.stubEnv("AGENT_LEGACY_LOOP_ENABLED", "1"); });
  it("retains native tool calls when the accompanying text contains only hidden reasoning", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix16-model");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "<think>FIX16_PRIVATE</think>",
      tool_calls: [{ index: 0, id: "native-read", function: { name: "read_file", arguments: '{"path":"我的简历"}' } }] } }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
    const response = await think(new Request("http://localhost/api/agent/think", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "读取我的简历" }] }) }));
    const text = await response.text();
    expect(text).toContain('"type":"tool_calls"');
    expect(text).toContain('"id":"native-read"');
    expect(text).not.toContain('"type":"error"');
    expect(text).not.toContain("FIX16_PRIVATE");
  });
  it.each([agentChat, think, chatStream])("filters fragmented model content at every chat endpoint", async (post) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix16-model");
    const encoder = new TextEncoder();
    const deltas = ["<th", "ink>FIX16_PRIVATE</think>", "公开答案。", "\n```xml\n<think>literal code</think>\n```"];
    const frames = deltas.map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({ start(controller) {
      for (let index = 0; index < frames.length; index += 7) controller.enqueue(encoder.encode(frames.slice(index, index + 7)));
      controller.close();
    } }), { headers: { "Content-Type": "text/event-stream" } })));
    const response = await post(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "继续" }] }) }));
    const text = await response.text();
    expect(text).not.toContain("FIX16_PRIVATE");
    expect(text).toContain("公开答案。");
    expect(text).toContain("literal code");
  });

  it.each([agentChat, think, chatStream])("rejects a protocol-only or credential answer without successful completion", async (post) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix16-model");
    for (const content of ["<think>FIX16_PRIVATE</think>", "sk-fix16_dummy_credential_not_a_real_key"]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
      const response = await post(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "继续" }] }) }));
      let text = "";
      let failed = false;
      try { text = await response.text(); } catch { failed = true; }
      expect(text).not.toContain("FIX16_PRIVATE");
      expect(text).not.toContain("dummy_credential");
      expect(failed || text.includes('"type":"error"')).toBe(true);
    }
  });

  it("filters the agent chat non-streaming fallback", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix16-model");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ message: { content: "<think>FIX16_PRIVATE</think>公开答案。" } }] })));
    const response = await agentChat(new Request("http://localhost/api/agent/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "继续" }] }) }));
    expect(await response.text()).toContain('"content":"公开答案。"');
  });
});
