import fs from "node:fs";
import path from "node:path";
import { test, type Browser } from "@e2e-dev/web";
import { credentials, expect } from "e2e";

const fixture = JSON.parse(fs.readFileSync(".private/fix16/fixture.json", "utf8"));
async function request<Body>(browser: Browser, route: string, body?: unknown) {
  return browser.evaluate(async (serialized) => {
    const input = JSON.parse(serialized) as { route: string; body?: unknown };
    const response = await fetch(input.route, input.body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.body) });
    return { status: response.status, body: await response.json() };
  }, JSON.stringify({ route, body })) as Promise<{ status: number; body: Body }>;
}

test("FIX-16 browser history, HTTP streams and Worker tools share a safe visible answer", async ({ app, screen, browser }) => {
  const evidence: Record<string, unknown> = { batch: fixture.batch, sourceHashes: fixture.sourceHashes, provider: "isolated-controlled-fault-provider", productionTouched: false };
  try {
    await app.open("/login");
    await screen.getByPlaceholder("输入用户名").fill(credentials.user("answerOwner").username);
    await screen.getByPlaceholder("输入密码").fill(credentials.user("answerOwner").password);
    await screen.getByRole("button", "登 录").tap();
    await expect(browser).toHaveURL("/");
    await browser.goto("/agent?sessionId=" + fixture.historySessionId);
    await expect(browser.locator('[data-role="assistant"]')).toContainText("历史公开结论。");
    await expect(browser.locator("pre code")).toContainText("<think>literal code</think>");
    const visibleHistory = await browser.evaluate(() => document.body.innerText);
    expect(visibleHistory).not.toContain("FIX16_HISTORY_PRIVATE");
    expect(visibleHistory).not.toContain("FIX16_HISTORY_PARAMETERS");
    await browser.reload();
    await expect(browser.locator('[data-role="assistant"]')).toContainText("历史公开结论。");
    expect(await browser.evaluate(() => document.body.innerText)).not.toContain("FIX16_HISTORY_PRIVATE");
    evidence.history = { sessionId: fixture.historySessionId, reloaded: true, codePreserved: true };
    await expect.poll(() => browser.evaluate(() => window.fetch.toString().includes("X-CSRF-Token"))).toBe(true);
    const streams = await browser.evaluate(async () => {
      const results = [];
      for (const route of ["/api/agent/chat", "/api/agent/think", "/api/chat/stream"]) {
        const response = await fetch(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "FIX16_STREAM" }] }) });
        results.push({ route, status: response.status, text: await response.text() });
      }
      return results;
    });
    for (const response of streams) {
      expect(response.status).toBe(200);
      expect(response.text).toContain("公开答案。");
      expect(response.text).toContain("literal code");
      expect(response.text).not.toContain("FIX16_STREAM_PRIVATE");
    }
    evidence.streams = streams;
    const created = await request<{ data: { id: number } }>(browser, "/api/sessions", { title: "FIX-16 actual tool " + fixture.batch });
    expect(created.status).toBe(201);
    const sessionId = created.body.data.id;
    const accepted = await request<{ data: { run: { id: string } } }>(browser, "/api/agent/runs", { requestId: "fix16-browser-" + fixture.batch + "-" + sessionId,
      conversationId: sessionId, input: { content: "请读取我的简历并告诉我个人概述原文，FIX16_READ_RESUME" } });
    expect([200, 201]).toContain(accepted.status);
    const runId = accepted.body.data.run.id;
    let status = "";
    await expect.poll(async () => {
      const response = await request<{ data: { run: { status: string } } }>(browser, "/api/agent/runs/" + runId);
      status = response.body.data.run.status;
      return ["succeeded", "failed", "waiting_user", "cancelled"].includes(status);
    }, { timeout: 120_000, interval: 500 }).toBe(true);
    evidence.run = { id: runId, status, sessionId };
    expect(status).toBe("succeeded");
    const events = await request<{ data: { events: Array<{ type: string; payload: { event?: Record<string, unknown> } }> } }>(browser, "/api/agent/runs/" + runId + "/events");
    const tool = events.body.data.events.find((event) => event.payload.event?.type === "tool_result");
    expect(tool?.payload.event).toMatchObject({ name: "read_file", success: true });
    expect(JSON.stringify(events.body)).not.toContain("DSML");
    evidence.events = events.body;
    await browser.goto("/agent?sessionId=" + sessionId);
    await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll('[data-role="assistant"]')]
      .filter((element) => element.textContent?.includes("简历原文说：我协助 SQL 核对。")).length)).toBe(1);
    expect(await browser.evaluate(() => document.body.innerText)).not.toContain("DSML");
    await browser.reload();
    await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll('[data-role="assistant"]')]
      .filter((element) => element.textContent?.includes("简历原文说：我协助 SQL 核对。")).length)).toBe(1);
    evidence.actualToolAnswer = "我协助 SQL 核对";
  } catch (error) { evidence.error = String(error); throw error; }
  finally { fs.writeFileSync(path.join(fixture.directory, "answer-evidence.json"), JSON.stringify(evidence, null, 2)); }
});
