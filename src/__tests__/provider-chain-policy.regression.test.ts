import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, streamChat, type ModelChainEntry } from "@/lib/ai/model-gateway";

const encoder = new TextEncoder();

function okStream(): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { status: 200 });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.KEY_A;
  delete process.env.KEY_B;
});

describe("ticket 06: provider chain policy", () => {
  it("throws on an explicit empty chain instead of silently falling back (stream)", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    await expect(streamChat({ messages: [{ role: "user", content: "hi" }], stream: true, chain: [] }))
      .rejects.toThrow("模型链为空");
  });

  it("throws on an explicit empty chain instead of silently falling back (complete)", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    await expect(complete({ messages: [{ role: "user", content: "hi" }], stream: false, chain: [] }))
      .rejects.toThrow("模型链为空");
  });

  it("uses the default chain when chain is undefined", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const fetchMock = vi.fn<typeof fetch>(async () => okStream());
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ messages: [{ role: "user", content: "hi" }], stream: true });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("api.deepseek.com");
  });

  it("orders the preferred model first and resolves its key by entry.keyEnv", async () => {
    process.env.KEY_A = "a-key";
    process.env.KEY_B = "b-key";
    const chain: ModelChainEntry[] = [
      { provider: "a", model: "model-a", url: "https://a.test/chat", keyEnv: "KEY_A" },
      { provider: "b", model: "model-b", url: "https://b.test/chat", keyEnv: "KEY_B" },
    ];
    const fetchMock = vi.fn<typeof fetch>(async () => okStream());
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ messages: [{ role: "user", content: "hi" }], stream: true, chain, preferredModel: "model-b" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://b.test/chat");
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer b-key");
  });

  it("keeps the chain when preferredModel matches no entry", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const fetchMock = vi.fn<typeof fetch>(async () => okStream());
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ messages: [{ role: "user", content: "hi" }], stream: true, preferredModel: "nonexistent" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("api.deepseek.com");
  });
});