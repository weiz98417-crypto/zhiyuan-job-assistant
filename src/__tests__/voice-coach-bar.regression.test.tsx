// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceCoachBar } from "@/components/agent/assistant-ui/VoiceCoachBar";

const fetchMock = vi.fn();
const getUserMediaMock = vi.fn();
const stopTrackMock = vi.fn();
const closeContextMock = vi.fn(async (): Promise<void> => undefined);

class TestAudioContext {
  static instances: TestAudioContext[] = [];
  static sampleRate = 16_000;
  sampleRate = TestAudioContext.sampleRate;
  destination = {};
  close = closeContextMock;
  processor = {
    connect: vi.fn(), disconnect: vi.fn(),
    onaudioprocess: null as ((event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) | null,
  };
  constructor() { TestAudioContext.instances.push(this); }
  createMediaStreamSource() { return { connect: vi.fn(), disconnect: vi.fn() }; }
  createScriptProcessor() { return this.processor; }
  createGain() { return { connect: vi.fn(), gain: { value: 0 } }; }
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  closeContextMock.mockResolvedValue(undefined);
  TestAudioContext.instances = [];
  TestAudioContext.sampleRate = 16_000;
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("AudioContext", TestAudioContext);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: getUserMediaMock } });
  fetchMock.mockResolvedValue({ json: async () => ({ success: true, data: { enabled: true } }) });
  getUserMediaMock.mockResolvedValue({ getTracks: () => [{ stop: stopTrackMock }] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("voice recording lifecycle", () => {
  it.each(["", "   "])("does not submit a conversation turn for a blank ASR response %j", async (text) => {
    const onSendTranscript = vi.fn();
    fetchMock.mockImplementation(async (url: string) => ({
      json: async () => ({ success: true, data: url.endsWith("asr") ? { text } : { enabled: true } }),
    }));
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    TestAudioContext.instances[0].processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.25, -0.25]) } });
    fireEvent.pointerUp(button);
    expect(await screen.findByText("未识别到语音内容")).toBeTruthy();
    expect(onSendTranscript).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(1);
  });

  it("does not call ASR for zero PCM or low noise", async () => {
    const onSendTranscript = vi.fn();
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    TestAudioContext.instances[0].processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.0001, -0.0001]) } });
    fireEvent.pointerUp(button);
    expect(await screen.findByText("未检测到有效语音内容，请靠近麦克风后重试")).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(0);
    expect(onSendTranscript).not.toHaveBeenCalled();
  });

  it("keeps text fallback visible when play rejects twice or resolves without playback", async () => {
    const playMock = vi.fn().mockRejectedValue(new Error("autoplay blocked"));
    class RejectedAudio {
      paused = true;
      onplaying: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = playMock;
      pause = vi.fn();
      constructor(_source: string) {}
    }
    vi.stubGlobal("Audio", RejectedAudio);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("config")) return { json: async () => ({ success: true, data: { enabled: true } }) };
      return { json: async () => ({ success: true, data: { audioBase64: "UklJRg==" } }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="你好。" onSendTranscript={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /语音模式/ }));
    expect(await screen.findByText("语音播放失败，已保留文字回复")).toBeTruthy();
    expect(playMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("正在播报…")).toBeNull();
  });

  it("retries one rejected playback and clears the error when the retry really starts", async () => {
    let attempts = 0;
    class RetryAudio {
      paused = true;
      onplaying: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = vi.fn(async () => {
        attempts++;
        if (attempts === 1) throw new Error("autoplay blocked once");
        this.paused = false;
        this.onplaying?.();
        this.onended?.();
      });
      pause = vi.fn();
      constructor(_source: string) {}
    }
    vi.stubGlobal("Audio", RetryAudio);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("config")) return { json: async () => ({ success: true, data: { enabled: true } }) };
      return { json: async () => ({ success: true, data: { audioBase64: "UklJRg==" } }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="你好。" onSendTranscript={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /语音模式/ }));
    await waitFor(() => expect(attempts).toBe(2));
    expect(screen.queryByText("语音播放失败，已保留文字回复")).toBeNull();
  });

  it("shows a TTS 429 as a text fallback without claiming playback", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("config")) return { json: async () => ({ success: true, data: { enabled: true } }) };
      return { json: async () => ({ success: false, error: "语音服务暂时繁忙(429)" }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="你好。" onSendTranscript={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /语音模式/ }));
    expect(await screen.findByText("语音服务暂时繁忙(429)")).toBeTruthy();
    expect(screen.queryByText("正在播报…")).toBeNull();
  });

  it("does not create audio after voice mode is disabled while TTS is pending", async () => {
    let resolveTts!: () => void;
    const tts = new Promise<void>((resolve) => { resolveTts = resolve; });
    const audioConstructor = vi.fn();
    class LateAudio {
      constructor(_source: string) { audioConstructor(); }
    }
    vi.stubGlobal("Audio", LateAudio);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("config")) return { json: async () => ({ success: true, data: { enabled: true } }) };
      await tts;
      return { json: async () => ({ success: true, data: { audioBase64: "UklJRg==" } }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="你好。" onSendTranscript={vi.fn()} />);
    const toggle = await screen.findByRole("button", { name: /语音模式/ });
    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole("button", { name: /语音模式开/ }));
    resolveTts();
    await act(async () => {});
    expect(audioConstructor).not.toHaveBeenCalled();
  });

  it("stops at the 120 second limit and ignores a later pointer release", async () => {
    const onSendTranscript = vi.fn();
    fetchMock.mockImplementation(async (url: string) => ({
      json: async () => ({ success: true, data: url.endsWith("asr") ? { text: "SQL核对" } : { enabled: true } }),
    }));
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    vi.useFakeTimers();
    await act(async () => { fireEvent.pointerDown(button); });
    TestAudioContext.instances[0].processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.25, -0.25]) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(119_999); });
    expect(stopTrackMock).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(stopTrackMock).toHaveBeenCalledOnce();
    expect(onSendTranscript).toHaveBeenCalledExactlyOnceWith("SQL核对");
    fireEvent.pointerUp(button);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(1);
  });

  it("freezes recorded samples at release and submits only once across repeated stop events", async () => {
    let finishClose!: () => void;
    closeContextMock.mockReturnValueOnce(new Promise<void>((resolve) => { finishClose = resolve; }));
    const onSendTranscript = vi.fn();
    let uploaded: Buffer | undefined;
    fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.endsWith("asr")) {
        uploaded = Buffer.from(JSON.parse(String(options?.body)).audioBase64, "base64");
        return { json: async () => ({ success: true, data: { text: "SQL核对" } }) };
      }
      return { json: async () => ({ success: true, data: { enabled: true } }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    const capture = TestAudioContext.instances[0].processor.onaudioprocess!;
    capture({ inputBuffer: { getChannelData: () => new Float32Array([0.25, -0.25]) } });
    fireEvent.pointerUp(button);
    fireEvent.pointerCancel(button);
    fireEvent.lostPointerCapture(button);
    capture({ inputBuffer: { getChannelData: () => new Float32Array([1, 1, 1]) } });
    await act(async () => { finishClose(); });
    await waitFor(() => expect(onSendTranscript).toHaveBeenCalledOnce());
    expect(uploaded?.readUInt32LE(40)).toBe(4);
    expect([uploaded?.readInt16LE(44), uploaded?.readInt16LE(46)]).toEqual([8191, -8192]);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(1);
    expect(closeContextMock).toHaveBeenCalledOnce();
    expect(stopTrackMock).toHaveBeenCalledOnce();
  });

  it("does not upload after unmount while the audio context is closing", async () => {
    let finishClose!: () => void;
    closeContextMock.mockReturnValueOnce(new Promise<void>((resolve) => { finishClose = resolve; }));
    const onSendTranscript = vi.fn();
    const view = render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    TestAudioContext.instances[0].processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array([0.25]) } });
    fireEvent.pointerUp(button);
    view.unmount();
    await act(async () => { finishClose(); });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(0);
    expect(onSendTranscript).not.toHaveBeenCalled();
    expect(stopTrackMock).toHaveBeenCalledOnce();
  });

  it("does not upload or send an empty recording", async () => {
    const onSendTranscript = vi.fn();
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    fireEvent.pointerUp(button);
    expect(await screen.findByText("未采集到录音，请按住说话后重试")).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("asr"))).toHaveLength(0);
    expect(onSendTranscript).not.toHaveBeenCalled();
    expect(stopTrackMock).toHaveBeenCalledOnce();
  });

  it("uploads all 85 sequential PCM blocks as 7.2 seconds instead of averaging them as channels", async () => {
    TestAudioContext.sampleRate = 48_000;
    const onSendTranscript = vi.fn();
    let uploaded: Buffer | undefined;
    fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.endsWith("asr")) {
        uploaded = Buffer.from(JSON.parse(String(options?.body)).audioBase64, "base64");
        return { json: async () => ({ success: true, data: { text: "我协助需求分析和SQL核对，团队把周报处理从五小时降低到两小时。" } }) };
      }
      return { json: async () => ({ success: true, data: { enabled: true } }) };
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    const context = TestAudioContext.instances[0];
    for (let block = 0; block < 85; block++) {
      const samples = new Float32Array(block === 84 ? 1536 : 4096).fill(block % 2 === 0 ? 0.25 : -0.25);
      context.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
    }
    fireEvent.pointerUp(button);
    await waitFor(() => expect(onSendTranscript).toHaveBeenCalledOnce());
    expect(uploaded?.length).toBe(230_444);
    expect(uploaded!.toString("ascii", 0, 4)).toBe("RIFF");
    expect(uploaded!.readUInt16LE(22)).toBe(1);
    expect(uploaded!.readUInt32LE(24)).toBe(16_000);
    expect(uploaded!.readUInt32LE(40)).toBe(230_400);
    expect([0, 1366, 2731].map((frame) => uploaded!.readInt16LE(44 + frame * 2))).toEqual([8191, -8192, 8191]);
    expect(onSendTranscript).toHaveBeenCalledWith("我协助需求分析和SQL核对，团队把周报处理从五小时降低到两小时。");
  });

  it("keeps the recording button enabled so pointer release stops the microphone", async () => {
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    await screen.findByRole("button", { name: "松开结束作答" });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.pointerUp(button);
    await waitFor(() => expect(stopTrackMock).toHaveBeenCalledOnce());
  });

  it("releases a microphone acquired after the pointer has already been released", async () => {
    let resolveStream!: (stream: { getTracks: () => Array<{ stop: typeof stopTrackMock }> }) => void;
    getUserMediaMock.mockReturnValue(new Promise((resolve) => { resolveStream = resolve; }));
    render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "按住说话" });
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    await act(async () => { resolveStream({ getTracks: () => [{ stop: stopTrackMock }] }); });
    expect(stopTrackMock).toHaveBeenCalledOnce();
    expect(closeContextMock).not.toHaveBeenCalled();
  });

  it("releases a microphone acquired after unmount without sending a transcript", async () => {
    const onSendTranscript = vi.fn();
    let resolveStream!: (stream: { getTracks: () => Array<{ stop: typeof stopTrackMock }> }) => void;
    getUserMediaMock.mockReturnValue(new Promise((resolve) => { resolveStream = resolve; }));
    const view = render(<VoiceCoachBar streaming={false} lastAssistantText="" onSendTranscript={onSendTranscript} />);
    fireEvent.pointerDown(await screen.findByRole("button", { name: "按住说话" }));
    view.unmount();
    await act(async () => { resolveStream({ getTracks: () => [{ stop: stopTrackMock }] }); });
    expect(stopTrackMock).toHaveBeenCalledOnce();
    expect(onSendTranscript).not.toHaveBeenCalled();
  });

  it("handles TTS network failure with visible feedback", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("config")) return { json: async () => ({ success: true, data: { enabled: true } }) };
      throw new Error("Network disconnected");
    });
    render(<VoiceCoachBar streaming={false} lastAssistantText="你好。" onSendTranscript={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /语音模式/ }));
    expect(await screen.findByText(/语音播报失败/)).toBeTruthy();
  });
});
