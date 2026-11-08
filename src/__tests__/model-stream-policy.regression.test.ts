import { afterEach, describe, expect, it, vi } from "vitest";
import { complete, parseToolCallStream, streamChat } from "@/lib/ai/model-gateway";

const encoder = new TextEncoder();

function sseResponse(frames: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function pacedResponse(frames: string[], gapMs: number): Response {
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, gapMs));
      if (i >= frames.length) { controller.close(); return; }
      controller.enqueue(encoder.encode(frames[i++]));
    },
  });
  return new Response(stream, { status: 200 });
}

function hangingAfterFirstFrame(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"段0"}}]}\n\n'));
    },
    pull() {
      return new Promise(() => {});
    },
  });
  return new Response(stream, { status: 200 });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete process.env.DEEPSEEK_API_KEY;
});

describe("ticket 05: model stream policy", () => {
  it("does not cut a long stream at 60s (layered idle, no absolute timer)", async () => {
    vi.useFakeTimers();
    const frames: string[] = [];
    for (let k = 0; k < 35; k++) frames.push(`data: {"choices":[{"delta":{"content":"段${k} "}}]}\n\n`);
    frames.push('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    frames.push("data: [DONE]\n\n");
    // 38 pulls × 2s ≈ 76s of fake elapsed time, well past the old 60s absolute cutoff.
    const promise = parseToolCallStream(pacedResponse(frames, 2000));
    for (let k = 0; k < frames.length + 1; k++) await vi.advanceTimersByTimeAsync(2000);
    const parsed = await promise;
    expect(parsed.text).toContain("段34");
    expect(parsed.finishReason).toBe("stop");
    expect(parsed.truncated).toBe(false);
    expect(parsed.incomplete).toBe(false);
  });

  it("fails fast on semantic idle and keeps partial text", async () => {
    vi.useFakeTimers();
    const promise = parseToolCallStream(hangingAfterFirstFrame(), undefined, { idleMs: 90_000 });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(90_000);
    const parsed = await promise;
    expect(parsed.text).toBe("段0");
    expect(parsed.incomplete).toBe(true);
    expect(parsed.timeoutPhase).toBe("idle");
  });

  it("fires first-delta timeout when only keep-alive/empty frames arrive", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": keep-alive\n\n"));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'));
      },
      pull() { return new Promise(() => {}); },
    });
    const promise = parseToolCallStream(new Response(stream, { status: 200 }), undefined, { firstDeltaMs: 120_000 });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    const parsed = await promise;
    expect(parsed.text).toBe("");
    expect(parsed.incomplete).toBe(true);
    expect(parsed.timeoutPhase).toBe("first-delta");
  });

  it("keeps partial content on finish_reason=length without erroring", async () => {
    const parsed = await parseToolCallStream(sseResponse([
      'data: {"choices":[{"delta":{"content":"部分回答"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    expect(parsed.text).toBe("部分回答");
    expect(parsed.finishReason).toBe("length");
    expect(parsed.truncated).toBe(true);
    expect(parsed.incomplete).toBe(false);
  });

  it("never executes half-streamed tool calls (invalid arguments)", async () => {
    const parsed = await parseToolCallStream(sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"search","arguments":"{\\"q\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    expect(parsed.toolCalls).toEqual([]);
    expect(parsed.incomplete).toBe(true);
  });

  it("returns complete tool calls when arguments parse and the stream ends normally", async () => {
    const parsed = await parseToolCallStream(sseResponse([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"search","arguments":"{\\"q\\":\\"hi\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ]));
    expect(parsed.toolCalls).toHaveLength(1);
    expect(parsed.toolCalls[0].name).toBe("search");
    expect(parsed.incomplete).toBe(false);
  });

  it("treats EOF without [DONE]/finish_reason as incomplete", async () => {
    const parsed = await parseToolCallStream(sseResponse([
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
    ]));
    expect(parsed.text).toBe("hi");
    expect(parsed.finishReason).toBe("");
    expect(parsed.incomplete).toBe(true);
  });

  it("exposes reasoning_tokens from the usage frame", async () => {
    const parsed = await parseToolCallStream(sseResponse([
      'data: {"choices":[{"delta":{"content":"答案"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30,"completion_tokens_details":{"reasoning_tokens":8}}}\n\n',
      "data: [DONE]\n\n",
    ]));
    expect(parsed.usage).toEqual({ promptTokens: 10, completionTokens: 20, totalTokens: 30, reasoningTokens: 8 });
  });
});

describe("ticket 05: thinking default and CoT leak guard", () => {
  it("defaults streaming requests to thinking disabled", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const fetchMock = vi.fn<typeof fetch>(async () => sseResponse(["data: [DONE]\n\n"]));
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ messages: [{ role: "user", content: "hi" }], stream: true });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { thinking?: { type?: string } };
    expect(body.thinking?.type).toBe("disabled");
  });

  it("honors an explicit thinking enabled on the stream path", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const fetchMock = vi.fn<typeof fetch>(async () => sseResponse(["data: [DONE]\n\n"]));
    vi.stubGlobal("fetch", fetchMock);
    await streamChat({ messages: [{ role: "user", content: "hi" }], stream: true, thinking: { type: "enabled" } });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { thinking?: { type?: string } };
    expect(body.thinking?.type).toBe("enabled");
  });

  it("never promotes reasoning_content to the answer in complete()", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "", reasoning_content: "secret chain of thought" }, finish_reason: "length" }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await complete({ messages: [{ role: "user", content: "hi" }], stream: false });
    expect(result.text).toBe("");
  });
});

describe("ticket 05: retry policy", () => {
  it("retries a 500 and succeeds on the next attempt", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) return new Response("server error", { status: 500 });
      return sseResponse(["data: [DONE]\n\n"]);
    });
    vi.stubGlobal("fetch", fetchMock);
    const promise = streamChat({ messages: [{ role: "user", content: "hi" }], stream: true });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await promise;
    expect(result.response.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("does not retry a 401", async () => {
    process.env.DEEPSEEK_API_KEY = "test-key";
    let calls = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      calls += 1;
      return new Response("unauthorized", { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(streamChat({ messages: [{ role: "user", content: "hi" }], stream: true })).rejects.toThrow();
    expect(calls).toBe(1);
  });
});