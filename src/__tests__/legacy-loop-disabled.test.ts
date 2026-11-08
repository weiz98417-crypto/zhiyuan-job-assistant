import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST as agentChat } from "@/app/api/agent/chat/route";
import { POST as think } from "@/app/api/agent/think/route";
import { POST as chatStream } from "@/app/api/chat/stream/route";
import { POST as orchestration } from "@/app/api/agent/orchestration/route";
import { POST as context } from "@/app/api/agent/context/route";

const previous = process.env.AGENT_LEGACY_LOOP_ENABLED;

beforeEach(() => {
  delete process.env.AGENT_LEGACY_LOOP_ENABLED;
});

afterAll(() => {
  if (previous === undefined) delete process.env.AGENT_LEGACY_LOOP_ENABLED;
  else process.env.AGENT_LEGACY_LOOP_ENABLED = previous;
});

describe("legacy browser agent loop endpoints", () => {
  it.each([
    ["agent chat", agentChat, "/api/agent/chat"],
    ["think proxy", think, "/api/agent/think"],
    ["chat stream", chatStream, "/api/chat/stream"],
    ["orchestration", orchestration, "/api/agent/orchestration"],
    ["context assembly", context, "/api/agent/context"],
  ])("disables %s by default", async (_label, handler, path) => {
    const response = await handler(new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
    }));
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ success: false, code: "LEGACY_LOOP_DISABLED" });
  });
});
