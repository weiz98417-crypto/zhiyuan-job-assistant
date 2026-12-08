#!/usr/bin/env node
// 走查首败场景回归（11.1）：真实 Chromium + 真实 PostgreSQL。
//
// 前置：
//   - 应用已启动（默认 http://127.0.0.1:3411）
//   - 环境变量 DATABASE_URL 指向该应用使用的 Postgres
//   - E2E_USERNAME / E2E_PASSWORD 指向一个可用账号
//     （缺省时尝试读取 .private/walkthrough-2026-12-06/scripts/accounts.json 的 walk_admin）
//
// 运行：node scripts/remediation/run-walkthrough-regressions.mjs [--cold-start]
// 输出：每个场景的 checks 与 failed 列表；任一失败 exit 1。

import { readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import pg from "pg";

const BASE = (process.env.APP_BASE || "http://127.0.0.1:3411").replace(/\/$/, "");
const DATABASE_URL = process.env.DATABASE_URL || "";
const COLD_START = process.argv.includes("--cold-start");
const ONLY = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length) || "";

function localCredentials() {
  const explicitUser = process.env.E2E_USERNAME;
  const explicitPassword = process.env.E2E_PASSWORD;
  if (explicitUser && explicitPassword) return { username: explicitUser, password: explicitPassword };
  try {
    const accounts = JSON.parse(readFileSync(path.join(process.cwd(), ".private/walkthrough-2026-12-06/scripts/accounts.json"), "utf8"));
    const password = accounts.walk_admin;
    if (typeof password === "string" && password) return { username: "walk_admin", password };
  } catch {
    // Fall through to the explicit error below.
  }
  throw new Error("缺少 E2E_USERNAME/E2E_PASSWORD，且未找到本地 walk_admin 凭据");
}

const credentials = localCredentials();
const pool = DATABASE_URL ? new pg.Pool({ connectionString: DATABASE_URL, max: 2 }) : null;
const results = [];
let browser;

function record(name, checks, detail = {}) {
  const failed = Object.entries(checks).filter(([, value]) => value !== true).map(([key]) => key);
  results.push({ name, checks, detail, failed });
  console.log(`\n[${failed.length ? "FAIL" : "PASS"}] ${name}`);
  for (const [key, value] of Object.entries(checks)) console.log(`  ${value === true ? "✓" : "✗"} ${key}`);
  if (Object.keys(detail).length) console.log(`  detail: ${JSON.stringify(detail)}`);
}

async function dbUser() {
  if (!pool) throw new Error("DATABASE_URL is required for database assertions");
  const row = (await pool.query("SELECT id FROM users WHERE username=$1", [credentials.username])).rows[0];
  if (!row) throw new Error("测试账号不存在");
  return row.id;
}

async function counts(userId) {
  if (!pool) throw new Error("DATABASE_URL is required for database assertions");
  const one = async (table) => Number((await pool.query(`SELECT count(*)::int AS count FROM ${table} WHERE user_id=$1`, [userId])).rows[0].count);
  const profile = (await pool.query("SELECT history_json FROM profiles WHERE user_id=$1", [userId])).rows[0];
  const history = profile ? (Array.isArray(profile.history_json) ? profile.history_json : JSON.parse(profile.history_json || "[]")) : [];
  return {
    profileSignals: await one("profile_signals"),
    memoryCandidates: await one("memory_admission_candidates"),
    memoryFacts: await one("memory_facts"),
    memoryItems: await one("memory_items"),
    profileRows: await one("profiles"),
    historyEntries: history.length,
  };
}

async function login(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("输入用户名").fill(credentials.username);
  await page.getByPlaceholder("输入密码").fill(credentials.password);
  await page.getByRole("button", { name: "登 录" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(800);
}

async function openAgent(page) {
  await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
}

async function newConversation(page) {
  await page.getByRole("button", { name: "新建对话" }).first().click();
  await page.waitForTimeout(900);
}

function composer(page) {
  return page.getByRole("textbox", { name: "消息内容" });
}

async function sendAndWait(page, text, timeoutMs = 180_000) {
  const box = composer(page);
  await box.waitFor({ timeout: 30_000 });
  await box.click();
  await box.fill(text);
  await box.press("Enter");
  const stop = page.getByRole("button", { name: /停止回复/ });
  await stop.waitFor({ state: "visible", timeout: 30_000 }).catch(() => undefined);
  await stop.waitFor({ state: "hidden", timeout: timeoutMs }).catch(() => undefined);
  await page.waitForTimeout(1200);
  return page.locator("[data-role=assistant]").last().innerText().catch(() => "");
}

async function scenarioSessionSwitch(page) {
  const userId = await dbUser();
  const before = await counts(userId);
  let analyzeRequests = 0;
  const onRequest = (request) => {
    if (request.method() === "POST" && request.url().includes("/api/profile/analyze")) analyzeRequests += 1;
  };
  page.on("request", onRequest);
  try {
    await openAgent(page);
    for (let index = 0; index < 5; index += 1) await newConversation(page);
    const after = await counts(userId);
    record("P2-06 新建对话不触发画像分析", {
      zeroAnalyzeRequests: analyzeRequests === 0,
      historyUnchanged: after.historyEntries === before.historyEntries,
      profileRowsUnchanged: after.profileRows === before.profileRows,
    }, { analyzeRequests, before, after });
  } finally {
    page.off("request", onRequest);
  }
}

async function scenarioControlledCapture(page) {
  const userId = await dbUser();
  const batchCalls = [];
  const batchRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/data/signals/batch")) {
      batchRequests.push({ method: request.method(), body: request.postData()?.slice(0, 300) });
    }
  });
  const onResponse = async (response) => {
    if (!response.url().includes("/api/data/signals/batch")) return;
    batchCalls.push({ status: response.status(), body: await response.text().catch(() => "") });
  };
  page.on("response", onResponse);
  const before = await counts(userId);
  await openAgent(page);
  await newConversation(page);
  await sendAndWait(page, "不要修改简历，也不要保存。我以前在电商公司做数据分析，精通 SQL，带过三人团队。");
  await sendAndWait(page, "我精通 React，也做过数据看板。");
  // Close the guided run so the override starts a fresh turn instead of being
  // consumed as an answer to the pending question.
  await sendAndWait(page, "取消", 60_000).catch(() => undefined);
  const controlled = await counts(userId);
  const overrideReply = await sendAndWait(page, "现在允许保存画像，我精通 SQL。");
  let resumed = await counts(userId);
  for (let attempt = 0; attempt < 10 && resumed.profileSignals <= controlled.profileSignals; attempt += 1) {
    await page.waitForTimeout(500);
    resumed = await counts(userId);
  }
  record("P1-15 会话级“不要保存”零写入", {
    zeroSignals: controlled.profileSignals === before.profileSignals,
    zeroCandidates: controlled.memoryCandidates === before.memoryCandidates,
    zeroFacts: controlled.memoryFacts === before.memoryFacts,
    zeroIndex: controlled.memoryItems === before.memoryItems,
    explicitOverrideResumes: resumed.profileSignals > controlled.profileSignals,
  }, { before, controlled, resumed, overrideReply: overrideReply.slice(0, 300), batchCalls, batchRequests });
}

async function scenarioUnauthorizedSession(page) {
  const userId = await dbUser();
  const other = (await pool.query("SELECT id FROM users WHERE id<>$1 LIMIT 1", [userId])).rows[0];
  if (!other) {
    record("P2-23 无权会话提示", { otherUserExists: false }, { reason: "只有一个账号，跳过" });
    return;
  }
  const session = (await pool.query("INSERT INTO sessions (user_id,title,messages_json) VALUES ($1,'other owner session','[]') RETURNING id", [other.id])).rows[0];
  try {
    await page.goto(`${BASE}/agent?sessionId=${session.id}`, { waitUntil: "domcontentloaded" });
    const notice = page.getByText(/不存在.*权限|没有访问权限/).first();
    await notice.waitFor({ timeout: 30_000 }).catch(() => undefined);
    await page.waitForTimeout(1000);
    const composerEnabled = !(await page.locator("main textarea").isDisabled().catch(() => true));
    record("P2-23 无权会话提示与输入框恢复", {
      noticeVisible: await notice.isVisible().catch(() => false),
      redirectedAway: !page.url().includes(`sessionId=${session.id}`),
      composerEnabled,
    }, { url: page.url().replace(BASE, ""), otherSessionId: session.id });
  } finally {
    await pool.query("DELETE FROM sessions WHERE id=$1", [session.id]).catch(() => undefined);
  }
}

async function scenarioStopTerminal(page) {
  await openAgent(page);
  await newConversation(page);
  const box = composer(page);
  await box.click();
  await box.fill("请写一篇 3000 字以上的深度长文，主题是电商数据指标体系，分章节并举例。");
  await box.press("Enter");
  const stop = page.getByRole("button", { name: "停止回复" });
  await stop.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1800);
  await stop.click();
  const stopped = page.getByText("已停止生成。").first();
  await stopped.waitFor({ timeout: 25_000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
  record("P2-07 停止后显示已停止且控制条消失", {
    stoppedVisible: await stopped.isVisible().catch(() => false),
    noToolbar: (await page.locator('[data-testid="agent-run-toolbar"]').count()) === 0,
    noStopOrPause: (await page.getByRole("button", { name: /停止回复|暂停|恢复/ }).count()) === 0,
  });
}

async function scenarioReconnect(page) {
  await openAgent(page);
  await newConversation(page);
  const pattern = "**/api/agent/runs/*/events*";
  await page.route(pattern, (route) => route.abort());
  const box = composer(page);
  await box.click();
  await box.fill("请分五段解释什么是数据指标体系，每段不少于 100 字，最后给一个电商例子。");
  await box.press("Enter");
  const banner = page.getByText("连接中断，正在重连…").first();
  let bannerShown = false;
  try {
    await banner.waitFor({ timeout: 20_000 });
    bannerShown = true;
  } catch { bannerShown = false; }
  await page.unroute(pattern);
  let bannerCleared = false;
  try {
    await banner.waitFor({ state: "hidden", timeout: 25_000 });
    bannerCleared = true;
  } catch { bannerCleared = false; }
  const finished = await page.getByRole("button", { name: "停止回复" }).waitFor({ state: "hidden", timeout: 120_000 })
    .then(() => true, () => false);
  record("P2-17 断流提示与游标补齐", {
    bannerShown,
    bannerCleared,
    finished,
  });
}

async function scenarioPauseResume(page) {
  const userId = await dbUser();
  await openAgent(page);
  await newConversation(page);
  const box = composer(page);
  await box.click();
  await box.fill("请写一篇 3000 字以上的深度长文，主题是电商数据指标体系，分章节、举例并总结。");
  await box.press("Enter");
  const pause = page.getByRole("button", { name: "暂停", exact: true });
  let paused = false;
  try {
    await pause.waitFor({ timeout: 30_000 });
    await pause.click();
    paused = true;
  } catch { paused = false; }
  if (paused) {
    await page.waitForTimeout(1000);
    await page.getByRole("button", { name: "恢复", exact: true }).click({ timeout: 20_000 }).catch(() => undefined);
  }
  await page.getByRole("button", { name: "停止回复" }).waitFor({ state: "hidden", timeout: 180_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
  const mark = (await pool.query("SELECT max(created_at) AS at FROM agent_runs WHERE user_id=$1", [userId])).rows[0].at;
  const probeReply = await sendAndWait(page, "只回复：探活成功");
  let claimed = 0;
  for (let attempt = 0; attempt < 20 && claimed === 0; attempt += 1) {
    claimed = Number((await pool.query(
      "SELECT count(*)::int AS count FROM agent_runs WHERE user_id=$1 AND created_at > $2 AND status='succeeded'",
      [userId, mark],
    )).rows[0].count);
    if (claimed === 0) await page.waitForTimeout(1000);
  }
  record("P0-01 暂停后快速恢复仍能继续领取任务", {
    paused,
    workerStillClaims: claimed > 0,
    noStaleFailure: !/Stale Agent Run owner/.test(await page.locator("main").innerText()),
  }, { claimed, probeReply: probeReply.slice(0, 200) });
}

async function scenarioProfileConstraints(page) {
  const userId = await dbUser();
  const before = (await pool.query("SELECT data_json FROM profiles WHERE user_id=$1", [userId])).rows[0]?.data_json || {};
  await openAgent(page);
  await newConversation(page);
  const reply = await sendAndWait(page, "记住我的求职底线：杭州、底线14K、不接受996/大小周/外包，保存到画像", 240_000);
  const row = (await pool.query("SELECT data_json,goals_json FROM profiles WHERE user_id=$1", [userId])).rows[0];
  const data = typeof row?.data_json === "string" ? JSON.parse(row.data_json) : row?.data_json || {};
  const goals = typeof row?.goals_json === "string" ? JSON.parse(row.goals_json) : row?.goals_json || {};
  const run = (await pool.query("SELECT status FROM agent_runs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1", [userId])).rows[0];
  record("C23 求职底线直接保存到画像", {
    assistantConfirms: /已记录求职底线/.test(reply),
    citySaved: data?.preferences?.city === "杭州",
    salarySaved: Number(data?.preferences?.salaryTarget?.min) === 14000,
    exclusionsSaved: Array.isArray(goals?.dealBreakers) && ["996", "大小周", "外包"].every((value) => goals.dealBreakers.includes(value)),
    runSucceeded: run?.status === "succeeded",
  }, { beforeLength: JSON.stringify(before).length, dataKeys: Object.keys(data || {}), goals });
}

async function scenarioColdStart(page) {
  await openAgent(page);
  await newConversation(page);
  const messages = [
    "我 29 岁，在杭州，做电商数据 6 年，但完全没方向，也没有像样的简历。",
    "我只有 3 个月时间，之前主要做店铺日报、周报和双 11 复盘；Excel 和 SQL 每天用、独立做；Power BI 只做过一个练习 demo；Python 完全没学过。",
  ];
  const replies = [];
  for (const text of messages) {
    await sendAndWait(page, text);
    replies.push((await page.locator("[data-role=assistant]").last().innerText()).slice(0, 500));
  }
  await sendAndWait(page, "请把刚才这些能力分级记录到画像：Excel/SQL 熟练、Power BI 仅 demo、Python 没学过。");
  const finalText = await page.locator("[data-role=assistant]").last().innerText();
  const combined = replies.join("\n") + finalText;
  const userId = await dbUser();
  const profileRow = (await pool.query("SELECT data_json FROM profiles WHERE user_id=$1", [userId])).rows[0];
  const profileData = typeof profileRow?.data_json === "string" ? JSON.parse(profileRow.data_json || "{}") : (profileRow?.data_json || {});
  const skills = Array.isArray(profileData.skills) ? profileData.skills : [];
  const bySkill = new Map(skills.map((skill) => [String(skill.name || "").toLowerCase(), skill]));
  record("LF-04 冷启动画像记录不再失败", {
    noTaskFailure: !/本次任务未成功完成|这次自我定位引导没有完成/.test(finalText),
    hasReply: combined.trim().length > 20,
    noInternalFailure: !/tool_permanent|High-risk tool returned success without read-back/.test(combined),
    sqlStatedLevel: Number(bySkill.get("sql")?.proficiency) === 70,
    powerBiStatedLevel: Number(bySkill.get("power bi")?.proficiency) === 40,
    pythonStatedNone: Number(bySkill.get("python")?.proficiency) === 0,
    skillEvidencePersisted: ["sql", "power bi", "python"].every((name) => {
      const skill = bySkill.get(name);
      return Boolean(skill && Array.isArray(skill.evidence) && skill.evidence.length > 0);
    }),
  }, { replies, finalText: finalText.slice(0, 500), skills: skills.map((skill) => ({ name: skill.name, proficiency: skill.proficiency, source: skill.source })) });
}

async function main() {
  if (!pool) throw new Error("需要设置 DATABASE_URL 才能执行数据库断言");
  browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage", "--no-sandbox"] });
  const context = await browser.newContext({ locale: "zh-CN", timezoneId: "Asia/Shanghai", viewport: { width: 1440, height: 900 } });
  const loginPage = await context.newPage();
  loginPage.setDefaultTimeout(30_000);
  const scenarios = [
    ["p2-06", scenarioSessionSwitch],
    ["p0-01", scenarioPauseResume],
    ["p1-15", scenarioControlledCapture],
    ["c23", scenarioProfileConstraints],
    ["p2-23", scenarioUnauthorizedSession],
    ["p2-07", scenarioStopTerminal],
    ["p2-17", scenarioReconnect],
    ...(COLD_START ? [["lf-04", scenarioColdStart]] : []),
  ];
  try {
    await login(loginPage);
    await loginPage.close().catch(() => undefined);
    for (const [id, scenario] of scenarios) {
      if (ONLY && !id.includes(ONLY)) continue;
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      try {
        await scenario(page);
      } finally {
        await page.close().catch(() => undefined);
      }
    }
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
  const failed = results.filter((item) => item.failed.length > 0);
  console.log(`\n=== ${results.length - failed.length}/${results.length} scenarios passed ===`);
  if (failed.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error("REGRESSION_ERROR:", error?.stack || error);
  await browser?.close().catch(() => undefined);
  await pool?.end().catch(() => undefined);
  process.exitCode = 1;
});
