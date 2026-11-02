import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import pg from "pg";

const baseUrl = process.argv[2];
assert.match(baseUrl || "", /^http:\/\/127\.0\.0\.1:\d+$/);
const fixture = JSON.parse(fs.readFileSync(".private/fix23/browser-fixture.json", "utf8"));
const databaseUrl = new URL(fixture.connectionString);
assert.equal(databaseUrl.hostname, "127.0.0.1");
assert.equal(databaseUrl.port, "45441");
assert.match(fixture.databaseName, /^fix23_browser_\d+_[a-f0-9]{8}$/);
assert.equal(databaseUrl.pathname, "/" + fixture.databaseName);
const database = new pg.Client({ connectionString: fixture.connectionString });
await database.connect();
const browser = await chromium.launch({ executablePath: process.env.FIX23_CHROMIUM_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const context = await browser.newContext({ locale: "zh-CN" });
await context.tracing.start({ screenshots: true, snapshots: true });
const report = { batch: fixture.batch, productionTouched: false, scenarios: [], errors: [], sourceHashes: fixture.sourceHashes };
const page = await context.newPage();
page.setDefaultTimeout(45_000);
page.on("pageerror", error => report.errors.push(error.message));
async function geometry() {
  return page.evaluate(() => {
    const input = document.querySelector("textarea");
    const send = document.querySelector('button[aria-label="发送消息"]');
    const form = input.closest("form");
    const bounds = element => { const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height }; };
    return { input: bounds(input), send: bounds(send), form: bounds(form), clientHeight: input.clientHeight, scrollHeight: input.scrollHeight, overflowY: getComputedStyle(input).overflowY, documentHeight: document.documentElement.scrollHeight, pageY: window.scrollY, viewportHeight: window.innerHeight };
  });
}
try {
  await page.goto(baseUrl + "/login");
  await page.waitForFunction(() => Array.from(document.querySelectorAll("input")).some(input => Object.keys(input).some(key => key.startsWith("__reactProps$"))));
  await page.getByPlaceholder("输入用户名").fill(fixture.users.a.username);
  await page.getByPlaceholder("输入密码").fill(fixture.users.a.password);
  const loginResponse = page.waitForResponse(response => response.url().endsWith("/api/auth/login") && response.request().method() === "POST");
  await page.getByRole("button", { name: "登 录", exact: true }).click();
  assert.equal((await loginResponse).status(), 200);
  await page.waitForURL(baseUrl + "/");
  await page.goto(baseUrl + "/agent?sessionId=" + fixture.sessionId);
  const composer = page.getByRole("textbox", { name: "消息内容" });
  await composer.waitFor();
  await page.waitForFunction(() => !document.querySelector("textarea").disabled);
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 1280, height: 600 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => { localStorage.setItem("zhiyuan-theme", theme); document.documentElement.classList.toggle("dark", theme === "dark"); }, theme);
      for (const lines of [30, 100]) {
        const scenario = { viewport, theme, lines };
        try {
          await composer.fill(Array.from({ length: lines }, (_, index) => "第" + index + "行：必须完整保留的用户草稿").join("\n"));
          await page.waitForFunction(() => document.querySelector("textarea").scrollHeight > 100);
          await page.waitForTimeout(80);
          scenario.geometry = await geometry();
          const measured = scenario.geometry;
          assert.ok(measured.documentHeight <= viewport.height + 1, "outer page scroll");
          assert.ok(measured.input.top >= 0 && measured.input.bottom <= viewport.height, "input outside viewport");
          assert.ok(measured.send.top >= 0 && measured.send.bottom <= viewport.height, "send outside viewport");
          assert.ok(measured.input.left >= 0 && measured.input.right <= viewport.width, "input horizontally clipped");
          assert.ok(measured.scrollHeight > measured.clientHeight, "long input has no internal scroll");
          assert.match(measured.overflowY, /auto|scroll/, "long input overflow is not scrollable");
          const values = await composer.evaluate(element => { element.scrollTop = element.scrollHeight; return { scrollTop: element.scrollTop, length: element.value.split("\n").length }; });
          assert.ok(values.scrollTop > 0);
          assert.equal(values.length, lines);
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          assert.equal((await geometry()).pageY, 0);
          scenario.status = "pass";
        } catch (error) { scenario.status = "fail"; scenario.error = error.message; }
        report.scenarios.push(scenario);
      }
      await composer.fill("");
      await page.screenshot({ path: path.join(fixture.directory, "scroll-" + viewport.width + "-" + viewport.height + "-" + theme + ".png") });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await composer.focus();
  await page.keyboard.press("Control+k");
  await page.getByRole("button", { name: /FIX23实际长会话/ }).waitFor();
  assert.equal(await page.getByText("B账号私密会话", { exact: true }).count(), 0);
  await page.keyboard.press("Escape");
  await composer.evaluate(element => { if (document.activeElement !== element) throw new Error("palette did not restore focus"); });
  report.palette = "pass";
  await page.goto(baseUrl + "/settings");
  await page.getByLabel("姓名", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.workbenchScrollLock || ""), "");
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), "hidden");
  report.scrollRelease = "pass";
  await page.goto(baseUrl + "/profile");
  await page.getByRole("button", { name: "编辑技能" }).click();
  const skillDialog = page.getByRole("dialog", { name: "编辑核心技能" });
  await skillDialog.waitFor();
  assert.deepEqual(await skillDialog.getByRole("slider").evaluateAll(elements => elements.map(element => element.value)), ["0", "50", "100", "0"]);
  assert.equal(await skillDialog.getByRole("slider").nth(3).getAttribute("aria-valuetext"), "未知");
  await skillDialog.getByRole("button", { name: "解锁 FIX23技能0" }).click();
  await skillDialog.getByRole("button", { name: "保存", exact: true }).click();
  await skillDialog.waitFor({ state: "hidden" });
  const savedProfile = (await database.query("SELECT data_json FROM profiles WHERE user_id=$1", [fixture.users.a.id])).rows[0].data_json;
  const savedSkills = (typeof savedProfile === "string" ? JSON.parse(savedProfile) : savedProfile).skills;
  assert.equal(savedSkills[0].proficiency, 0);
  assert.equal(savedSkills[0].source, "auto");
  assert.equal(savedSkills[3].proficiency, null);
  await page.reload();
  await page.getByRole("button", { name: "编辑技能" }).click();
  await skillDialog.getByRole("button", { name: "锁定 FIX23技能0" }).waitFor();
  await skillDialog.getByRole("button", { name: "取消", exact: true }).click();
  report.skills = "zero and unknown preserved; unlock persists through reload and independent PG";
  const beforeSessions = Number((await database.query("SELECT COUNT(*) FROM sessions")).rows[0].count);
  const failCV = route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, error: "FIX23 injected read failure" }) });
  await page.route("**/api/cv/data", failCV);
  await page.goto(baseUrl + "/cv");
  await page.getByRole("button", { name: "重试读取简历" }).waitFor();
  assert.equal(await page.getByText("FIX23_OWNER_A_CANONICAL_CV", { exact: true }).count(), 0);
  await page.unroute("**/api/cv/data", failCV);
  await page.getByRole("button", { name: "重试读取简历" }).click();
  await page.getByText("FIX23_OWNER_A_CANONICAL_CV", { exact: true }).first().waitFor();
  await page.route("**/api/cv/data", failCV);
  await page.goto(baseUrl + "/interview");
  await page.getByRole("alert").filter({ hasText: "简历读取失败" }).waitFor();
  assert.ok(await page.getByRole("button", { name: "开始模拟", exact: true }).isDisabled());
  assert.equal(Number((await database.query("SELECT COUNT(*) FROM sessions")).rows[0].count), beforeSessions);
  assert.equal(Number((await database.query("SELECT COUNT(*) FROM agent_runs")).rows[0].count), 0);
  await page.unroute("**/api/cv/data", failCV);
  await page.getByRole("button", { name: "刷新素材" }).click();
  await page.getByText("已读取当前简历", { exact: true }).waitFor();
  assert.ok(await page.getByRole("button", { name: "开始模拟", exact: true }).isEnabled());
  const admitted = page.waitForResponse(response => response.url().endsWith("/api/agent/runs") && response.request().method() === "POST");
  await page.getByRole("button", { name: "开始模拟", exact: true }).click();
  await page.waitForURL(/\/agent\?sessionId=\d+/);
  const interviewId = Number(new URL(page.url()).searchParams.get("sessionId"));
  const interview = (await database.query("SELECT interview_state_json FROM sessions WHERE id=$1 AND user_id=$2", [interviewId, fixture.users.a.id])).rows[0];
  assert.ok(JSON.stringify(interview).includes("FIX23_OWNER_A_CANONICAL_CV"));
  assert.ok(JSON.stringify(interview).includes("本人JD要求"));
  assert.equal(Number((await database.query("SELECT COUNT(*) FROM sessions")).rows[0].count), beforeSessions + 1);
  assert.equal((await admitted).status(), 201);
  const runs = (await database.query("SELECT user_id,session_id FROM agent_runs")).rows;
  assert.deepEqual(runs, [{ user_id: fixture.users.a.id, session_id: String(interviewId) }]);
  report.cvReadiness = "503 blocks launch with zero session writes; retry launches using exact owned materials";
  await page.goto(baseUrl + "/fix23-layout");
  await page.getByRole("button", { name: "开始流式", exact: true }).waitFor();
  report.controlledLayout = [];
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 1280, height: 600 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
      await page.getByRole("button", { name: "开始流式", exact: true }).click();
      const messageViewport = page.locator('div.overflow-y-auto').filter({ has: page.locator('[data-role="assistant"]') }).last();
      await messageViewport.waitFor();
      await messageViewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await messageViewport.hover();
      await page.mouse.wheel(0, -1800);
      await page.waitForTimeout(160);
      const before = await messageViewport.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight, client: element.clientHeight }));
      assert.ok(before.top + before.client < before.height - 100, "test did not move away from the bottom");
      await page.getByRole("button", { name: "下一片段", exact: true }).click();
      await page.waitForTimeout(160);
      const after = await messageViewport.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight }));
      assert.ok(after.height > before.height, "controlled stream did not grow");
      assert.ok(Math.abs(after.top - before.top) < 3, "stream steals the user's scroll position");
      await page.getByRole("button", { name: "停止回复", exact: true }).click();
      await page.getByRole("button", { name: "查看分析", exact: true }).click();
      const canvas = page.getByRole("dialog", { name: "分析面板" });
      await canvas.waitFor();
      assert.ok(await canvas.evaluate(element => element.contains(document.activeElement)));
      await canvas.getByRole("button", { name: "最大化（工作台全屏）" }).click();
      await canvas.getByRole("button", { name: "还原", exact: true }).click();
      await page.keyboard.press("Escape");
      await canvas.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "查看分析", exact: true }).evaluate(element => {
        if (document.activeElement !== element && document.activeElement?.tagName !== "TEXTAREA") throw new Error("canvas did not return to the trigger or composer");
      });
      report.controlledLayout.push({ viewport, theme, before, after, status: "pass" });
    }
  }
  const cv = (await database.query("SELECT data_json FROM cv_data WHERE user_id=$1", [fixture.users.a.id])).rows[0].data_json;
  assert.deepEqual(typeof cv === "string" ? JSON.parse(cv) : cv, fixture.cv);
  report.persistence = "failed material read creates no session/run; successful retry creates exactly one owned session/run; CV unchanged";
  const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  report.hashesMatch = Object.entries(fixture.sourceHashes).every(([file, expected]) => digest(file) === expected && digest(path.join(file.startsWith("src/") ? fixture.appDirectory : path.join(fixture.directory, "frozen-harness"), file)) === expected);
  assert.ok(report.hashesMatch, "tested source differs from current source");
  assert.deepEqual(report.errors, []);
} catch (error) { report.failure = error.stack; }
finally {
  await context.tracing.stop({ path: path.join(fixture.directory, "trace.zip") });
  await browser.close();
  await database.end();
  fs.writeFileSync(path.join(fixture.directory, "browser-report.json"), JSON.stringify(report, null, 2));
}
const failures = report.scenarios.filter(scenario => scenario.status !== "pass");
console.log(JSON.stringify({ batch: fixture.batch, scenarios: report.scenarios.length, failed: failures.length, firstFailure: failures[0], failure: report.failure, hashesMatch: report.hashesMatch }));
if (failures.length || report.failure || report.scenarios.length !== 20) process.exitCode = 1;
