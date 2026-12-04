import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';
import { readLatestDownload } from '../helpers/download';

// Business mutations are performed through Tracker controls and restored through
// the same UI. API calls are authenticated GET-only independent read-backs.
type InterviewRound = { id: number; round: number; totalRounds?: number; date: string; contact: string; location: string; notes: string };
type Reminder = { id: number; requestId: string; title: string; dueAt: string; status: string };
type ApplicationRow = {
  id: number;
  num: number;
  date: string;
  company: string;
  role: string;
  score: number;
  status: string;
  updated_at: string;
  interviews?: InterviewRound[];
  reminders?: Reminder[];
};
type ApplicationEvent = { event_type: string; from_status: string | null; to_status: string; source: string; note?: string };
type ApplicationContext = { application: ApplicationRow; events: ApplicationEvent[] };
type ApiBody = { success: boolean; data?: unknown; error?: string };

const statusLabels: Record<string, string> = {
  evaluated: '已评估',
  applied: '已投递',
  responded: '已回复',
  interview: '面试中',
  offer: '已获Offer',
  rejected: '已拒绝',
  discarded: '已放弃',
  skip: '跳过',
};
const statuses = Object.keys(statusLabels);
const fixtureCompanies = statuses.flatMap((status) => [1, 2].map((variant) => `PG-F1-R ${status} ${variant}`));
const companyLocator = (screen: Screen) => screen.getByText(/^PG-F1-R (evaluated|applied|responded|interview|offer|rejected|discarded|skip) [12]$/);

async function getJson(browser: Browser, path: string): Promise<{ status: number; body: ApiBody }> {
  return JSON.parse(await browser.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({ status: response.status, body });
  }, path)) as { status: number; body: ApiBody };
}

async function readApplications(browser: Browser, query = ''): Promise<ApplicationRow[]> {
  const result = await getJson(browser, `/api/data/applications${query}`);
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as ApplicationRow[]).map((row) => ({ ...row, id: Number(row.id), num: Number(row.num) }));
}

async function applicationByCompany(browser: Browser, company: string): Promise<ApplicationRow> {
  const rows = (await readApplications(browser)).filter((row) => row.company === company);
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function readApplicationContext(browser: Browser, id: number): Promise<ApplicationContext> {
  const result = await getJson(browser, `/api/data/applications?context=1&id=${id}`);
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return result.body.data as ApplicationContext;
}

async function openTracker(app: App, screen: Screen) {
  await app.open('/tracker');
  await expect(screen.getByRole('heading', { name: '投递追踪' })).toBeVisible();
  await expect(screen.getByText('16 条投递记录', { exact: true })).toBeVisible();
}

async function setStatusViaDropdown(screen: Screen, company: string, status: string) {
  await screen.getByRole('button', { name: `更改${company}的状态`, exact: true }).tap();
  await screen.getByRole('button', { name: statusLabels[status], exact: true }).last().tap();
}

async function openDetail(screen: Screen, company: string, role: string) {
  await screen.getByRole('button', { name: `查看投递详情：${company} ${role}`, exact: true }).tap();
  const dialog = screen.getByRole('dialog', { name: '投递详情' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(company);
  return dialog;
}

function rowFor(browser: Browser, company: string) {
  return browser.locator(`//button[@aria-label="更改${company}的状态"]/ancestor::div[.//input[@type="checkbox"]][1]`);
}

function checkboxFor(browser: Browser, company: string) {
  return rowFor(browser, company).getByRole('checkbox');
}

function kanbanColumn(browser: Browser, status: string) {
  return browser.locator('div.w-56').filter({ hasText: statusLabels[status] }).last();
}

function draggableCard(browser: Browser, company: string) {
  return browser.locator('div[draggable="true"]').filter({ hasText: company });
}

function rowAction(browser: Browser, company: string, label: string) {
  return rowFor(browser, company).getByRole('button', { name: label, exact: true });
}

function markdownRows(markdown: string) {
  return markdown.split('\n').filter((line) => /^\| \d+ \|/.test(line));
}

test.setup('authenticate PG-F1-R for Tracker matrix', { sessions: ['trackerMatrixR'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('trackerMatrixR');
});

test.setup('authenticate PG-F1-I for Tracker matrix', { sessions: ['trackerMatrixI'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1I');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('trackerMatrixI');
});

test.beforeEach(async ({ app }) => {
  await app.open('/tracker');
});

for (const view of ['list', 'grouped', 'kanban'] as const) {
  test(`PG-TRACK-001/${view} 八状态各两条且主键不重复`, { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
    const rows = await readApplications(browser);
    expect(rows).toHaveLength(16);
    expect(new Set(rows.map((row) => row.id)).size).toBe(16);
    for (const status of statuses) expect(rows.filter((row) => row.status === status)).toHaveLength(2);
    await openTracker(app, screen);
    if (view === 'grouped') {
      await screen.getByRole('button', { name: '分组视图', exact: true }).tap();
      await expect(screen.getByText('2 条', { exact: true })).toHaveCount(8);
    }
    if (view === 'kanban') {
      await screen.getByRole('button', { name: '看板视图', exact: true }).tap();
      for (const status of statuses) {
        const column = kanbanColumn(browser, status);
        await expect(column).toBeVisible();
        for (const variant of [1, 2]) await expect(column.filter({ hasText: `PG-F1-R ${status} ${variant}` })).toBeVisible();
      }
    }
    for (const company of fixtureCompanies) await expect(screen.getByText(company, { exact: true })).toBeVisible();
  });
}

test('PG-TRACK-002 公司/岗位搜索、状态 URL、刷新与日期升降序', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const rows = await readApplications(browser);
  const expectedDesc = [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.num - a.num).map((row) => row.company);
  const expectedAsc = [...rows].sort((a, b) => a.date.localeCompare(b.date) || b.num - a.num).map((row) => row.company);
  await openTracker(app, screen);
  await expect.poll(async () => companyLocator(screen).allTextContents()).toEqual(expectedDesc);
  await screen.getByPlaceholder('搜索公司或岗位...').fill('PG-F1-R applied 1');
  await expect(companyLocator(screen)).toHaveCount(1);
  await expect(screen.getByText('PG-F1-R applied 1', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '清空搜索', exact: true }).tap();
  await screen.getByPlaceholder('搜索公司或岗位...').fill('PM responded 2');
  await expect(companyLocator(screen)).toHaveCount(1);
  await screen.getByRole('button', { name: '清空搜索', exact: true }).tap();
  await screen.getByRole('combobox').selectOption({ value: 'applied' });
  await expect(browser).toHaveURL('/tracker?status=applied');
  await expect(companyLocator(screen)).toHaveCount(2);
  await browser.reload();
  await expect(companyLocator(screen)).toHaveCount(2);
  await screen.getByRole('combobox').selectOption({ value: 'all' });
  await expect(browser).toHaveURL('/tracker');
  await screen.getByRole('button', { name: '日期', exact: true }).tap();
  await expect.poll(async () => companyLocator(screen).allTextContents()).toEqual(expectedAsc);
  await screen.getByRole('button', { name: '日期', exact: true }).tap();
  await expect.poll(async () => companyLocator(screen).allTextContents()).toEqual(expectedDesc);
  expect(await readApplications(browser)).toHaveLength(16);
});

for (const status of statuses) {
  test(`PG-TRACK-002/status-${status} 深链真实筛选且刷新保持`, { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
    const expected = (await readApplications(browser, `?status=${status}`)).map((row) => row.company).sort();
    expect(expected).toHaveLength(2);
    await app.open(`/tracker?status=${status}`);
    await expect(screen.getByRole('combobox')).toHaveValue(status);
    await expect.poll(async () => (await companyLocator(screen).allTextContents()).sort()).toEqual(expected);
    await browser.reload();
    await expect.poll(async () => (await companyLocator(screen).allTextContents()).sort()).toEqual(expected);
  });
}

test('PG-TRACK-002 非法 status 深链被清除并恢复全部', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  await app.open('/tracker?status=not-a-status');
  await expect(browser).toHaveURL('/tracker');
  await expect(companyLocator(screen)).toHaveCount(16);
});

test('PG-TRACK-003 下拉与下一步动作逐次真实保存并刷新', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R evaluated 1';
  const original = await applicationByCompany(browser, company);
  expect(original.status).toBe('evaluated');
  try {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, 'applied');
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe('applied');
    expect((await readApplicationContext(browser, original.id)).events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: 'status_changed', from_status: 'evaluated', to_status: 'applied', source: 'tracker_page' }),
    ]));
    await browser.reload();
    await expect(screen.getByRole('button', { name: `更改${company}的状态`, exact: true })).toContainText('已投递');
    const detail = await openDetail(screen, company, original.role);
    await detail.getByRole('button', { name: '记录 HR 回复', exact: true }).tap();
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe('responded');
    expect((await readApplicationContext(browser, original.id)).events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: 'status_changed', from_status: 'applied', to_status: 'responded', source: 'tracker_page' }),
    ]));
    await browser.reload();
    await expect(screen.getByRole('button', { name: `更改${company}的状态`, exact: true })).toContainText('已回复');
  } finally {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, original.status);
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
  }
});

test('PG-TRACK-003 看板拖拽真实保存并在刷新后保持', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R applied 2';
  const original = await applicationByCompany(browser, company);
  expect(original.status).toBe('applied');
  try {
    await openTracker(app, screen);
    await screen.getByRole('button', { name: '看板视图', exact: true }).tap();
    await draggableCard(browser, company).dragTo(kanbanColumn(browser, 'responded'));
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe('responded');
    await browser.reload();
    await expect(screen.getByRole('button', { name: `更改${company}的状态`, exact: true })).toContainText('已回复');
  } finally {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, original.status);
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
  }
});

test('PG-TRACK-004 skip/discarded/rejected/重新评估逐次读回', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R evaluated 2';
  const original = await applicationByCompany(browser, company);
  expect(original.status).toBe('evaluated');
  try {
    await openTracker(app, screen);
    for (const status of ['skip', 'discarded', 'rejected', 'evaluated']) {
      await setStatusViaDropdown(screen, company, status);
      await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(status);
    }
    await browser.reload();
    await expect(screen.getByRole('button', { name: `更改${company}的状态`, exact: true })).toContainText('已评估');
  } finally {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, original.status);
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
  }
});

test('PG-TRACK-004 拖到同状态不产生状态变化', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R applied 1';
  const before = await applicationByCompany(browser, company);
  await openTracker(app, screen);
  await screen.getByRole('button', { name: '看板视图', exact: true }).tap();
  await draggableCard(browser, company).dragTo(kanbanColumn(browser, 'applied'));
  const after = await applicationByCompany(browser, company);
  expect(after.status).toBe(before.status);
  expect(after.updated_at).toBe(before.updated_at);
});

test('PG-TRACK-005 首次面试弹窗取消不提前写入', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R evaluated 2';
  const before = await applicationByCompany(browser, company);
  await openTracker(app, screen);
  const detail = await openDetail(screen, company, before.role);
  await detail.getByRole('button', { name: '添加轮次', exact: true }).tap();
  const dialog = screen.getByRole('dialog', { name: '面试轮次' });
  await dialog.getByRole('spinbutton', { name: '面试轮次', exact: true }).fill('1');
  await dialog.getByLabel('面试时间', { exact: true }).fill('2026-12-08T10:00');
  await dialog.getByLabel('面试备注', { exact: true }).fill('PG-TRACK-005-cancel');
  await dialog.getByRole('button', { name: '取消', exact: true }).tap();
  await expect(dialog).toBeHidden();
  const after = await applicationByCompany(browser, company);
  expect(after.status).toBe(before.status);
  expect(after.interviews).toEqual(before.interviews);
});

test('PG-TRACK-005 第一/第二轮面试追加、刷新与 API 精确读回', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R evaluated 2';
  const original = await applicationByCompany(browser, company);
  const beforeRounds = original.interviews ?? [];
  const firstNotes = 'PG-TRACK-005-round-1';
  const secondNotes = 'PG-TRACK-005-round-2';
  try {
    await openTracker(app, screen);
    let detail = await openDetail(screen, company, original.role);
    await detail.getByRole('button', { name: '添加轮次', exact: true }).tap();
    let dialog = screen.getByRole('dialog', { name: '面试轮次' });
    await dialog.getByRole('spinbutton', { name: '面试轮次', exact: true }).fill('1');
    await dialog.getByRole('spinbutton', { name: '总轮次', exact: true }).fill('3');
    await dialog.getByLabel('面试时间', { exact: true }).fill('2026-12-08T10:00');
    await dialog.getByLabel('联系人', { exact: true }).fill('PG-TRACK-005 HR');
    await dialog.getByLabel('地点', { exact: true }).fill('PG-TRACK-005 线上');
    await dialog.getByLabel('面试备注', { exact: true }).fill(firstNotes);
    await dialog.getByRole('button', { name: '保存面试记录', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await applicationByCompany(browser, company)).status, { timeout: 15_000 }).toBe('interview');
    let saved = await applicationByCompany(browser, company);
    expect(saved.interviews?.filter((round) => round.round === 1)).toHaveLength(1);
    expect(saved.interviews?.find((round) => round.round === 1)).toMatchObject({ totalRounds: 3, contact: 'PG-TRACK-005 HR', location: 'PG-TRACK-005 线上', notes: firstNotes });

    await browser.reload();
    detail = await openDetail(screen, company, original.role);
    await expect(detail).toContainText('R1');
    await expect(detail).toContainText(firstNotes);
    await detail.getByRole('button', { name: '添加轮次', exact: true }).tap();
    dialog = screen.getByRole('dialog', { name: '面试轮次' });
    await dialog.getByRole('spinbutton', { name: '面试轮次', exact: true }).fill('2');
    await dialog.getByRole('spinbutton', { name: '总轮次', exact: true }).fill('3');
    await dialog.getByLabel('面试时间', { exact: true }).fill('2026-12-09T10:00');
    await dialog.getByLabel('面试备注', { exact: true }).fill(secondNotes);
    await dialog.getByRole('button', { name: '保存面试记录', exact: true }).tap();
    await expect(dialog).toBeHidden();
    saved = await applicationByCompany(browser, company);
    expect(saved.interviews?.filter((round) => round.round === 1)).toHaveLength(1);
    expect(saved.interviews?.filter((round) => round.round === 2)).toHaveLength(1);
    expect(saved.interviews?.find((round) => round.round === 1)?.notes).toBe(firstNotes);
    expect(saved.interviews?.find((round) => round.round === 2)?.notes).toBe(secondNotes);
    expect(saved.interviews?.length).toBe(Math.max(beforeRounds.length, 2));
    await browser.reload();
    detail = await openDetail(screen, company, original.role);
    await expect(detail).toContainText('R2');
    await expect(detail).toContainText(secondNotes);
  } finally {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, original.status);
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
  }
});

test('PG-TRACK-006 跟进提醒双击提交仅一条、可取消并记录 HR 回复', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-R applied 1';
  const original = await applicationByCompany(browser, company);
  const marker = `PG-TRACK-006-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await openTracker(app, screen);
    let detail = await openDetail(screen, company, original.role);
    await detail.getByRole('button', { name: '创建跟进提醒', exact: true }).tap();
    const dialog = screen.getByRole('dialog', { name: '创建跟进提醒' });
    await dialog.getByLabel('提醒内容', { exact: true }).fill(marker);
    await dialog.getByLabel('提醒时间', { exact: true }).fill('2027-01-15T10:00');
    await dialog.getByRole('button', { name: '保存提醒', exact: true }).doubleTap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await applicationByCompany(browser, company)).reminders?.filter((item) => item.title === marker).length).toBe(1);
    let saved = await applicationByCompany(browser, company);
    const reminder = saved.reminders!.find((item) => item.title === marker)!;
    expect(reminder.status).toBe('pending');
    expect(new Date(reminder.dueAt).toISOString()).toBe('2027-01-15T02:00:00.000Z');
    expect((await readApplicationContext(browser, original.id)).events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: 'reminder_created', source: 'tracker_page', note: marker }),
    ]));
    await browser.reload();
    detail = await openDetail(screen, company, original.role);
    await expect(detail).toContainText(marker);
    await detail.getByRole('button', { name: '取消提醒', exact: true }).tap();
    await expect.poll(async () => (await applicationByCompany(browser, company)).reminders?.find((item) => item.id === reminder.id)?.status).toBe('cancelled');
    expect((await readApplicationContext(browser, original.id)).events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: 'reminder_cancelled', source: 'tracker_page', note: marker }),
    ]));
    await detail.getByRole('button', { name: '关闭', exact: true }).tap();
    detail = await openDetail(screen, company, original.role);
    await detail.getByRole('button', { name: '记录 HR 回复', exact: true }).tap();
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe('responded');
    saved = await applicationByCompany(browser, company);
    expect(saved.reminders?.filter((item) => item.title === marker)).toHaveLength(1);
  } finally {
    await openTracker(app, screen);
    await setStatusViaDropdown(screen, company, original.status);
    await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
  }
});

test('PG-TRACK-007 详情面试历史、关闭保留筛选与焦点', { session: 'trackerMatrixI' }, async ({ app, screen, browser }) => {
  const company = 'PG-F1-I Interview B';
  const row = await applicationByCompany(browser, company);
  await app.open('/tracker?status=interview');
  await expect(screen.getByText(/^PG-F1-I Interview [A-D]$/)).toHaveCount(4);
  const trigger = screen.getByRole('button', { name: `查看投递详情：${company} ${row.role}`, exact: true });
  const detail = await openDetail(screen, company, row.role);
  await expect(detail).toContainText('R1');
  await expect(detail).toContainText('合成 HR');
  await expect(detail).toContainText('PG-F1-I fixture');
  await expect(detail.getByRole('link', { name: '查看评估报告', exact: true })).toHaveCount(0);
  await detail.getByRole('button', { name: '关闭', exact: true }).tap();
  await expect(detail).toBeHidden();
  await expect(browser).toHaveURL('/tracker?status=interview');
  await expect(trigger).toBeFocused();
  expect((await readApplications(browser, '?status=interview')).map((item) => item.company).sort()).toEqual([
    'PG-F1-I Interview A', 'PG-F1-I Interview B', 'PG-F1-I Interview C', 'PG-F1-I Interview D',
  ]);
});

test('PG-TRACK-008 选中导出、取消选择与文件集合精确', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  await openTracker(app, screen);
  const first = checkboxFor(browser, 'PG-F1-R applied 1');
  const second = checkboxFor(browser, 'PG-F1-R evaluated 1');
  await expect(first).toHaveCount(1);
  await expect(second).toHaveCount(1);
  await first.check();
  await second.check();
  await expect(screen.getByRole('button', { name: '导出已选 (2)', exact: true })).toBeVisible();
  let download = await browser.waitForDownload(() => screen.getByRole('button', { name: '导出已选 (2)', exact: true }).tap());
  expect(download.suggestedFilename).toBe('applications.md');
  let markdown = (await readLatestDownload(download.suggestedFilename)).content.toString('utf8');
  expect(markdownRows(markdown)).toHaveLength(2);
  expect(markdown).toContain('| PG-F1-R applied 1 | PM applied 1 |');
  expect(markdown).toContain('| PG-F1-R evaluated 1 | PM evaluated 1 |');
  expect(markdown).not.toContain('PG-F1-R applied 2');
  await second.uncheck();
  await expect(screen.getByRole('button', { name: '导出已选 (1)', exact: true })).toBeVisible();
  download = await browser.waitForDownload(() => screen.getByRole('button', { name: '导出已选 (1)', exact: true }).tap());
  markdown = (await readLatestDownload(download.suggestedFilename)).content.toString('utf8');
  expect(markdownRows(markdown)).toHaveLength(1);
  expect(markdown).toContain('PG-F1-R applied 1');
  await first.uncheck();
  await expect(screen.getByRole('button', { name: /导出已选/ })).toHaveCount(0);
});

test('PG-TRACK-008 当前筛选导出仅包含 applied 两条', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  await openTracker(app, screen);
  await screen.getByRole('combobox').selectOption({ value: 'applied' });
  const expected = await readApplications(browser, '?status=applied');
  expect(expected).toHaveLength(2);
  const download = await browser.waitForDownload(() => screen.getByRole('button', { name: '导出全部', exact: true }).tap());
  const markdown = (await readLatestDownload(download.suggestedFilename)).content.toString('utf8');
  expect(markdownRows(markdown)).toHaveLength(2);
  for (const row of expected) expect(markdown).toContain(`| ${row.company} | ${row.role} |`);
  expect(markdown).not.toContain('PG-F1-R evaluated 1');
});

for (const intent of [
  { label: '谈薪策略', value: 'negotiate' },
  { label: 'HR 问询点', value: 'ask_hr' },
] as const) {
  test(`PG-TRACK-009 Offer 庆祝不重复写且 ${intent.label} 绑定正确`, { session: 'trackerMatrixI' }, async ({ app, screen, browser }) => {
    const company = 'PG-F1-I Interview A';
    const original = await applicationByCompany(browser, company);
    expect(original.status).toBe('interview');
    try {
      await app.open('/tracker?status=interview');
      const detail = await openDetail(screen, company, original.role);
      await detail.getByRole('button', { name: '标记 Offer', exact: true }).tap();
      const celebration = screen.getByTestId('landing-celebration');
      await expect(celebration).toBeVisible();
      await expect(celebration).toContainText(`${company} · ${original.role}`);
      // The sheet stays modal after marking Offer, so the celebration behind it is
      // aria-hidden and pointer-blocked until the sheet is closed.
      await detail.getByRole('button', { name: '关闭', exact: true }).tap();
      await expect(detail).toBeHidden();
      await screen.getByRole('button', { name: '收下这份喜悦', exact: true }).tap();
      await expect(celebration).toBeHidden();
      await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe('offer');
      await browser.reload();
      await expect(screen.getByTestId('landing-celebration')).toHaveCount(0);
      await app.open('/tracker');
      await expect(screen.getByRole('heading', { name: '投递追踪' })).toBeVisible();
      const detailAfterReload = await openDetail(screen, company, original.role);
      await detailAfterReload.getByRole('button', { name: intent.label, exact: true }).tap();
      await expect(browser).toHaveURL(/\/agent\?/);
      const url = new URL(await browser.url());
      expect(url.pathname).toBe('/agent');
      expect(url.searchParams.get('newSession')).toBe('1');
      expect(url.searchParams.get('intent')).toBe(intent.value);
      expect(url.searchParams.get('applicationId')).toBe(String(original.id));
      expect(url.searchParams.get('company')).toBe(company);
      expect(url.searchParams.get('role')).toBe(original.role);
    } finally {
      await app.open('/tracker');
      await expect(screen.getByRole('heading', { name: '投递追踪' })).toBeVisible();
      const current = await applicationByCompany(browser, company);
      if (current.status !== original.status) await setStatusViaDropdown(screen, company, original.status);
      await expect.poll(async () => (await applicationByCompany(browser, company)).status).toBe(original.status);
    }
  });
}

test('PG-TRACK-010 小屏列表与详情动作可达且无整体横溢出', { session: 'trackerMatrixR' }, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await openTracker(app, screen);
  await expect(screen.getByPlaceholder('搜索公司或岗位...')).toBeVisible();
  await expect(screen.getByRole('combobox')).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const row = await applicationByCompany(browser, 'PG-F1-R applied 1');
  const detail = await openDetail(screen, row.company, row.role);
  await expect(detail.getByRole('button', { name: '记录 HR 回复', exact: true })).toBeVisible();
  await expect(detail.getByRole('button', { name: '创建跟进提醒', exact: true })).toBeVisible();
  await detail.getByRole('button', { name: '关闭', exact: true }).tap();
  await expect(detail).toBeHidden();
});

for (const [id, reason] of [
  ['PG-TRACK-002/score-company-sort', '当前 Tracker UI 只提供日期排序，分数/公司排序控件未实现，属实现缺口'],
  ['PG-TRACK-004/invalid-drag-payload', '无原生无效拖数据入口；须合成 DragEvent/FAULT harness，不能伪装真实用户通过'],
  ['PG-TRACK-006/network-failure', '网络失败、超时与失败后重试需独立 FAULT 批次，禁止路由伪造'],
  ['PG-TRACK-007/report-link-long-notes', 'fixture application 无 report_path，UI 无补写入口；长备注需 PG-F6'],
  ['PG-TRACK-007/no-report-explicit', '当前详情对无 report_path 记录不渲染明确“无报告”状态，属实现缺口'],
  ['PG-TRACK-009/reduced-motion', 'reduced-motion 需真实浏览器媒体模拟与视觉证据，当前 fixture 未提供'],
  ['PG-TRACK-010/concurrency-fault-large-list', '双 tab 并发需独立多标签 harness；404/500/超时需 FAULT；大列表需 PG-F6'],
] as const) {
  test(`${id} [blocked/not-run]`, { skip: `blocked/not-run: ${reason}` }, async () => {});
}
