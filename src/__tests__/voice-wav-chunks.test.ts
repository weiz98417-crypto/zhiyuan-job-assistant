import { describe, expect, it } from "vitest";
import { encodeWav16k, encodeWavChunks16k } from "@/lib/voice/wav-encode";

async function readWav(blob: Blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
  expect(bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(22)).toBe(1);
  expect(bytes.readUInt32LE(24)).toBe(16_000);
  expect(bytes.readUInt32LE(28)).toBe(32_000);
  expect(bytes.readUInt16LE(32)).toBe(2);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.readUInt32LE(40) + 44).toBe(bytes.length);
  const samples = Array.from({ length: (bytes.length - 44) / 2 }, (_, frame) => bytes.readInt16LE(44 + frame * 2));
  return { bytes, samples };
}

describe("sequential recording WAV output", () => {
  it.each([8_000, 16_000, 44_100, 48_000, 96_000])("preserves one second and amplitude at %i Hz with an uneven tail", async (sampleRate) => {
    const chunks: Float32Array[] = [];
    for (let offset = 0; offset < sampleRate; offset += 4096) {
      chunks.push(new Float32Array(Math.min(4096, sampleRate - offset)).fill(0.5));
    }
    const { samples } = await readWav(encodeWavChunks16k(chunks, sampleRate));
    expect(samples).toHaveLength(16_000);
    expect(new Set(samples)).toEqual(new Set([16_383]));
  });

  it("retains opposite phase blocks in chronological order while parallel stereo still cancels", async () => {
    const positive = new Float32Array([0.25, 0.5, 1]);
    const negative = new Float32Array([-0.25, -0.5, -1]);
    const sequence = await readWav(encodeWavChunks16k([positive, negative], 16_000));
    const stereo = await readWav(encodeWav16k([positive, negative], 16_000));
    expect(sequence.samples).toEqual([8191, 16_383, 32_767, -8192, -16_384, -32_768]);
    expect(stereo.samples).toEqual([0, 0, 0]);
    expect(Array.from(positive)).toEqual([0.25, 0.5, 1]);
    expect(Array.from(negative)).toEqual([-0.25, -0.5, -1]);
  });

  it("resamples across tiny block boundaries without losing fractional frames or the final short block", async () => {
    const { samples } = await readWav(encodeWavChunks16k([
      new Float32Array([0, 0.1, 0.2]),
      new Float32Array(),
      new Float32Array([0.3]),
      new Float32Array([0.4, 0.5, 0.6, 0.7, 0.8]),
    ], 44_100));
    expect(samples).toEqual([0, 9031, 18_062]);
  });

  it("retains the complete 120 second recording including its final sample", async () => {
    const chunks = Array.from({ length: 1407 }, (_, block) => new Float32Array(block === 1406 ? 1024 : 4096).fill(0.25));
    chunks[1406][1021] = -0.5;
    const { bytes, samples } = await readWav(encodeWavChunks16k(chunks, 48_000));
    expect(bytes.length).toBe(3_840_044);
    expect(samples).toHaveLength(1_920_000);
    expect(samples[0]).toBe(8191);
    expect(samples.at(-1)).toBe(-16_384);
  });

  it("produces a valid empty WAV for zero samples", async () => {
    const { bytes, samples } = await readWav(encodeWavChunks16k([], 16_000));
    expect(bytes.length).toBe(44);
    expect(samples).toEqual([]);
  });
});
