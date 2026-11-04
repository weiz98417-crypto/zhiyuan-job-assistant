/**
 * 小米 MiMo 语音服务端客户端(spec 39):TTS(白桦,按句)与 ASR(整段转写)。
 * key 只在本模块读取;调用方(路由)拿不到 key 本身。
 * 实测契约(2026-10-06 冒烟):POST {MIMO_BASE_URL}/chat/completions,
 * TTS 非流式音频在 choices[0].message.audio.data(base64 wav);
 * ASR 音频走 content[{type:"input_audio",input_audio:{data:"data:audio/wav;base64,…"}}]。
 */
import crypto from "node:crypto";

import { TTS_MAX_CHARS } from "@/lib/voice/sentence-split";
const ASR_MAX_BASE64_CHARS = 8_000_000; // ≈ 单次回答 120s 上限的量级护栏
const MIN_AUDIBLE_PEAK = 0.002;
const MIN_AUDIBLE_RMS = 0.0005;
const CACHE_MAX = 50;

export class MimoVoiceUnavailableError extends Error {
  constructor(message = "语音服务未配置(MIMO_API_KEY 缺失)") {
    super(message);
    this.name = "MimoVoiceUnavailableError";
  }
}

export class MimoVoiceUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MimoVoiceUpstreamError";
  }
}

function requireKey(): string {
  const key = process.env.MIMO_API_KEY?.trim();
  if (!key) throw new MimoVoiceUnavailableError();
  return key;
}

function baseUrl(): string {
  return (process.env.MIMO_BASE_URL || "https://api.xiaomimimo.com/v1").replace(/\/$/, "");
}

function ttsVoice(): string {
  return process.env.MIMO_TTS_VOICE || "白桦";
}

/** 语音路由共享错误映射(spec 39 评审:503 未配置/400 上游文案/500 兜底)。 */
export function mapVoiceRouteError(error: unknown): import("next/server").NextResponse {
  const { NextResponse } = require("next/server") as typeof import("next/server");
  if (error instanceof MimoVoiceUnavailableError) {
    return NextResponse.json({ success: false, error: error.message }, { status: 503 });
  }
  if (error instanceof MimoVoiceUpstreamError) {
    return NextResponse.json({ success: false, error: error.message }, { status: 400 });
  }
  console.error("voice route error:", error instanceof Error ? error.message : error);
  return NextResponse.json({ success: false, error: "语音服务失败" }, { status: 500 });
}

export function isVoiceConfigured(): boolean {
  return Boolean(process.env.MIMO_API_KEY?.trim());
}

function requireAudibleWav(audioBase64: string): void {
  const bytes = Buffer.from(audioBase64, "base64");
  if (bytes.length < 44 || bytes.readUInt32LE(4) + 8 !== bytes.length
    || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new MimoVoiceUpstreamError("音频格式无效");
  }
  let format: { encoding: number; channels: number; sampleRate: number; blockAlign: number } | null = null;
  let dataOffset = -1;
  let dataLength = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const chunkLength = bytes.readUInt32LE(offset + 4);
    if (offset + 8 + chunkLength > bytes.length) throw new MimoVoiceUpstreamError("音频格式无效");
    const chunk = bytes.toString("ascii", offset, offset + 4);
    if (chunk === "fmt " && chunkLength >= 16 && !format) {
      format = {
        encoding: bytes.readUInt16LE(offset + 8), channels: bytes.readUInt16LE(offset + 10),
        sampleRate: bytes.readUInt32LE(offset + 12), blockAlign: bytes.readUInt16LE(offset + 20),
      };
    }
    if (chunk === "data" && dataOffset < 0) {
      dataOffset = offset + 8;
      dataLength = chunkLength;
    }
    offset += 8 + chunkLength + (chunkLength % 2);
  }
  if (!format || format.encoding !== 1 || format.channels < 1 || format.sampleRate < 1 || format.blockAlign !== format.channels * 2
    || dataOffset < 0 || dataLength < format.blockAlign || dataLength % format.blockAlign !== 0) {
    throw new MimoVoiceUpstreamError("音频格式无效");
  }
  let sumSquares = 0;
  let peak = 0;
  const sampleCount = dataLength / 2;
  for (let index = 0; index < sampleCount; index++) {
    const amplitude = Math.abs(bytes.readInt16LE(dataOffset + index * 2) / 32768);
    sumSquares += amplitude * amplitude;
    peak = Math.max(peak, amplitude);
  }
  const rms = Math.sqrt(sumSquares / sampleCount);
  if (peak < MIN_AUDIBLE_PEAK || rms < MIN_AUDIBLE_RMS) {
    throw new MimoVoiceUpstreamError("未检测到有效语音内容");
  }
}

/** TTS 音频 LRU 缓存(同文本+音色不重合成;省免费额度,重播零成本)。 */
const ttsCache = new Map<string, { audioBase64: string; format: string }>();

function cacheGet(key: string): { audioBase64: string; format: string } | undefined {
  const hit = ttsCache.get(key);
  if (!hit) return undefined;
  ttsCache.delete(key);
  ttsCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, value: { audioBase64: string; format: string }): void {
  ttsCache.set(key, value);
  if (ttsCache.size > CACHE_MAX) {
    ttsCache.delete(ttsCache.keys().next().value as string);
  }
}

/** 按句合成(非流式;整段 TTS SSE 流式留给打断升级,见 spec 39 评审记录)。 */
export async function mimoTts(text: string): Promise<{ audioBase64: string; format: string; cached: boolean }> {
  const trimmed = text.trim();
  if (!trimmed) throw new MimoVoiceUpstreamError("TTS 文本为空");
  if (trimmed.length > TTS_MAX_CHARS) throw new MimoVoiceUpstreamError(`TTS 单次最多 ${TTS_MAX_CHARS} 字(按句切分后调用)`);

  const key = crypto.createHash("sha256").update(`${ttsVoice()}:${trimmed}`).digest("hex");
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };

  const response = await fetch(`${baseUrl()}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${requireKey()}` },
    body: JSON.stringify({
      model: process.env.MIMO_TTS_MODEL || "mimo-v2.5-tts",
      messages: [{ role: "assistant", content: trimmed }],
      audio: { format: "mp3", voice: ttsVoice() },
      stream: false,
      max_tokens: 4000,
    }),
  });
  if (!response.ok) {
    throw new MimoVoiceUpstreamError(`MiMo TTS ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload = await response.json() as { choices?: Array<{ message?: { audio?: { data?: string } } }> };
  const audioBase64 = payload.choices?.[0]?.message?.audio?.data || "";
  if (!audioBase64) throw new MimoVoiceUpstreamError("MiMo TTS 返回为空音频");

  const value = { audioBase64, format: "mp3" };
  cacheSet(key, value);
  return { ...value, cached: false };
}

/** 整段转写(回合制 MVP;wav/mp3,浏览器端 16k mono wav 由录音器编码)。 */
export async function mimoAsr(audioBase64: string, format: "wav" | "mp3" = "wav"): Promise<string> {
  if (!audioBase64) throw new MimoVoiceUpstreamError("音频为空");
  if (audioBase64.length > ASR_MAX_BASE64_CHARS) throw new MimoVoiceUpstreamError("音频过长(单次回答 ≤120 秒)");
  requireKey();
  if (format === "wav") requireAudibleWav(audioBase64);

  const response = await fetch(`${baseUrl()}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${requireKey()}` },
    body: JSON.stringify({
      model: process.env.MIMO_ASR_MODEL || "mimo-v2.5-asr",
      messages: [{
        role: "user",
        content: [{ type: "input_audio", input_audio: { data: `data:audio/${format};base64,${audioBase64}`, format } }],
      }],
      asr_options: { language: "zh" },
    }),
  });
  if (!response.ok) {
    throw new MimoVoiceUpstreamError(`MiMo ASR ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return (payload.choices?.[0]?.message?.content || "").trim();
}

