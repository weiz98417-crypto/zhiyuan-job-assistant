import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { test, type Browser } from "@e2e-dev/web";
import { credentials, expect } from "e2e";

const fixture = JSON.parse(fs.readFileSync(".private/fix14/fixture.json", "utf8"));
const sentence = "我协助需求分析和SQL核对，团队把周报处理从五小时降低到两小时。";
type Run = { id: string; conversationId: number; userId: string; status: string };
type SessionResponse = { data: { id: number; messages_json: string } };
type RunResponse = { data: { run: Run } };

function save(name: string, data: unknown) {
  fs.writeFileSync(path.join(fixture.directory, name + ".json"), JSON.stringify(data, null, 2));
}

async function request<Body>(browser: Browser, route: string, body?: unknown) {
  return browser.evaluate(async (serialized) => {
    const input = JSON.parse(String(serialized)) as { route: string; body?: unknown };
    const response = await fetch(input.route, input.body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.body),
    });
    return { status: response.status, body: await response.json() };
  }, JSON.stringify({ route, body })) as Promise<{ status: number; body: Body }>;
}

async function decodedAudio(browser: Browser, audio: string) {
  return browser.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
    const context = new AudioContext({ sampleRate: 16_000 });
    try {
      const buffer = await context.decodeAudioData(bytes.buffer);
      const samples = buffer.getChannelData(0);
      let squares = 0;
      let peak = 0;
      for (const sample of samples) {
        squares += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
      return { duration: buffer.duration, sampleRate: buffer.sampleRate, frames: buffer.length,
        channels: buffer.numberOfChannels, rms: Math.sqrt(squares / samples.length), peak };
    } finally { await context.close(); }
  }, audio);
}

function knownFacts(text: string) {
  const normalized = text.normalize("NFKC").replace(/[\s，,。.!！?？；;：:、]/g, "");
  return {
    assisted: /我(?:主要)?协助(?:了)?需求分析/.test(normalized) && !/我(?:独立)?(?:主导|负责|完成)/.test(normalized),
    sql: /SQL(?:核对|核验)/i.test(normalized),
    team: /团队(?:把|将)?周报/.test(normalized),
    reduction: /(?:从|由)(?:五|5)(?:个)?小时(?:降低|降|减少|缩短|压缩)(?:到|至|为)(?:两|二|2)(?:个)?小时/.test(normalized),
  };
}

async function installKnownSource(browser: Browser, audio: string) {
  await browser.addInitScript((base64) => {
    const NativeAudioContext = window.AudioContext;
    const state = window as unknown as { fix14Source: {
      context: AudioContext; source: AudioBufferSourceNode; stream: MediaStream;
      duration: number; ended: boolean; endedAt: number; started: boolean;
    }; fix14Recorders: AudioContext[] };
    state.fix14Recorders = [];
    window.AudioContext = new Proxy(NativeAudioContext, {
      construct(target, args) {
        const context = new target(...args as [AudioContextOptions?]);
        state.fix14Recorders.push(context);
        return context;
      },
    });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const context = new NativeAudioContext();
      const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const destination = context.createMediaStreamDestination();
      source.connect(destination);
      state.fix14Source = { context, source, stream: destination.stream, duration: buffer.duration, ended: false, endedAt: 0, started: false };
      source.onended = () => { state.fix14Source.ended = true; state.fix14Source.endedAt = Date.now(); };
      return destination.stream;
    } });
  }, audio);
}

async function recordSource(browser: Browser) {
  const microphone = browser.locator('button[aria-label="按住说话"]');
  await expect(microphone).toBeVisible();
  const bounds = await microphone.boundingBox();
  if (!bounds) throw new Error("Recording control has no bounds");
  await browser.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await browser.mouse.down();
  await expect(browser.locator('button[aria-label="松开结束作答"]')).toBeVisible();
  const started = await browser.evaluate(async () => {
    const state = window as unknown as { fix14Source: {
      context: AudioContext; source: AudioBufferSourceNode; duration: number; started: boolean;
    }; fix14Recorders: AudioContext[] };
    const recording = state.fix14Recorders.map((context) => ({ state: context.state, sampleRate: context.sampleRate }));
    if (state.fix14Source.started) throw new Error("Known audio was already started");
    await state.fix14Source.context.resume();
    state.fix14Source.started = true;
    state.fix14Source.source.start(state.fix14Source.context.currentTime + 0.15);
    return { sourceDuration: state.fix14Source.duration, recording, recorderResumedByHarness: false };
  });
  await expect.poll(() => browser.evaluate(() => {
    const state = window as unknown as { fix14Source: { ended: boolean; endedAt: number } };
    return state.fix14Source.ended && Date.now() - state.fix14Source.endedAt >= 250;
  }), { timeout: 30_000, interval: 100 }).toBe(true);
  await browser.mouse.up();
  return started;
}

async function stopSource(browser: Browser) {
  await browser.mouse.up();
  return browser.evaluate(async () => {
    const state = window as unknown as { fix14Source?: {
      context: AudioContext; stream: MediaStream;
    }; fix14Recorders?: AudioContext[] };
    const source = state.fix14Source;
    const tracks = source?.stream.getTracks().map((track) => track.readyState) || [];
    const recorders = state.fix14Recorders?.map((context) => context.state) || [];
    source?.stream.getTracks().forEach((track) => track.stop());
    if (source && source.context.state !== "closed") await source.context.close();
    return { tracks, recorders };
  });
}

test("FIX-14 actual recording retains known Chinese facts and sends one turn into its original conversation", async ({ app, screen, browser }) => {
  const evidence: Record<string, unknown> = { batch: fixture.batch, sourceHashes: fixture.sourceHashes,
    syntheticMediaStream: true, physicalMicrophoneTested: false, asrResponseReplaced: false };
  let outbound = "";
  let outboundCount = 0;
  try {
    await app.open("/login");
    await screen.getByPlaceholder("输入用户名").fill(credentials.user("voiceOwner").username);
    await screen.getByPlaceholder("输入密码").fill(credentials.user("voiceOwner").password);
    await screen.getByRole("button", "登 录").tap();
    await expect(browser).toHaveURL("/");
    await expect(screen.getByRole("heading", "今日手账", { level: 1 })).toBeVisible();
    const identity = await request<{ id: string }>(browser, "/api/users/me");
    expect(identity.body.id).toBe(fixture.user.id);
    const tts = await request<{ data: { audioBase64: string } }>(browser, "/api/interview/voice/tts", { text: sentence });
    expect(tts.status).toBe(200);
    const sourceAudio = tts.body.data.audioBase64 as string;
    const sourceBytes = Buffer.from(sourceAudio, "base64");
    fs.writeFileSync(path.join(fixture.directory, "known-source.mp3"), sourceBytes);
    const source = await decodedAudio(browser, sourceAudio);
    expect(source.duration).toBeGreaterThan(2);
    expect(source.rms).toBeGreaterThan(0.0005);
    evidence.source = { sentence, ...source, sha256: createHash("sha256").update(sourceBytes).digest("hex") };
    await installKnownSource(browser, sourceAudio);
    const created = await request<SessionResponse>(browser, "/api/sessions", { title: "FIX-14 known audio " + fixture.batch });
    const decoy = await request<SessionResponse>(browser, "/api/sessions", { title: "FIX-14 untouched conversation " + fixture.batch });
    expect(created.status).toBe(201);
    expect(decoy.status).toBe(201);
    const sessionId = created.body.data.id;
    evidence.sessionId = sessionId;
    await browser.goto("/agent?sessionId=" + sessionId);
    await expect.poll(() => browser.evaluate(() => window.fetch.toString().includes("X-CSRF-Token"))).toBe(true);
    await browser.route(/\/api\/interview\/voice\/asr$/, async (route) => {
      const body = JSON.parse(route.request.postData || "{}");
      expect(body.format).toBe("wav");
      outboundCount++;
      outbound = body.audioBase64;
      fs.writeFileSync(path.join(fixture.directory, "actual-upload-" + outboundCount + ".wav"), Buffer.from(outbound, "base64"));
      await route.continue();
    });
    const asrPending = browser.waitForResponse(/\/api\/interview\/voice\/asr$/, { timeout: 60_000 })
      .then(async (response) => ({ status: response.status, body: await response.json<{ data: { text: string } }>() }));
    const runPending = browser.waitForResponse(/\/api\/agent\/runs$/, { timeout: 90_000 })
      .then(async (response) => ({ status: response.status, body: await response.json<RunResponse>() }));
    evidence.recording = await recordSource(browser);
    const asr = await asrPending;
    evidence.asr = asr;
    expect(asr.status).toBe(200);
    const recognized = asr.body.data.text as string;
    const facts = knownFacts(recognized);
    evidence.facts = facts;
    expect(Object.values(facts).every(Boolean)).toBe(true);
    const bytes = Buffer.from(outbound, "base64");
    const captured = await decodedAudio(browser, outbound);
    evidence.upload = { ...captured, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), count: outboundCount };
    expect(outboundCount).toBe(1);
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
    expect(bytes.readUInt16LE(22)).toBe(1);
    expect(bytes.readUInt32LE(24)).toBe(16_000);
    expect(bytes.readUInt16LE(34)).toBe(16);
    expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
    expect(captured.frames).toBe((bytes.length - 44) / 2);
    expect(captured.duration).toBeGreaterThanOrEqual(source.duration - 0.2);
    expect(captured.duration).toBeLessThan(source.duration + 3);
    expect(captured.rms / source.rms).toBeGreaterThan(0.1);
    expect(captured.rms / source.rms).toBeLessThan(10);
    expect(captured.peak).toBeGreaterThan(0.005);
    const accepted = await runPending;
    evidence.accepted = accepted;
    expect([200, 201]).toContain(accepted.status);
    const runId = accepted.body.data.run.id;
    expect(accepted.body.data.run.conversationId).toBe(sessionId);
    let run: Run | undefined;
    await expect.poll(async () => {
      const response = await request<RunResponse>(browser, "/api/agent/runs/" + runId);
      run = response.body.data.run;
      return ["succeeded", "waiting_user", "failed", "cancelled", "paused"].includes(run.status);
    }, { timeout: 240_000, interval: 1000 }).toBe(true);
    evidence.completedRun = run;
    expect(run).toMatchObject({ userId: fixture.user.id, conversationId: sessionId, status: "succeeded" });
    const readback = await request<SessionResponse>(browser, "/api/sessions/" + sessionId);
    evidence.readback = readback;
    const messages = JSON.parse(readback.body.data.messages_json);
    expect(messages.filter((message: { role: string; content: string }) => message.role === "user" && message.content === recognized.trim())).toHaveLength(1);
    const other = await request<SessionResponse>(browser, "/api/sessions/" + decoy.body.data.id);
    expect(JSON.parse(other.body.data.messages_json)).toHaveLength(0);
    await expect(browser.locator('[data-role="user"]')).toContainText(recognized.trim());
    const media = await stopSource(browser);
    evidence.media = media;
    expect(media.tracks).toEqual(["ended"]);
    expect(media.recorders?.[0]).toBe("closed");
    await browser.reload();
    await expect(browser.locator('[data-role="user"]')).toContainText(recognized.trim());
    const empty = await request<SessionResponse>(browser, "/api/sessions", { title: "FIX-14 empty ASR " + fixture.batch });
    const emptySessionId = empty.body.data.id;
    await browser.goto("/agent?sessionId=" + emptySessionId);
    await browser.unroute(/\/api\/interview\/voice\/asr$/);
    await browser.route(/\/api\/interview\/voice\/asr$/, async (route) => {
      await route.fulfill({ status: 200, json: { success: true, data: { text: "   " } } });
    });
    let forbiddenRunRequests = 0;
    await browser.route(/\/api\/agent\/runs$/, async (route) => {
      if (route.request.method === "POST") forbiddenRunRequests++;
      await route.continue();
    });
    await recordSource(browser);
    await expect(screen.getByText("未识别到语音内容")).toBeVisible();
    const emptyReadback = await request<SessionResponse>(browser, "/api/sessions/" + emptySessionId);
    evidence.emptyAsr = { controlledResponse: true, forbiddenRunRequests, sessionId: emptySessionId, readback: emptyReadback };
    expect(JSON.parse(emptyReadback.body.data.messages_json)).toHaveLength(0);
    expect(forbiddenRunRequests).toBe(0);
  } catch (error) {
    evidence.error = String(error);
    throw error;
  } finally {
    evidence.finalMedia = await stopSource(browser);
    save("voice-recording-evidence", evidence);
  }
});
