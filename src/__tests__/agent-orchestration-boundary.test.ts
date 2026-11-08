import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getCurrentUserMock = vi.hoisted(() => vi.fn());
const getProfileDnaSummaryMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/agent/load-agent-md", () => ({
  loadAgentMD: vi.fn(() => ({ body: "general soul" })),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: getCurrentUserMock,
}));

vi.mock("@/lib/agent/runtime/agent-read-service", () => ({
  getAgentReadService: vi.fn(() => ({
    getProfileDnaSummary: getProfileDnaSummaryMock,
  })),
}));

// Hermetic: the classifier previously hit the real DeepSeek endpoint (8s timeout window),
// which made this file flaky under full-suite parallelism. Fail fast to the regex fallback.
vi.mock("@/lib/ai/model-gateway", () => ({
  complete: vi.fn(async () => {
    throw new Error("hermetic test: LLM classification unavailable");
  }),
  getThinkModelChain: vi.fn(() => []),
}));

describe("Agent orchestration browser boundary", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_LEGACY_LOOP_ENABLED", "1");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    getCurrentUserMock.mockResolvedValue({ userId: "user-1" });
    getProfileDnaSummaryMock.mockResolvedValue("career dna");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the client page away from the server orchestrator graph", () => {
    const pageSource = readFileSync(
      path.join(process.cwd(), "src/components/agent/use-agent-conversation.tsx"),
      "utf8",
    );
    const chatSource = readFileSync(
      path.join(process.cwd(), "src/components/agent/AgentChat.tsx"),
      "utf8",
    );

    expect(pageSource).toContain('from "@/lib/agent/orchestrator/client"');
    expect(pageSource).not.toContain('from "@/lib/agent/orchestrator"');
    expect(pageSource).not.toContain('from "@/lib/agent/loop/remote-runner"');
    expect(pageSource).not.toContain('from "@/lib/agent/loop/client-runner"');
    expect(chatSource).not.toContain('from "@/lib/agent/registry"');
  });
  it("excludes old messages and profile enrichment on a current-input-only request", async () => {
    const { POST } = await import("@/app/api/agent/orchestration/route");
    getProfileDnaSummaryMock.mockClear();
    const response = await POST(new Request("http://localhost/api/agent/orchestration", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ forcedAgentId: "general",
        content: "这轮不读资料，直接回答23000乘12", messages: [{ role: "user", content: "OLD_PRIVATE_SENTINEL" }] }) }));
    const result = await response.json();
    expect(response.status).toBe(200);
    expect(JSON.stringify(result)).not.toMatch(/career dna|OLD_PRIVATE_SENTINEL/);
    expect(getProfileDnaSummaryMock).not.toHaveBeenCalled();
    expect(result.data.toolWhitelist).not.toContain("get_profile");
  }, 30_000);

  it("returns serializable agent metadata and all exposed tools for general mode", async () => {
    const { POST } = await import("@/app/api/agent/orchestration/route");
    const response = await POST(new Request("http://localhost/api/agent/orchestration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "帮我规划下一步",
        messages: [{ role: "user", content: "帮我规划下一步" }],
        forcedAgentId: "general",
      }),
    }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.success).toBe(true);
    expect(payload.data.agent).toMatchObject({
      id: "general",
      name: "通用助手",
    });
    expect(payload.data.agent).not.toHaveProperty("buildSystemPrompt");
    expect(payload.data.agent).not.toHaveProperty("intentPatterns");
    expect(payload.data.toolWhitelist.length).toBeGreaterThan(0);
    expect(payload.data.tools.length).toBe(payload.data.toolWhitelist.length);
    expect(payload.data.systemPrompt).toContain("career dna");
    expect(getProfileDnaSummaryMock).toHaveBeenCalledWith({ userId: "user-1" });
    // Route module graph takes >10s under full-suite parallelism; a timeout here would
    // leave a dangling POST that consumes the next test's mockRejectedValueOnce.
  }, 30_000);

  it("rejects orchestration metadata requests without an authenticated principal", async () => {
    getCurrentUserMock.mockRejectedValueOnce(new Error("unauthorized"));
    const { POST } = await import("@/app/api/agent/orchestration/route");
    const response = await POST(new Request("http://localhost/api/agent/orchestration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "hello",
        messages: [{ role: "user", content: "hello" }],
      }),
    }));

    expect(response.status).toBe(401);
  }, 30_000);
});
