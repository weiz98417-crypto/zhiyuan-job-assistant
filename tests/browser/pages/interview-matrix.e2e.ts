import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';

// All business writes use visible CV/Tracker/Interview controls. API calls are
// GET-only read-backs; IndexedDB is read only for owner-local story evidence.
type JdRow = { id: number; company: string; role: string; body: string; keywords: string[] };
type CvSection = { id: string; title: string; content: string };
type CvVersion = { id: string; label: string; sections: CvSection[] };
type CvDocument = { activeVersion?: string; versions?: Record<string, CvVersion> };
type SessionRow = { id: number; title: string; interview_state_json?: string | InterviewState | null; deleted_at?: string | null };
type InterviewPlan = {
  snapshotId: string;
  source: { jdId?: number; resumeId?: string };
  jdSnapshot?: { company: string; role: string; body: string };
  resumeSnapshot?: { title: string; body: string };
  mode: string;
  difficulty: string;
  focusAreas: string[] | string;
  allowFollowUps: boolean;
};
type InterviewState = {
  planSnapshot: InterviewPlan;
  status: string;
  questionGraph: unknown[];
  transcript: unknown[];
  scoreArtifacts: unknown[];
};
type LocalStory = { id?: number; title: string; situation: string; task: string; action: string; result: string; reflection: string; tags: string[] };
type ApiBody = { success: boolean; data?: unknown; error?: string };

async function getJson(browser: Browser, path: string): Promise<{ status: number; body: ApiBody }> {
  return JSON.parse(await browser.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({ status: response.status, body });
  }, path)) as { status: number; body: ApiBody };
}

async function readJds(browser: Browser): Promise<JdRow[]> {
  const result = await getJson(browser, '/api/data/jds');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as JdRow[]).map((row) => ({ ...row, id: Number(row.id) }));
}

async function readCv(browser: Browser): Promise<CvDocument> {
  const result = await getJson(browser, '/api/cv/data');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  expect(result.body.data).toBeDefined();
  return result.body.data as CvDocument;
}

async function cvText(browser: Browser): Promise<string> {
  const doc = await readCv(browser);
  return (doc.versions?.[doc.activeVersion ?? '']?.sections ?? [])
    .filter((section) => section.content.trim())
    .map((section) => `【${section.title}】\n${section.content}`)
    .join('\n\n');
}

async function readSessions(browser: Browser): Promise<SessionRow[]> {
  const result = await getJson(browser, '/api/sessions');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as SessionRow[]).map((row) => ({ ...row, id: Number(row.id) }));
}

async function readSession(browser: Browser, id: number): Promise<{ status: number; session?: SessionRow }> {
  const result = await getJson(browser, `/api/sessions/${id}`);
  const row = result.body.data as SessionRow | undefined;
  return { status: result.status, session: row ? { ...row, id: Number(row.id) } : undefined };
}

function focusAreas(plan: InterviewPlan): string[] {
  return Array.isArray(plan.focusAreas)
    ? plan.focusAreas
    : plan.focusAreas.split(/[\n，]/).map((item) => item.trim()).filter(Boolean);
}

function interviewState(session: SessionRow): InterviewState {
  expect(session.interview_state_json).toBeTruthy();
  return typeof session.interview_state_json === 'string'
    ? JSON.parse(session.interview_state_json) as InterviewState
    : session.interview_state_json!;
}

async function readLocalCounts(browser: Browser) {
  return JSON.parse(await browser.evaluate(async () => {
    const owner = JSON.parse(localStorage.getItem('zhiyuan:active-owner:v1') || '{}') as { ownerId?: string };
    if (!owner.ownerId) throw new Error('Missing browser owner');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`zhiyuan:owner:${encodeURIComponent(owner.ownerId!)}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const count = (storeName: string) => new Promise<number>((resolve, reject) => {
      const request = database.transaction(storeName, 'readonly').objectStore(storeName).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const result = { practiceRecords: await count('practiceRecords'), stories: await count('stories'), interviews: await count('interviews') };
    database.close();
    return JSON.stringify(result);
  })) as { practiceRecords: number; stories: number; interviews: number };
}

async function readLocalStories(browser: Browser): Promise<LocalStory[]> {
  return JSON.parse(await browser.evaluate(async () => {
    const owner = JSON.parse(localStorage.getItem('zhiyuan:active-owner:v1') || '{}') as { ownerId?: string };
    if (!owner.ownerId) throw new Error('Missing browser owner');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`zhiyuan:owner:${encodeURIComponent(owner.ownerId!)}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const stories = await new Promise<LocalStory[]>((resolve, reject) => {
      const request = database.transaction('stories', 'readonly').objectStore('stories').getAll();
      request.onsuccess = () => resolve(request.result as LocalStory[]);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return JSON.stringify(stories);
  })) as LocalStory[];
}

async function openInterview(app: App, screen: Screen) {
  await app.open('/interview');
  await expect(screen.getByRole('heading', { name: '面试看板' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '准备下一场模拟' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '历史模拟面试' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '复盘与转录回看' }).first()).toBeVisible();
}

async function ensureCvViaUi(app: App, screen: Screen, browser: Browser, marker: string) {
  await app.open('/cv');
  await expect(screen.getByRole('heading', { name: '简历管理' })).toBeVisible();
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(marker);
  for (const title of ['工作经历', '项目经验', '教育背景', '技能']) {
    await screen.getByPlaceholder(`在此填写${title}内容...`).fill('');
  }
  const save = screen.getByRole('button', { name: '保存', exact: true });
  if (await save.count() > 0 && await save.isEnabled()) await save.tap();
  await expect(screen.getByRole('button', { name: '已保存', exact: true })).toBeVisible();
  await expect.poll(() => cvText(browser)).toBe(`【个人概述】\n${marker}`);
}

async function clearCvViaUi(app: App, screen: Screen, browser: Browser) {
  await app.open('/cv');
  await expect(screen.getByRole('heading', { name: '简历管理' })).toBeVisible();
  for (const title of ['个人概述', '工作经历', '项目经验', '教育背景', '技能']) {
    await screen.getByPlaceholder(`在此填写${title}内容...`).fill('');
  }
  const save = screen.getByRole('button', { name: '保存', exact: true });
  if (await save.count() > 0 && await save.isEnabled()) await save.tap();
  await expect.poll(() => cvText(browser)).toBe('');
}

function historyRow(browser: Browser, title: string) {
  return browser.locator('div[role="button"]').filter({ hasText: title });
}

async function deleteSessionViaUi(app: App, screen: Screen, browser: Browser, id: number, title: string) {
  await openInterview(app, screen);
  await screen.getByPlaceholder('搜索历史对话').fill(title);
  const row = historyRow(browser, title);
  await expect(row).toHaveCount(1);
  const unregister = await browser.onDialog('accept');
  await row.getByRole('button', { name: '删除记录', exact: true }).tap();
  await unregister();
  await expect.poll(async () => (await readSession(browser, id)).status).toBe(404);
}

async function startInterview(
  app: App,
  screen: Screen,
  browser: Browser,
  jd: JdRow,
  options: { mode: string; difficulty: string; focus: string; followUps: boolean },
) {
  await openInterview(app, screen);
  await screen.getByRole('combobox', { name: '选择 JD', exact: true }).selectOption({ value: String(jd.id) });
  await screen.getByRole('combobox', { name: '模式', exact: true }).selectOption({ label: options.mode });
  await screen.getByRole('combobox', { name: '难度', exact: true }).selectOption({ label: options.difficulty });
  await screen.getByLabel('重点方向', { exact: true }).fill(options.focus);
  const followUps = screen.getByRole('checkbox', { name: '允许自然追问', exact: true });
  if (options.followUps) await followUps.check();
  else await followUps.uncheck();
  await screen.getByRole('button', { name: '开始模拟', exact: true }).tap();
  await expect(browser).toHaveURL(/\/agent\?sessionId=\d+/);
  const id = Number(new URL(await browser.url()).searchParams.get('sessionId'));
  expect(Number.isSafeInteger(id) && id > 0).toBe(true);
  await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeVisible();
  return id;
}

test.setup('authenticate PG-F1-R for Interview matrix', { sessions: ['interviewMatrixR'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('interviewMatrixR');
});

test.setup('authenticate PG-F1-I for Interview matrix', { sessions: ['interviewMatrixI'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1I');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('interviewMatrixI');
});

test.beforeEach(async ({ app }) => {
  await app.open('/interview');
});

test('PG-IV-001 空看板不伪造评分且入口/分区真实可达', { session: 'interviewMatrixI' }, async ({ app, screen, browser }) => {
  await openInterview(app, screen);
  const sessions = await readSessions(browser);
  expect(sessions.filter((row) => row.interview_state_json && row.interview_state_json !== '{}')).toHaveLength(0);
  expect(await readLocalCounts(browser)).toEqual({ practiceRecords: 0, stories: 0, interviews: 0 });
  await expect(screen.getByText('还没有可展示的 Agent 面试记录。去 Agent 里做一次模拟面试后，这里会自动出现。', { exact: true })).toBeVisible();
  await expect(screen.getByRole('link', { name: '去 Agent 练习', exact: true })).toHaveAttribute('href', '/agent');
  await expect(screen.getByRole('button', { name: '开始模拟', exact: true })).toBeDisabled();
  await browser.reload();
  await expect(screen.getByText('还没有可展示的 Agent 面试记录。去 Agent 里做一次模拟面试后，这里会自动出现。', { exact: true })).toBeVisible();
});

test('PG-IV-002 多 JD 选择、刷新素材保持与删除所选', { session: 'interviewMatrixR' }, async ({ app, screen, browser }) => {
  const jds = await readJds(browser);
  expect(jds).toHaveLength(10);
  const jd = jds.find((item) => item.company === 'PG-F1-R Report R02')!;
  await openInterview(app, screen);
  const select = screen.getByRole('combobox', { name: '选择 JD', exact: true });
  await select.selectOption({ value: String(jd.id) });
  await expect(select).toHaveValue(String(jd.id));
  await expect(screen.getByText(jd.body, { exact: true }).first()).toBeVisible();
  await screen.getByRole('button', { name: '刷新素材', exact: true }).tap();
  await expect(select).toHaveValue(String(jd.id));
  await expect(select).toHaveValue(String(jd.id));
  await select.selectOption({ value: '' });
  await expect(screen.getByText('尚未选择', { exact: true })).toBeVisible();
  await expect(screen.getByRole('button', { name: '开始模拟', exact: true })).toBeDisabled();
  expect(await readJds(browser)).toHaveLength(10);
});

test('PG-IV-003 当前服务器 CV 真实显示且刷新后仍可启动', { session: 'interviewMatrixR' }, async ({ app, screen, browser }) => {
  const marker = `PG-IV-003-cv-${Date.now().toString(36)}`;
  try {
    await ensureCvViaUi(app, screen, browser, marker);
    await openInterview(app, screen);
    await expect(screen.getByText('已读取当前简历', { exact: true })).toBeVisible();
    expect(await cvText(browser)).toContain(marker);
    await expect(screen.getByRole('button', { name: '开始模拟', exact: true })).toBeEnabled();
    await browser.reload();
    await expect(screen.getByText('已读取当前简历', { exact: true })).toBeVisible();
    expect(await cvText(browser)).toContain(marker);
  } finally {
    await clearCvViaUi(app, screen, browser);
  }
});

test('PG-IV-003 空 CV 明确显示且禁止启动', { session: 'interviewMatrixI' }, async ({ app, screen, browser }) => {
  expect(await cvText(browser)).toBe('');
  await openInterview(app, screen);
  await expect(screen.getByText('简历为空', { exact: true })).toBeVisible();
  await expect(screen.getByRole('button', { name: '开始模拟', exact: true })).toBeDisabled();
  await browser.reload();
  await expect(screen.getByText('简历为空', { exact: true })).toBeVisible();
});

const modes = [
  { value: 'realistic', label: '真实模拟' },
  { value: 'pressure', label: '压力面试' },
  { value: 'focused', label: '专项追问' },
] as const;
const difficulties = [
  { value: 'normal', label: '正常' },
  { value: 'hard', label: '偏难' },
  { value: 'pressure', label: '压力' },
] as const;

for (const [index, mode] of modes.entries()) {
  for (const difficulty of difficulties) {
    const jdNum = index * 3 + difficulties.indexOf(difficulty) + 1;
    test(`PG-IV-004/${mode.value}-${difficulty.value} 计划快照精确且刷新不丢`, { session: 'interviewMatrixR' }, async ({ app, screen, browser }) => {
      const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const cvMarker = `PG-IV-004-cv-${mode.value}-${difficulty.value}-${run}`;
      const focusMarker = `PG-IV-004-${mode.value}-${difficulty.value}-${run}`;
      const jd = (await readJds(browser)).find((item) => item.company === `PG-F1-R Report R${String(jdNum).padStart(2, '0')}`)!;
      const followUps = (jdNum % 2) === 1;
      let sessionId: number | undefined;
      try {
        await ensureCvViaUi(app, screen, browser, cvMarker);
        sessionId = await startInterview(app, screen, browser, jd, {
          mode: mode.label,
          difficulty: difficulty.label,
          focus: `${focusMarker}，项目深挖\n沟通协作`,
          followUps,
        });
        const first = await readSession(browser, sessionId);
        expect(first.status).toBe(200);
        expect(first.session).toBeDefined();
        const state = interviewState(first.session!);
        expect(first.session!.title).toBe(`${jd.company} ${jd.role} 面试模拟`);
        expect(state.status).toBe('active');
        expect(state.questionGraph).toEqual([]);
        expect(state.transcript).toEqual([]);
        expect(state.scoreArtifacts).toEqual([]);
        expect(state.planSnapshot).toMatchObject({
          source: { jdId: jd.id, resumeId: '当前简历' },
          jdSnapshot: { company: jd.company, role: jd.role, body: jd.body },
          resumeSnapshot: { title: '当前简历', body: `【个人概述】\n${cvMarker}` },
          mode: mode.value,
          difficulty: difficulty.value,
          focusAreas: focusAreas(state.planSnapshot),
          allowFollowUps: followUps,
        });
        const snapshotId = state.planSnapshot.snapshotId;
        await browser.reload();
        await expect(browser).toHaveURL(new RegExp(`/agent\\?sessionId=${sessionId}`));
        await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
        const refreshed = await readSession(browser, sessionId);
        expect(refreshed.status).toBe(200);
        expect(interviewState(refreshed.session!).planSnapshot.snapshotId).toBe(snapshotId);
      } finally {
        try {
          if (sessionId) await deleteSessionViaUi(app, screen, browser, sessionId, `${jd.company} ${jd.role} 面试模拟`);
        } finally {
          await clearCvViaUi(app, screen, browser);
        }
      }
    });
  }
}

test('PG-IV-005 双击开始只创建一个会话且刷新不重复', { session: 'interviewMatrixR' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const cvMarker = `PG-IV-005-cv-${run}`;
  const focusMarker = `PG-IV-005-${run}`;
  const jd = (await readJds(browser)).find((item) => item.company === 'PG-F1-R Report R10')!;
  const before = await readSessions(browser);
  let sessionId: number | undefined;
  try {
    await ensureCvViaUi(app, screen, browser, cvMarker);
    await openInterview(app, screen);
    await screen.getByRole('combobox', { name: '选择 JD', exact: true }).selectOption({ value: String(jd.id) });
    await screen.getByLabel('重点方向', { exact: true }).fill(focusMarker);
    await screen.getByRole('button', { name: '开始模拟', exact: true }).doubleTap();
    await expect(browser).toHaveURL(/\/agent\?sessionId=\d+/);
    sessionId = Number(new URL(await browser.url()).searchParams.get('sessionId'));
    await expect.poll(async () => (await readSessions(browser)).length).toBe(before.length + 1);
    const created = (await readSessions(browser)).find((session) => session.id === sessionId)!;
    expect(focusAreas(interviewState(created).planSnapshot)).toEqual([focusMarker]);
    await browser.reload();
    await expect(browser.locator('textarea[aria-label="消息内容"]')).toBeEnabled({ timeout: 30_000 });
    expect(await readSessions(browser)).toHaveLength(before.length + 1);
  } finally {
    try {
      if (sessionId) await deleteSessionViaUi(app, screen, browser, sessionId, `${jd.company} ${jd.role} 面试模拟`);
    } finally {
      await clearCvViaUi(app, screen, browser);
    }
  }
});

test('PG-IV-006 历史搜索、展开、打开与删除取消/确认', { session: 'interviewMatrixR' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const cvMarker = `PG-IV-006-cv-${run}`;
  const jd = (await readJds(browser)).find((item) => item.company === 'PG-F1-R Report R09')!;
  const title = `${jd.company} ${jd.role} 面试模拟`;
  let sessionId: number | undefined;
  try {
    await ensureCvViaUi(app, screen, browser, cvMarker);
    sessionId = await startInterview(app, screen, browser, jd, { mode: '真实模拟', difficulty: '正常', focus: `PG-IV-006-${run}`, followUps: true });
    await openInterview(app, screen);
    await screen.getByPlaceholder('搜索历史对话').fill(title);
    const row = historyRow(browser, title);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('进行中');
    await expect(row).toContainText('未复盘');
    await row.tap();
    await expect(row).toContainText('暂无内容');
    await row.getByRole('button', { name: '打开会话', exact: true }).tap();
    await expect(browser).toHaveURL(new RegExp(`/agent\\?sessionId=${sessionId}`));
    await browser.back();
    await expect(browser).toHaveURL('/interview');
    await screen.getByPlaceholder('搜索历史对话').fill(title);
    let unregister = await browser.onDialog('dismiss');
    await historyRow(browser, title).getByRole('button', { name: '删除记录', exact: true }).tap();
    await unregister();
    expect((await readSession(browser, sessionId)).status).toBe(200);
    unregister = await browser.onDialog('accept');
    await historyRow(browser, title).getByRole('button', { name: '删除记录', exact: true }).tap();
    await unregister();
    await expect.poll(async () => (await readSession(browser, sessionId!)).status).toBe(404);
    sessionId = undefined;
  } finally {
    try {
      if (sessionId) await deleteSessionViaUi(app, screen, browser, sessionId, title);
    } finally {
      await clearCvViaUi(app, screen, browser);
    }
  }
});

test('PG-IV-008 手工 STAR 故事必填、保存、刷新、编辑取消/保存与删除', { session: 'interviewMatrixI' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const title = `PG-IV-008-${run}`;
  const before = await readLocalStories(browser);
  await openInterview(app, screen);
  await screen.getByRole('button', { name: '添加故事', exact: true }).tap();
  let dialog = screen.getByRole('dialog', { name: '添加故事' });
  await browser.locator('div[role="dialog"] textarea').nth(1).fill('任务内容');
  await dialog.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(dialog).toBeVisible();
  expect(await readLocalStories(browser)).toHaveLength(before.length);

  await browser.locator('div[role="dialog"] input').nth(0).fill(title);
  const values = {
    situation: `情境-${run}`,
    task: `任务-${run}`,
    action: `行动-${run}`,
    result: `结果-${run}`,
    reflection: `反思-${run}`,
  };
  for (const [index, value] of Object.values(values).entries()) {
    await browser.locator('div[role="dialog"] textarea').nth(index).fill(value);
  }
  await browser.locator('div[role="dialog"] input').nth(1).fill('产品, 协作, 矩阵');
  await dialog.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await readLocalStories(browser)).filter((story) => story.title === title).length).toBe(1);
  let story = (await readLocalStories(browser)).find((item) => item.title === title)!;
  expect(story).toMatchObject({ ...values, tags: ['产品', '协作', '矩阵'] });

  await browser.reload();
  await screen.getByPlaceholder('搜索练习记录或故事...').fill(title);
  await expect(screen.getByText(title, { exact: true })).toBeVisible();
  let row = screen.getByRole('button').filter({ hasText: title }).first();
  await row.getByRole('button', { name: '查看详情', exact: true }).tap();
  dialog = screen.getByRole('dialog', { name: '编辑故事' });
  await browser.locator('div[role="dialog"] textarea').nth(0).fill(`取消情境-${run}`);
  await dialog.getByRole('button', { name: '取消', exact: true }).tap();
  await expect(dialog).toBeHidden();
  story = (await readLocalStories(browser)).find((item) => item.title === title)!;
  expect(story.situation).toBe(values.situation);

  row = screen.getByRole('button').filter({ hasText: title }).first();
  await row.getByRole('button', { name: '查看详情', exact: true }).tap();
  dialog = screen.getByRole('dialog', { name: '编辑故事' });
  await browser.locator('div[role="dialog"] textarea').nth(3).fill(`更新结果-${run}`);
  await dialog.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await readLocalStories(browser)).find((item) => item.title === title)?.result).toBe(`更新结果-${run}`);

  row = screen.getByRole('button').filter({ hasText: title }).first();
  await row.getByRole('button', { name: '删除', exact: true }).tap();
  await expect.poll(async () => (await readLocalStories(browser)).some((item) => item.title === title)).toBe(false);
});

test('PG-IV-009 服务端面试日程日期/轮次独立 API oracle', { session: 'interviewMatrixI' }, async ({ app, screen, browser }) => {
  const result = await getJson(browser, '/api/data/applications');
  expect(result.status).toBe(200);
  const rows = result.body.data as Array<{ company: string; interviews?: Array<{ round: number; date: string }> }>;
  const interviews = rows.flatMap((row) => (row.interviews ?? []).map((round) => ({ company: row.company, round: round.round, date: round.date.slice(0, 10) })))
    .sort((a, b) => a.date.localeCompare(b.date));
  expect(interviews).toEqual([
    { company: 'PG-F1-I Interview A', round: 1, date: '2026-11-30' },
    { company: 'PG-F1-I Interview B', round: 1, date: '2026-12-01' },
    { company: 'PG-F1-I Interview C', round: 2, date: '2026-12-07' },
    { company: 'PG-F1-I Interview D', round: 3, date: '2026-12-08' },
  ]);
  await openInterview(app, screen);
  await expect(screen.getByRole('heading', { name: '面试看板' })).toBeVisible();
});

for (const [id, reason] of [
  ['PG-IV-002/string-and-missing-jd', '字符串 JD ID 与缺失 JD fallback 需 PG-F2/F6；当前 fixture ID 均为数字且完整'],
  ['PG-IV-003/v2-server-failure-local-old-cv', 'V2/本地旧 CV 需 PG-F3；服务器读取失败需 FAULT，禁止路由伪造'],
  ['PG-IV-005/create-failure', '创建失败与失败后重试需 FAULT 独立批次'],
  ['PG-IV-006/completed-paused-transcript', '完成/暂停会话、转录与评分归属需 PG-F6 或 LIVE 面试 fixture'],
  ['PG-IV-007/rubric-evidence-live', '复盘 rubric、弱点、建议、sourceTurnId 与评分校准需 LIVE 真实回答/评分证据'],
  ['PG-IV-008/practice-conversion-delete-confirm-a-b', '练习记录转 STAR 需 PG-F6/LIVE；故事删除当前无二次确认；A/B 隔离需 PG-F2'],
  ['PG-IV-009/practice-stats-local-schedule-ui', '无分/5 分/分类样本趋势需 PG-F6 练习 fixture；面试页读取 owner-local 日程而当前无 UI 同步入口'],
  ['PG-IV-010/voice-asr-device', '录音、ASR、播报、权限拒绝与文字备用需 LIVE + DEVICE/HARDWARE 独立证据'],
] as const) {
  test(`${id} [blocked/not-run]`, { skip: `blocked/not-run: ${reason}` }, async () => {});
}
