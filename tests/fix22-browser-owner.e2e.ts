import fs from "node:fs";
import path from "node:path";
import { test, type Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";
import { credentials, expect } from "e2e";
import pg from "pg";
import bcrypt from "bcryptjs";

const fixture = JSON.parse(fs.readFileSync(path.resolve(".private/fix22/browser-fixture.json"), "utf8"));

async function login(screen: Screen, browser: Browser, user: "ownerA" | "ownerB") {
  await browser.goto("/login");
  await screen.getByPlaceholder("输入用户名").fill(credentials.user(user).username);
  await screen.getByPlaceholder("输入密码").fill(credentials.user(user).password);
  await screen.getByRole("button", "登 录").tap();
  await expect(browser).toHaveURL("/");
}

async function logout(screen: Screen, browser: Browser) {
  await browser.goto("/settings");
  await screen.getByRole("main").getByRole("button", "退出登录").tap();
  await expect(browser).toHaveURL("/login");
}

test("A to B to A keeps drafts and STAR stories owner-scoped", async ({ app, screen, browser }) => {
  await app.open("/login");
  await login(screen, browser, "ownerA");
  await browser.goto("/agent");
  const composer = screen.getByPlaceholder("继续对话…");
  await composer.fill("FIX22_A_PRIVATE_DRAFT");
  await expect(composer).toHaveValue("FIX22_A_PRIVATE_DRAFT");
  await browser.reload();
  await expect(screen.getByPlaceholder("继续对话…")).toHaveValue("FIX22_A_PRIVATE_DRAFT");
  await browser.goto("/interview");
  await screen.getByRole("button", "添加故事").tap();
  const firstStoryFields = await screen.getByRole("dialog").getByRole("textbox").all();
  for (const [index, value] of ["FIX22_A_PRIVATE_STAR", "A situation", "A task", "A action", "A result", "A reflection"].entries()) {
    await firstStoryFields[index].fill(value);
  }
  await screen.getByRole("dialog").getByRole("button", "保存").tap();
  await expect(screen.getByText("FIX22_A_PRIVATE_STAR", { exact: true })).toBeVisible();
  await logout(screen, browser);

  await login(screen, browser, "ownerB");
  await browser.goto("/agent");
  await expect(screen.getByPlaceholder("继续对话…")).toHaveValue("");
  await browser.goto("/interview");
  await expect(screen.getByText("FIX22_A_PRIVATE_STAR", { exact: true })).toHaveCount(0);
  await screen.getByRole("button", "添加故事").tap();
  const storyFields = await screen.getByRole("dialog").getByRole("textbox").all();
  await storyFields[0].fill("FIX22_B_PRIVATE_STAR");
  await storyFields[1].fill("B situation");
  await storyFields[2].fill("B task");
  await storyFields[3].fill("B action");
  await storyFields[4].fill("B result");
  await storyFields[5].fill("B reflection");
  await screen.getByRole("dialog").getByRole("button", "保存").tap();
  await expect(screen.getByText("FIX22_B_PRIVATE_STAR", { exact: true })).toBeVisible();
  await logout(screen, browser);

  await login(screen, browser, "ownerA");
  await browser.goto("/agent");
  await expect(screen.getByPlaceholder("继续对话…")).toHaveValue("FIX22_A_PRIVATE_DRAFT");
  await browser.goto("/interview");
  await expect(screen.getByText("FIX22_B_PRIVATE_STAR", { exact: true })).toHaveCount(0);
  await expect(screen.getByText("FIX22_A_PRIVATE_STAR", { exact: true })).toBeVisible();
  await browser.reload();
  await expect(screen.getByText("FIX22_A_PRIVATE_STAR", { exact: true })).toBeVisible();
});

test("legacy cache quarantine, verified restore, and real download never cross accounts", async ({ app, screen, browser }) => {
  await app.open("/login");
  await browser.evaluate((value) => { localStorage.setItem("zhiyuan-cv", JSON.stringify(value)); return true; }, fixture.cv);
  await login(screen, browser, "ownerA");
  await browser.goto("/settings");
  await screen.getByText("旧缓存隔离与恢复", { exact: true }).tap();
  await expect(screen.getByText("旧简历缓存", { exact: false })).toBeVisible();
  const beforePreview = await browser.evaluate(() => {
    const owner = JSON.parse(localStorage.getItem("zhiyuan:active-owner:v1")!).ownerId;
    return localStorage.getItem(`zhiyuan:owner:${encodeURIComponent(owner)}:zhiyuan-cv`);
  });
  expect(beforePreview).toBeNull();
  await screen.getByRole("button", "核验归属").tap();
  await expect(screen.getByRole("status")).toContainText("核验没有改动资料");
  expect(await browser.evaluate(() => {
    const owner = JSON.parse(localStorage.getItem("zhiyuan:active-owner:v1")!).ownerId;
    return localStorage.getItem(`zhiyuan:owner:${encodeURIComponent(owner)}:zhiyuan-cv`);
  })).toBeNull();
  await screen.getByRole("button", "确认恢复到当前账号").tap();
  await expect(screen.getByRole("status")).toContainText("恢复完成并已读回核验");
  expect(await browser.evaluate(() => {
    const owner = JSON.parse(localStorage.getItem("zhiyuan:active-owner:v1")!).ownerId;
    return JSON.parse(localStorage.getItem(`zhiyuan:owner:${encodeURIComponent(owner)}:zhiyuan-cv`)!);
  })).toEqual(fixture.cv);
  await screen.getByRole("button", "撤销本次恢复").tap();
  await expect(screen.getByRole("status")).toContainText("本次恢复已撤销");
  const afterRollback = await browser.evaluate(() => {
    const owner = JSON.parse(localStorage.getItem("zhiyuan:active-owner:v1")!).ownerId;
    return {
      current: localStorage.getItem(`zhiyuan:owner:${encodeURIComponent(owner)}:zhiyuan-cv`),
      quarantined: Object.keys(localStorage).filter(key => key.startsWith("zhiyuan:legacy-unowned:")).length,
    };
  });
  expect(afterRollback).toEqual({ current: null, quarantined: 1 });
  await logout(screen, browser);

  const imports = {
    ownerA: "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 1 | 2026-11-02 | FIX22_A_PRIVATE_APPLICATION | Engineer | 4/5 | evaluated | ✅ | | |\n",
    ownerB: "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 2 | 2026-11-02 | FIX22_B_PRIVATE_APPLICATION | Engineer | 4/5 | evaluated | ✅ | | |\n",
  };
  for (const user of ["ownerA", "ownerB"] as const) {
    fs.writeFileSync(path.join(fixture.directory, `${user}.applications.md`), imports[user]);
    await login(screen, browser, user);
    await browser.goto("/settings");
    if (user === "ownerB") {
      await screen.getByText("旧缓存隔离与恢复", { exact: true }).tap();
      await screen.getByRole("button", "核验归属").tap();
      await expect(screen.getByRole("status")).toContainText("尚未证明属于当前账号");
      await expect(screen.getByRole("button", "确认恢复到当前账号")).toHaveCount(0);
    }
    await browser.locator('input[type="file"]').setInputFiles(path.join(fixture.directory, `${user}.applications.md`));
    await expect(screen.getByText("新增 1 条", { exact: false })).toBeVisible();
    await logout(screen, browser);
  }
  await login(screen, browser, "ownerA");
  await browser.goto("/settings");
  const download = await browser.waitForDownload(() => screen.getByRole("button", "导出数据").tap());
  expect(download.suggestedFilename).toBe("applications.md");
  const downloadPaths = fs.readdirSync(path.join(fixture.directory, "e2e/results"), { recursive: true })
    .map(filename => path.join(fixture.directory, "e2e/results", String(filename)))
    .filter(filename => filename.endsWith(download.path.replaceAll("/", path.sep)));
  expect(downloadPaths.length).toBe(1);
  const downloadPath = downloadPaths[0];
  const content = fs.readFileSync(downloadPath, "utf8");
  expect(content).toContain("FIX22_A_PRIVATE_APPLICATION");
  expect(content).not.toContain("FIX22_B_PRIVATE_APPLICATION");
});

test("real Chrome tabs, delayed CLI response, and complete local erasure preserve both owners", async ({ app }) => {
  const { multiTabMatrix } = await import("./helpers/fix22-multitab.mjs");
  await multiTabMatrix(app.baseUrl);
});

test("registration validates visible Unicode and password policy before persisting a pending member", async ({ app, screen, browser }) => {
  const database = new pg.Client({ connectionString: fixture.connectionString });
  await database.connect();
  const username = `fix22new_${fixture.batch.slice(-8)}`;
  const password = `Q7#${fixture.batch.slice(0, 9)}`;
  const displayName = "👩‍💻 Élodie·张三";
  const snapshot = async () => (await database.query("SELECT id,username,password_hash,display_name,role,status FROM users ORDER BY id")).rows;
  try {
    await app.open("/register");
    await screen.getByLabel("用户名", { exact: true }).fill(username);
    await screen.getByLabel("密码", { exact: true }).fill(password);
    const stable = await snapshot();
    for (const invalid of ["\u200b\u200e\ufe0f", "字".repeat(65)]) {
      await screen.getByLabel("显示名", { exact: true }).fill(invalid);
      await screen.getByRole("button", "注 册").tap();
      await expect(screen.getByText("显示名须为 1–64 个可见字符，不能包含控制字符", { exact: true })).toBeVisible();
      expect(await snapshot()).toEqual(stable);
    }
    await screen.getByLabel("显示名", { exact: true }).fill(displayName);
    await screen.getByLabel("密码", { exact: true }).fill("Q7#short");
    await screen.getByRole("button", "注 册").tap();
    await expect(screen.getByText("密码至少需要 12 个字符", { exact: true })).toBeVisible();
    expect(await snapshot()).toEqual(stable);
    await screen.getByLabel("密码", { exact: true }).fill(password);
    await screen.getByRole("button", "注 册").tap();
    await expect(screen.getByText("注册成功，等待管理员审批", { exact: true })).toBeVisible();
    const saved = (await database.query("SELECT display_name,password_hash,role,status FROM users WHERE username=$1", [username])).rows;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ display_name: displayName, role: "member", status: "pending" });
    expect(await bcrypt.compare(password, saved[0].password_hash)).toBe(true);
    expect(saved[0].password_hash).not.toBe(password);
    await browser.goto("/login");
    await screen.getByPlaceholder("输入用户名").fill(username);
    await screen.getByPlaceholder("输入密码").fill(password);
    await screen.getByRole("button", "登 录").tap();
    await expect(screen.getByText("账户尚未通过审批，请联系管理员", { exact: true })).toBeVisible();
  } finally { await database.end(); }
});

test("password recovery gives the same visible receipt while rejecting missing and foreign Origin", async ({ app, screen }) => {
  const database = new pg.Client({ connectionString: fixture.connectionString });
  await database.connect();
  const usersBefore = (await database.query("SELECT id,password_hash,token_version FROM users ORDER BY id")).rows;
  let receipt = "";
  try {
    for (const account of [fixture.users.a.username, `absent_${fixture.batch.slice(-8)}`]) {
      await app.open("/forgot-password");
      await screen.getByPlaceholder("输入注册用户名或邮箱").fill(account);
      await screen.getByRole("button", "提交找回申请").tap();
      const message = "如账户有效，密码找回申请已提交。请联系管理员完成身份核验。";
      await expect(screen.getByText(message, { exact: true })).toBeVisible();
      if (!receipt) receipt = (await screen.getByText(message, { exact: true }).textContent()) ?? "";
      else expect(await screen.getByText(message, { exact: true }).textContent()).toBe(receipt);
    }
    const recoveryBefore = (await database.query("SELECT * FROM password_recovery_requests ORDER BY id")).rows;
    for (const origin of [undefined, "https://foreign.invalid"]) {
      const response = await fetch(new URL("/api/auth/password/recovery-request", app.baseUrl), {
        method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify({ account: fixture.users.a.username }),
      });
      expect(response.status).toBe(403);
      expect((await database.query("SELECT * FROM password_recovery_requests ORDER BY id")).rows).toEqual(recoveryBefore);
    }
    expect((await database.query("SELECT id,password_hash,token_version FROM users ORDER BY id")).rows).toEqual(usersBefore);
    expect((await database.query("SELECT user_id FROM password_recovery_requests WHERE user_id=$1", [fixture.users.a.id])).rows.length).toBeGreaterThan(0);
  } finally { await database.end(); }
});
