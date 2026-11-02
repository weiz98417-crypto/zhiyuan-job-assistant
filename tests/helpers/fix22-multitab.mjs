import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(path.join(process.cwd(), "package.json"));
const { chromium } = require("playwright");
const pg = require("pg");

export async function multiTabMatrix(baseUrl) {
  baseUrl = baseUrl.replace(/\/$/, "");
  const fixture = JSON.parse(fs.readFileSync(path.resolve(".private/fix22/browser-fixture.json"), "utf8"));
  const localChrome = process.env.FIX22_CHROMIUM_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const browser = await chromium.launch({ ...(fs.existsSync(localChrome) ? { executablePath: localChrome } : {}), headless: true });
  const context = await browser.newContext({ acceptDownloads: true, locale: "zh-CN" });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const database = new pg.Client({ connectionString: fixture.connectionString });
  await database.connect();
  const evidence = { batch: fixture.batch, sourceHashes: fixture.sourceHashes, productionTouched: false, runtime: "isolated-next-dev-real-chrome", scenarios: {} };
  const page = await context.newPage();
  const notes = [];
  context.on("page", tab => { tab.on("pageerror", error => notes.push(error.message)); });
  const login = async (tab, owner) => {
    await tab.goto(`${baseUrl}/login`);
    await tab.waitForFunction(() => Array.from(document.querySelectorAll("input")).some(input => Object.keys(input).some(key => key.startsWith("__reactProps$"))));
    await tab.getByPlaceholder("输入用户名").fill(fixture.users[owner].username);
    await tab.getByPlaceholder("输入密码").fill(fixture.users[owner].password);
    const loginResponse = tab.waitForResponse(response => response.url().endsWith("/api/auth/login") && response.request().method() === "POST");
    await tab.getByRole("button", { name: "登 录", exact: true }).click();
    const response = await loginResponse;
    assert.equal(response.status(), 200);
    await tab.waitForURL(`${baseUrl.replace(/\/$/, "")}/`, { waitUntil: "domcontentloaded" });
    await tab.getByRole("link", { name: "个人设置", exact: true }).click();
    await tab.waitForURL(/\/settings$/, { waitUntil: "domcontentloaded" });
    await tab.getByLabel("姓名", { exact: true }).waitFor();
  };
  const localSnapshot = async (tab, owner) => tab.evaluate(async ownerId => {
    const name = `zhiyuan:owner:${encodeURIComponent(ownerId)}`;
    const databases = await indexedDB.databases();
    if (!databases.some(database => database.name === name)) return { tables: {}, local: {}, session: {} };
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const tableNames = Array.from(db.objectStoreNames);
    const tables = {};
    if (tableNames.length) await new Promise((resolve, reject) => {
      const transaction = db.transaction(tableNames, "readonly");
      for (const table of tableNames) { const request = transaction.objectStore(table).getAll(); request.onsuccess = () => { tables[table] = request.result; }; }
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
    });
    db.close();
    const storageValues = storage => Object.fromEntries(Object.keys(storage).filter(key => key.startsWith(`zhiyuan:owner:${encodeURIComponent(ownerId)}:`)).map(key => [key, storage.getItem(key)]));
    return { tables, local: storageValues(localStorage), session: storageValues(sessionStorage) };
  }, fixture.users[owner].id);
  const pgSnapshot = async () => {
    const values = {};
    for (const table of ["cv_data", "profiles", "applications", "stories"]) values[table] = (await database.query(`SELECT * FROM ${table} WHERE user_id = ANY($1) ORDER BY 1`, [[fixture.users.a.id, fixture.users.b.id]])).rows;
    return values;
  };
  try {
    await login(page, "a");
    assert.deepEqual(await page.getByRole("spinbutton").evaluateAll(inputs => inputs.map(input => input.value)), ["0", "0"]);
    const salaryServerBefore = await pgSnapshot();
    const salaryInputs = page.getByRole("spinbutton");
    const savedSalary = () => page.evaluate(ownerId => JSON.parse(localStorage.getItem("zhiyuan:owner:" + encodeURIComponent(ownerId) + ":zhiyuan-profile") || "null"), fixture.users.a.id);
    await salaryInputs.nth(1).fill("40");
    await salaryInputs.nth(0).fill("30");
    assert.deepEqual([(await savedSalary()).salaryMinK, (await savedSalary()).salaryMaxK], [30, 40]);
    for (const invalid of ["-1", "50"]) {
      await salaryInputs.nth(0).fill(invalid);
      await page.getByText(/无效值未保存/).waitFor();
      assert.deepEqual([(await savedSalary()).salaryMinK, (await savedSalary()).salaryMaxK], [30, 40]);
      await page.reload();
      await page.getByLabel("姓名", { exact: true }).waitFor();
      assert.deepEqual(await salaryInputs.evaluateAll(inputs => inputs.map(input => input.value)), ["30", "40"]);
    }
    await salaryInputs.nth(0).fill("0");
    await salaryInputs.nth(1).fill("0");
    await page.reload();
    await page.getByLabel("姓名", { exact: true }).waitFor();
    assert.deepEqual(await salaryInputs.evaluateAll(inputs => inputs.map(input => input.value)), ["0", "0"]);
    assert.deepEqual(await pgSnapshot(), salaryServerBefore);
    evidence.scenarios.manualSalary = { zeroVisibleAfterRefresh: true, validRangeSaved: true, negativeAndInvertedRejected: true, lastValidRangePreservedAfterRefresh: true, serverRowsIdentical: true };
    const importServerBefore = await pgSnapshot();
    const importFile = path.join(fixture.directory, "counts.applications.md");
    fs.writeFileSync(importFile, "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 101 | 2026-11-02 | FIX22_COUNTS_FIRST | Engineer | 4/5 | evaluated | | | |\n| 102 | 2026-11-02 | FIX22_COUNTS_SECOND | Designer | 3/5 | 已投递 | | | |\n| 103 | 2026-11-02 | FIX22_INVALID_ROW | Invalid | 4/5 | made_up | | | |\n");
    await page.locator('input[type="file"]').setInputFiles(importFile);
    await page.getByText("新增 2 条，重复 0 条，无效 1 条投递记录", { exact: true }).waitFor();
    const importedRows = (await localSnapshot(page, "a")).tables.applications;
    assert.equal(importedRows.length, 2);
    assert.ok(importedRows.some(row => row.company === "FIX22_COUNTS_SECOND" && row.status === "applied" && row.score === 3));
    assert.equal(JSON.stringify(importedRows).includes("FIX22_INVALID_ROW"), false);
    await page.locator('input[type="file"]').setInputFiles(importFile);
    await page.getByText("新增 0 条，重复 2 条，无效 1 条投递记录", { exact: true }).waitFor();
    assert.deepEqual((await localSnapshot(page, "a")).tables.applications, importedRows);
    for (const [filename, content, message] of [
      ["bad.md", "not an applications table", "未找到有效的 applications.md 表头；没有写入数据。"],
      ["bad.json", JSON.stringify({ applications: [{ company: "MUST_NOT_IMPORT" }] }), "暂不支持此文件格式，请使用 applications.md；没有写入数据。"],
    ]) {
      const rejectedFile = path.join(fixture.directory, filename);
      fs.writeFileSync(rejectedFile, content);
      await page.locator('input[type="file"]').setInputFiles(rejectedFile);
      await page.getByText(message, { exact: true }).waitFor();
      assert.deepEqual((await localSnapshot(page, "a")).tables.applications, importedRows);
    }
    await page.reload();
    await page.getByLabel("姓名", { exact: true }).waitFor();
    assert.deepEqual((await localSnapshot(page, "a")).tables.applications, importedRows);
    assert.deepEqual(await pgSnapshot(), importServerBefore);
    evidence.scenarios.importCounts = { added: 2, repeated: 2, invalid: 1, rejectedBadMarkdownAndJson: true, persistedAfterRefresh: true, serverRowsIdentical: true };
    await page.getByLabel("姓名", { exact: true }).fill("FIX22_A_SETTINGS_PRIVATE");
    await page.reload();
    assert.equal(await page.getByLabel("姓名", { exact: true }).inputValue(), "FIX22_A_SETTINGS_PRIVATE");
    await page.goto(`${baseUrl}/agent`);
    await page.getByPlaceholder("继续对话…").fill("FIX22_A_MULTITAB_DRAFT");
    await page.goto(`${baseUrl}/settings`);
    const secondTab = await context.newPage();
    await secondTab.goto(`${baseUrl}/settings`);
    await secondTab.getByLabel("姓名", { exact: true }).waitFor();
    assert.equal(await secondTab.getByLabel("姓名", { exact: true }).inputValue(), "FIX22_A_SETTINGS_PRIVATE");

    const config = path.join(fixture.appDirectory, "config");
    fs.mkdirSync(config, { recursive: true });
    const applications = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n| 10 | 2026-11-02 | FIX22_LATE_A_ONLY | Engineer | 4/5 | evaluated | ✅ | | |\n";
    const data = path.join(fixture.appDirectory, "data");
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, "applications.md"), applications);
    fs.writeFileSync(path.join(config, "cli-import-manifest.json"), JSON.stringify({ version: 1, ownerId: fixture.users.a.id, files: { "data/applications.md": createHash("sha256").update(applications).digest("hex") } }));
    let responseReady;
    const ready = new Promise(resolve => { responseReady = resolve; });
    let releaseResponse;
    const release = new Promise(resolve => { releaseResponse = resolve; });
    await secondTab.route("**/api/data/import", async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      responseReady();
      await release;
      await route.fulfill({ response }).catch(() => {});
    });
    await secondTab.getByRole("button", { name: "从 CLI 导入", exact: true }).click();
    await ready;
    const downloads = [];
    for (const tab of [page, secondTab]) tab.on("download", download => downloads.push(download.suggestedFilename()));
    await login(page, "b");
    await secondTab.waitForFunction(owner => JSON.parse(localStorage.getItem("zhiyuan:active-owner:v1") || "null")?.ownerId === owner, fixture.users.b.id);
    releaseResponse();
    await secondTab.unroute("**/api/data/import");
    await secondTab.goto(`${baseUrl}/settings`);
    await secondTab.getByLabel("姓名", { exact: true }).waitFor();
    assert.equal(await secondTab.getByLabel("姓名", { exact: true }).inputValue(), "");
    assert.equal(await secondTab.getByText("FIX22_A_SETTINGS_PRIVATE", { exact: true }).count(), 0);
    const bBefore = await localSnapshot(secondTab, "b");
    assert.equal(JSON.stringify(bBefore).includes("FIX22_LATE_A_ONLY"), false);
    assert.equal(downloads.length, 0);
    evidence.scenarios.multiTabAndLateResponse = { realOtherTabLogin: true, aResponseOwnerVerifiedBeforeSwitch: true, noAProfileInB: true, noALateApplicationInB: true, spontaneousDownloads: 0 };

    await page.getByLabel("姓名", { exact: true }).fill("FIX22_B_SETTINGS_KEEP");
    await page.goto(`${baseUrl}/agent`);
    assert.equal(await page.getByPlaceholder("继续对话…").inputValue(), "");
    await page.getByPlaceholder("继续对话…").fill("FIX22_B_DRAFT_KEEP");
    await page.goto(`${baseUrl}/interview`);
    await page.goto(`${baseUrl}/settings`);
    await login(page, "a");
    assert.equal(await page.getByLabel("姓名", { exact: true }).inputValue(), "FIX22_A_SETTINGS_PRIVATE");
    await page.goto(`${baseUrl}/agent`);
    assert.equal(await page.getByPlaceholder("继续对话…").inputValue(), "FIX22_A_MULTITAB_DRAFT");
    await page.goto(`${baseUrl}/settings`);
    const bPreserved = await localSnapshot(page, "b");
    const serverBefore = await pgSnapshot();
    await page.evaluate(async ownerId => {
      const name = `zhiyuan:owner:${encodeURIComponent(ownerId)}`;
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const tableNames = Array.from(db.objectStoreNames);
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(tableNames, "readwrite");
        for (const table of tableNames) transaction.objectStore(table).put(table === "chatDrafts" ? { sessionId: "fix22-clear-proof", input: "A_CLEAR", images: [], evalPlaceholder: false } : { marker: "A_CLEAR", title: "A_CLEAR" });
        transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
      });
      db.close();
      localStorage.setItem(`zhiyuan:owner:${encodeURIComponent(ownerId)}:clear-custom-key`, "A_CLEAR");
      sessionStorage.setItem(`zhiyuan:owner:${encodeURIComponent(ownerId)}:clear-session-key`, "A_CLEAR");
      return true;
    }, fixture.users.a.id);
    const filled = await localSnapshot(page, "a");
    assert.equal(Object.keys(filled.tables).length, 13);
    assert.ok(Object.values(filled.tables).every(rows => rows.length > 0));
    page.once("dialog", dialog => dialog.dismiss());
    await page.getByRole("button", { name: "清除本地数据", exact: true }).click();
    assert.deepEqual(await localSnapshot(page, "a"), filled);
    assert.equal(await page.getByText("当前账号的本地资料已清除", { exact: false }).count(), 0);
    await page.evaluate(() => {
      const originalClear = IDBObjectStore.prototype.clear;
      IDBObjectStore.prototype.clear = function () {
        const request = originalClear.call(this);
        this.transaction.abort();
        return request;
      };
      window.__fix22RestoreClear = () => { IDBObjectStore.prototype.clear = originalClear; };
      return true;
    });
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "清除本地数据", exact: true }).click();
    await page.getByText(/abort/i).waitFor();
    assert.equal(await page.getByText("当前账号的本地资料已清除", { exact: false }).count(), 0);
    assert.deepEqual(await localSnapshot(page, "a"), filled);
    assert.deepEqual(await localSnapshot(page, "b"), bPreserved);
    assert.deepEqual(await pgSnapshot(), serverBefore);
    await page.evaluate(() => { window.__fix22RestoreClear(); return true; });
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "清除本地数据", exact: true }).click();
    await page.getByText("当前账号的本地资料已清除", { exact: false }).waitFor();
    const cleared = await localSnapshot(page, "a");
    assert.ok(Object.values(cleared.tables).every(rows => rows.length === 0));
    assert.deepEqual(cleared.local, {});
    assert.deepEqual(cleared.session, {});
    assert.deepEqual(await localSnapshot(page, "b"), bPreserved);
    assert.deepEqual(await pgSnapshot(), serverBefore);
    evidence.scenarios.clearCurrentOwner = { cancelSnapshotIdentical: true, realIndexedDbTransactionAbortSnapshotIdentical: true, failureNoSuccessReceipt: true, all13TablesSeededAndReadBackEmpty: true, localAndSessionKeysEmpty: true, otherOwnerIdentical: true, serverRowsIdentical: true };
    evidence.accepted = true;
  } catch (error) {
    evidence.accepted = false;
    evidence.error = error instanceof Error ? error.stack : String(error);
    evidence.pageUrl = page.url();
    evidence.visibleTextAtFailure = await page.locator("body").innerText().catch(() => "unavailable");
    throw error;
  } finally {
    evidence.notes = notes;
    fs.writeFileSync(path.join(fixture.directory, "multitab-readback.json"), JSON.stringify(evidence, null, 2));
    await context.tracing.stop({ path: path.join(fixture.directory, "multitab-trace.zip") });
    await database.end();
    await browser.close();
  }
}
