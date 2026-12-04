import { test, type Browser } from "@e2e-dev/web";
import { credentials, expect } from "e2e";

const AUTH_SESSION = "agentCoreMatrixW3_20261130";
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const HANDOFF_KEYS = ["jdId", "offerId", "offerReportId", "applicationId", "intent", "newSession"];

interface RunReceipt {
  id: string;
  conversationId: number;
  taskType: string;
  agentId: string;
  status: string;
}

interface SessionMessage {
  role: string;
  content: string;
}

interface SessionReadback {
  id: number;
  title: string;
  messages?: SessionMessage[];
  messages_json?: string | SessionMessage[];
}

test.setup(`authenticate ${AUTH_SESSION}`, { sessions: [AUTH_SESSION] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user("pgF1R");
  await app.open("/login");
  await screen.getByPlaceholder("输入用户名").fill(user.username);
  await screen.getByPlaceholder("输入密码").fill(user.password);
  await screen.getByRole("button", "登 录").tap();
  await expect(browser).toHaveURL("/");
  await session.save(AUTH_SESSION);
});

async function api<T>(browser: Browser, path: string): Promise<T> {
  const body = JSON.parse(await browser.evaluate(async (requestPath: string) => {
    const result = await fetch(requestPath, { cache: "no-store" });
    const payload = await result.json();
    if (!result.ok || payload.success === false) {
      throw new Error(`GET ${requestPath} failed: ${result.status} ${JSON.stringify(payload)}`);
    }
    return JSON.stringify(payload);
  }, path)) as { data?: T };
  return body.data as T;
}

async function sessionIdFromUrl(browser: Browser): Promise<number> {
  const id = Number(new URL(await browser.url()).searchParams.get("sessionId"));
  expect(Number.isSafeInteger(id)).toBe(true);
  expect(id).toBeGreaterThan(0);
  return id;
}

async function openNewSession(app: { open(url: string): Promise<void> }, browser: Browser) {
  await app.open("/agent");
  const create = browser.locator('button[title="新建对话"]').first();
  await expect(create).toBeVisible({ timeout: 30_000 });
  await create.tap();
  await expect.poll(() => sessionIdFromUrl(browser), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  return sessionIdFromUrl(browser);
}

async function readSession(browser: Browser, id: number): Promise<SessionReadback & { messages: SessionMessage[] }> {
  const row = await api<SessionReadback>(browser, `/api/sessions/${id}`);
  const messages = row.messages ?? (typeof row.messages_json === "string" ? JSON.parse(row.messages_json) : row.messages_json) ?? [];
  return { ...row, messages };
}

async function readRuns(browser: Browser, id: number): Promise<RunReceipt[]> {
  return api<RunReceipt[]>(browser, `/api/agent/runs?conversationId=${id}&activeOnly=false`);
}

async function readRun(browser: Browser, id: string): Promise<RunReceipt> {
  const body = await api<{ run: RunReceipt }>(browser, `/api/agent/runs/${id}`);
  return body.run;
}

async function waitForNewRun(browser: Browser, conversationId: number, previousIds: Set<string>): Promise<RunReceipt> {
  let found: RunReceipt | undefined;
  await expect.poll(async () => {
    const runs = await readRuns(browser, conversationId);
    found = runs.find((run) => !previousIds.has(run.id));
    return found?.id || "";
  }, { timeout: 60_000, interval: 300 }).not.toBe("");
  return found!;
}

async function cancelThroughUiIfActive(browser: Browser, runId: string) {
  const run = await readRun(browser, runId);
  if (TERMINAL.has(run.status) || run.status === "paused") return;
  const cancel = browser.locator('button[title="取消运行"]');
  try {
    await expect(cancel).toBeVisible({ timeout: 5_000 });
    await cancel.tap({ timeout: 5_000 });
  } catch {
    // Cleanup is best effort; the caller's bounded Run/transcript assertions remain authoritative.
  }
  await expect.poll(async () => TERMINAL.has((await readRun(browser, runId)).status), { timeout: 60_000, interval: 300 }).toBe(true);
}

async function waitForHandoffInput(browser: Browser, conversationId: number, entity: string) {
  await expect.poll(async () => {
    const snapshot = await readSession(browser, conversationId);
    return snapshot.messages.some((message) => message.content.includes(entity));
  }, { timeout: 60_000, interval: 300 }).toBe(true);
}

test("AC-UIX-001/002 + XAC-SIN-019 composer 空白、多行、Shift+Enter 与 chip 仅填草稿", { session: AUTH_SESSION, timeout: 120_000 }, async ({ app, browser }) => {
  const conversationId = await openNewSession(app, browser);
  const composer = browser.locator('textarea[aria-label="消息内容"]');
  const send = browser.locator('button[aria-label="发送消息"]');

  await expect(send).toBeDisabled();
  await composer.fill("   ");
  await expect(send).toBeDisabled();
  await composer.press("Enter");
  await expect(composer).toHaveValue("   ");

  await composer.fill("第一行");
  const singleLine = await composer.boundingBox();
  await composer.press("Shift+Enter");
  await composer.pressSequentially("第二行");
  await expect(composer).toHaveValue("第一行\n第二行");
  const multiline = await composer.boundingBox();
  expect(singleLine).toBeTruthy();
  expect(multiline).toBeTruthy();
  expect(multiline!.height).toBeGreaterThan(singleLine!.height);
  await expect(send).toBeEnabled();

  await composer.fill("帮我评估一个JD: ");
  await browser.locator('button').filter({ hasText: /^评估JD$/ }).tap();
  await expect(composer).toHaveValue("帮我评估一个JD: ");
  await expect(composer).toHaveAttribute("placeholder", "粘贴 JD 文本或链接...");
  await composer.fill("尚未发送的草稿");
  expect(await readRuns(browser, conversationId)).toHaveLength(0);
  expect((await readSession(browser, conversationId)).messages).toHaveLength(0);
});

test("AC-UIX-005 + XAC-CTX-020 分会话草稿、URL 选中与刷新恢复", { session: AUTH_SESSION, timeout: 120_000 }, async ({ app, browser }) => {
  const firstId = await openNewSession(app, browser);
  const firstDraft = `agent-core-draft-A-${Date.now()}\n第二行`;
  await browser.locator('textarea[aria-label="消息内容"]').fill(firstDraft);

  const secondId = await openNewSession(app, browser);
  expect(secondId).not.toBe(firstId);
  const secondDraft = `agent-core-draft-B-${Date.now()}`;
  await browser.locator('textarea[aria-label="消息内容"]').fill(secondDraft);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toHaveValue(secondDraft);

  await app.open(`/agent?sessionId=${firstId}`);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toHaveValue(firstDraft, { timeout: 30_000 });
  await browser.reload();
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toHaveValue(firstDraft, { timeout: 30_000 });
  expect((await readSession(browser, firstId)).messages).toHaveLength(0);

  await app.open(`/agent?sessionId=${secondId}`);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toHaveValue(secondDraft, { timeout: 30_000 });
  expect((await readSession(browser, secondId)).messages).toHaveLength(0);
});

test("PG-NAV-003 Ctrl+K 命令面板搜索、空结果、Esc 与键盘导航", { session: AUTH_SESSION, timeout: 120_000 }, async ({ app, browser }) => {
  await openNewSession(app, browser);
  await browser.keyboard.press("Control+k");
  const dialog = browser.locator('[role="dialog"][aria-label="命令面板"]');
  await expect(dialog).toBeVisible();
  const search = dialog.getByLabel("搜索工作台、对话或操作");
  await search.fill("agent-core-no-such-command");
  await expect(dialog.getByText("没有匹配的命令", { exact: true })).toBeVisible();
  await search.press("Escape");
  await expect(dialog).not.toBeVisible();

  await browser.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await search.fill("投递追踪");
  await search.press("Enter");
  await expect(browser).toHaveURL(/\/tracker$/);

  await browser.keyboard.press("Control+k");
  await expect(dialog).toBeVisible();
  await search.fill("新建对话");
  await search.press("Enter");
  await expect(browser).toHaveURL(/\/agent\?newSession=1$/);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  await browser.locator('button[title="新建对话"]').first().tap();
  await expect.poll(() => sessionIdFromUrl(browser), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  expect(await readRuns(browser, await sessionIdFromUrl(browser))).toHaveLength(0);
});

test("D03/D05 + XCR-ISO-013 applicationId/jdId/offerId handoff 消费、上下文写入与刷新不重复", { session: AUTH_SESSION, timeout: 420_000 }, async ({ app, browser }) => {
  await app.open("/agent");
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  const jds = await api<Array<{ id: number }>>(browser, "/api/data/jds");
  const offers = await api<Array<{ id: number }>>(browser, "/api/offers");
  const applications = await api<Array<{ id: number }>>(browser, "/api/data/applications");
  expect(jds.length).toBeGreaterThan(0);
  expect(offers.length).toBeGreaterThan(0);
  expect(applications.length).toBeGreaterThan(0);

  const cases = [
    { key: "applicationId", id: applications[0].id, intent: "open", agentId: undefined },
    { key: "jdId", id: jds[0].id, intent: "evaluate", agentId: "evaluate" },
    { key: "offerId", id: offers[0].id, intent: "evaluate", agentId: "offer" },
  ];

  for (const item of cases) {
    const params = new URLSearchParams({ newSession: "1", intent: item.intent, [item.key]: String(item.id) });
    await app.open(`/agent?${params.toString()}`);
    await expect.poll(() => sessionIdFromUrl(browser), { timeout: 30_000 }).toBeGreaterThan(0);
    const conversationId = await sessionIdFromUrl(browser);
    await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
    await expect.poll(async () => {
      const url = new URL(await browser.url());
      return HANDOFF_KEYS.filter((key) => url.searchParams.has(key));
    }, { timeout: 30_000 }).toHaveLength(0);

    const run = await waitForNewRun(browser, conversationId, new Set());
    expect(run.conversationId).toBe(conversationId);
    if (item.agentId) expect(run.agentId).toBe(item.agentId);
    await waitForHandoffInput(browser, conversationId, `${item.key}=${item.id}`);
    await cancelThroughUiIfActive(browser, run.id);

    const beforeReload = await readSession(browser, conversationId);
    expect(beforeReload.messages.some((message) => message.content.includes(`${item.key}=${item.id}`))).toBe(true);
    await browser.reload();
    await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
    expect(await sessionIdFromUrl(browser)).toBe(conversationId);
    expect(await readRuns(browser, conversationId)).toHaveLength(1);
    const afterReload = await readSession(browser, conversationId);
    expect(afterReload.messages).toEqual(beforeReload.messages);
  }
});

test("AC-SIN-001 + AC-RUN-012 + XCR-RUN-001/020 real-model general_chat 发送、回复与刷新持久化", { session: AUTH_SESSION, timeout: 240_000 }, async ({ app, browser }) => {
  const conversationId = await openNewSession(app, browser);
  const marker = `AGENT_CORE_${Date.now()}`;
  const prompt = `请只回复 ${marker}_OK，不要调用工具，不要保存任何信息。`;
  await browser.locator('textarea[aria-label="消息内容"]').fill(prompt);
  await browser.locator('button[aria-label="发送消息"]').tap();

  const run = await waitForNewRun(browser, conversationId, new Set());
  expect(run.taskType).toBe("general_chat");
  await expect.poll(async () => (await readRun(browser, run.id)).status, { timeout: 150_000, interval: 500 }).toBe("succeeded");
  const completed = await readRun(browser, run.id);
  expect(completed.status).toBe("succeeded");

  await expect.poll(async () => {
    const snapshot = await readSession(browser, conversationId);
    return snapshot.messages.filter((message) => message.role === "assistant" && message.content.trim()).at(-1)?.content || "";
  }, { timeout: 30_000, interval: 300 }).not.toBe("");
  const snapshot = await readSession(browser, conversationId);
  const users = snapshot.messages.filter((message) => message.role === "user" && message.content === prompt);
  const assistants = snapshot.messages.filter((message) => message.role === "assistant" && message.content.trim());
  expect(users).toHaveLength(1);
  expect(assistants).toHaveLength(1);
  const reply = assistants[0].content.trim();
  expect(reply.length).toBeGreaterThan(0);
  expect(reply).toContain(marker);
  expect(reply).not.toMatch(/DSML|<think>|系统提示|prompt/i);
  await expect(browser.locator('[data-role="assistant"]').filter({ hasText: reply }).first()).toBeVisible();

  await browser.reload();
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  await expect(browser.locator('[data-role="assistant"]').filter({ hasText: reply }).first()).toBeVisible({ timeout: 30_000 });
  const refreshed = await readSession(browser, conversationId);
  expect(refreshed.messages).toEqual(snapshot.messages);
  expect(await readRuns(browser, conversationId)).toHaveLength(1);
});

test("AC-RUN-004 + XCR-RUN-020 durable Run UI pause/resume/cancel 与独立 API 状态收敛", { session: AUTH_SESSION, timeout: 240_000 }, async ({ app, browser }) => {
  const conversationId = await openNewSession(app, browser);
  const prompt = `请写一篇关于求职准备的详细长文，至少八百字，marker=${Date.now()}。`;
  await browser.locator('textarea[aria-label="消息内容"]').fill(prompt);
  await browser.locator('button[aria-label="发送消息"]').tap();
  const run = await waitForNewRun(browser, conversationId, new Set());

  const toolbar = browser.locator('[data-testid="agent-run-toolbar"]');
  await expect(toolbar).toBeVisible({ timeout: 15_000 });
  await browser.locator('button[title="暂停运行"]').tap();
  await expect.poll(async () => (await readRun(browser, run.id)).status, { timeout: 30_000, interval: 250 }).toBe("paused");
  await expect(toolbar.getByText("任务已暂停", { exact: true })).toBeVisible();
  await expect(browser.locator('button[title="恢复运行"]')).toBeVisible();

  await browser.reload();
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  await expect(toolbar.getByText("任务已暂停", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect((await readRun(browser, run.id)).status).toBe("paused");

  await browser.locator('button[title="恢复运行"]').tap();
  await expect.poll(async () => (await readRun(browser, run.id)).status, { timeout: 30_000, interval: 250 }).not.toBe("paused");
  const resumed = await readRun(browser, run.id);
  expect(["queued", "running", "verifying", "repairing"]).toContain(resumed.status);
  await expect(browser.locator('button[title="暂停运行"]')).toBeVisible();
  await browser.locator('button[title="取消运行"]').tap();
  await expect.poll(async () => (await readRun(browser, run.id)).status, { timeout: 60_000, interval: 250 }).toBe("cancelled");
  await expect(toolbar).not.toBeVisible();

  await browser.reload();
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
  await expect(toolbar).not.toBeVisible();
  expect((await readRun(browser, run.id)).status).toBe("cancelled");
  expect((await readRuns(browser, conversationId)).map((item) => item.id)).toEqual([run.id]);
});

test.skip("[BLOCKED] XAC-QLT-001–004/009–010 自然语言质量与 LIVE 双次语义评分：缺少冻结 rubric/独立评审前置，不用单次 marker 回复冒充", async () => {});
test.skip("[BLOCKED] AC-INT-004–023 + XAC-INT-001–007 连续 10 题、追问、评分与复盘：需要确定性 JD/CV 快照和完整 LIVE 长链，当前无可靠浏览器前置", async () => {});
test.skip("[BLOCKED] AC-RUN-005/010/011/013–017 + XCR-RUN-003–013/016/021–024/027 SSE/Worker/lease/provider 故障：禁止以 mock Web/Worker/DB 或停共享服务替代隔离故障环境", async () => {});
test.skip("[BLOCKED] AC-UIX-018/019 + AC-VOC-003–010 + XCR-ISO-001/004/023 真设备、麦克风、多账号并发：当前没有可靠设备与隔离账号编排前置", async () => {});
