import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';

// UI reads/navigation only in this file. Independent evidence uses GET; no
// model, fault injection, second tab, database access, or browser launch.
for (const [sessionName, account] of [['pgF0AnalyticsMatrix', 'pgF0'], ['pgF1RAnalyticsMatrix', 'pgF1R']] as const) {
  test.setup(`authenticate ${account} for analytics matrix`, { sessions: [sessionName] }, async ({ app, screen, browser, session }) => {
    const user = credentials.user(account);
    await app.open('/login');
    await screen.getByPlaceholder('输入用户名').fill(user.username);
    await screen.getByPlaceholder('输入密码').fill(user.password);
    await screen.getByRole('button', { name: '登 录' }).tap();
    await expect(browser).toHaveURL('/');
    await session.save(sessionName);
  });
}

test.beforeEach(async ({ app }) => {
  await app.open('/analytics');
});

type Distribution = { stage: string; count: number; share: number };
type Snapshot = {
  range: string;
  totalApplications: number;
  ownedApplications: number;
  currentDistribution: Distribution[];
  week: { stats: Record<string, number> };
  previousWeek: { stats: Record<string, number> };
  rejections: { total: number; unknown: number; reasons: unknown[] };
};
type Perception = { totals: Record<string, number>; daily: Array<{ metric: string; count: number }> };

async function getJson<T>(browser: Browser, path: string): Promise<T> {
  const result = JSON.parse(await browser.evaluate(async (url) => {
    const response = await fetch(url, { cache: 'no-store' });
    return JSON.stringify({ status: response.status, body: await response.json() });
  }, path)) as { status: number; body: { success: boolean; data: T } };
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return result.body.data;
}
const readSnapshot = (browser: Browser, range = 'all') => getJson<Snapshot>(browser, `/api/analytics?range=${range}`);

async function openAnalytics(app: App, screen: Screen) {
  await app.open('/analytics');
  await expect(screen.getByRole('heading', { name: '数据分析' })).toBeVisible();
  await expect(screen.getByRole('table', { name: '当前阶段分布' })).toBeVisible();
  await expect(screen.getByText('正在加载统计数据…', { exact: true })).toBeHidden();
}

test('PG-AN-001/empty PG-F0 零数据、八状态、无 NaN/Infinity 与刷新', { session: 'pgF0AnalyticsMatrix' }, async ({ app, screen, browser }) => {
  const data = await readSnapshot(browser);
  expect(data.totalApplications).toBe(0);
  expect(data.ownedApplications).toBe(0);
  expect(data.currentDistribution).toHaveLength(8);
  expect(data.currentDistribution.every((row) => row.count === 0 && row.share === 0)).toBe(true);
  await openAnalytics(app, screen);
  await expect(screen.getByRole('heading', { name: '还没有数据' })).toBeVisible();
  await expect(screen.getByLabel('统计范围')).toContainText('账号共有 0 条');
  await expect(screen.getByRole('table', { name: '当前阶段分布' }).getByRole('row')).toHaveCount(9);
  expect(await screen.getByText(/NaN|Infinity/).count()).toBe(0);
  await expect(screen.getByRole('button', { name: '生成 AI 周报', exact: true })).toBeDisabled();
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '还没有数据' })).toBeVisible();
  const after = await readSnapshot(browser);
  expect(after.totalApplications).toBe(data.totalApplications);
  expect(after.currentDistribution).toEqual(data.currentDistribution);
  expect(after.rejections).toEqual(data.rejections);
  expect(after.week.stats).toEqual(data.week.stats);
});

test('PG-AN-001 PG-F1-R 总16、八状态各2、平均4与独立报告数', { session: 'pgF1RAnalyticsMatrix' }, async ({ app, screen, browser }) => {
  const snapshot = await readSnapshot(browser);
  expect(snapshot.totalApplications).toBe(16);
  expect(snapshot.currentDistribution).toHaveLength(8);
  expect(snapshot.currentDistribution.map((row) => row.count)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  const applications = await getJson<Array<{ score: number | null }>>(browser, '/api/data/applications');
  expect(applications).toHaveLength(16);
  expect(applications.reduce((sum, row) => sum + (row.score ?? 0), 0) / applications.length).toBe(4);
  await openAnalytics(app, screen);
  await screen.getByRole('button', { name: '全部', exact: true }).tap();
  const table = screen.getByRole('table', { name: '当前阶段分布' });
  const labels: Record<string, string> = { evaluated: '已评估', applied: '已投递', responded: '已回复', interview: '面试中', offer: '已获Offer', rejected: '已拒绝', discarded: '已放弃', skip: '跳过' };
  for (const row of snapshot.currentDistribution) {
    await expect(table.getByRole('row').filter({ hasText: labels[row.stage] }).getByRole('cell').first()).toHaveText('2');
    await expect(table.getByRole('row').filter({ hasText: labels[row.stage] }).getByRole('cell').nth(1)).toHaveText(`${row.share}%`);
  }
  await expect(screen.getByLabel('统计范围')).toContainText('账号累计评估报告 10 份');
  await browser.reload();
  await expect(screen.getByRole('button', { name: '8周', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(screen.getByRole('table', { name: '当前阶段分布' }).getByRole('row').filter({ hasText: '已评估' }).getByRole('cell').first()).toHaveText('2');
});

test('PG-AN-002 4周/8周/全部与独立 GET 一致，刷新回到默认范围', { session: 'pgF1RAnalyticsMatrix' }, async ({ app, screen, browser }) => {
  await openAnalytics(app, screen);
  for (const [label, range] of [['4周', '4w'], ['全部', 'all'], ['8周', '8w']] as const) {
    const snapshot = await readSnapshot(browser, range);
    expect(snapshot.range).toBe(range);
    await screen.getByRole('button', { name: label, exact: true }).tap();
    await expect(screen.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(screen.getByLabel('统计范围')).toContainText(`当前阶段按追踪记录日期筛选，共 ${snapshot.totalApplications} 条`);
    expect(snapshot.currentDistribution.reduce((sum, row) => sum + row.count, 0)).toBe(snapshot.totalApplications);
    const cells = await screen.getByRole('table', { name: '当前阶段分布' }).getByRole('cell').allTextContents();
    for (const row of snapshot.currentDistribution) expect(cells).toContain(String(row.count));
  }
  await browser.reload();
  await expect(screen.getByRole('button', { name: '8周', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('PG-AN-004 七日摘要六指标与独立 GET 逐值一致', { session: 'pgF1RAnalyticsMatrix' }, async ({ app, screen, browser }) => {
  const snapshot = await readSnapshot(browser, '8w');
  await openAnalytics(app, screen);
  const week = screen.getByRole('table', { name: '最近7天摘要' });
  const metrics = [['新增追踪', 'totalApplications'], ['实际投递', 'applicationsSent'], ['获得回复', 'responsesReceived'], ['进入面试', 'interviewsReached'], ['已安排面试', 'interviewsScheduled'], ['收到 Offer', 'offersReceived']] as const;
  for (const [label, key] of metrics) {
    const row = week.getByRole('row').filter({ has: screen.getByRole('rowheader', { name: label }) });
    await expect(row.getByRole('cell').nth(0)).toHaveText(String(snapshot.week.stats[key]));
    await expect(row.getByRole('cell').nth(1)).toHaveText(String(snapshot.previousWeek.stats[key]));
  }
  await browser.reload();
  await expect(week).toBeVisible();
});

test('PG-AN-004 感知汇总 totals/daily 与 UI 卡片一致且不阻断统计', { session: 'pgF1RAnalyticsMatrix' }, async ({ app, screen, browser }) => {
  const perception = await getJson<Perception>(browser, '/api/perception-events/summary');
  await openAnalytics(app, screen);
  await expect(screen.getByRole('heading', { name: '信任特征感知（独立近30天）' })).toBeVisible();
  const shown = await browser.evaluate(async () => {
    const heading = Array.from(document.querySelectorAll('h2')).find((node) => node.textContent?.includes('信任特征感知（独立近30天）'));
    return Array.from(heading?.nextElementSibling?.querySelectorAll('p.text-lg') ?? []).map((node) => Number(node.textContent));
  });
  expect(shown).toHaveLength(4);
  expect(shown.reduce((sum, count) => sum + count, 0)).toBe(Object.values(perception.totals).reduce((sum, count) => sum + count, 0));
  expect(perception.daily.every((row) => Number.isInteger(row.count) && row.count >= 0)).toBe(true);
  await expect(screen.getByRole('table', { name: '当前阶段分布' })).toBeVisible();
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '信任特征感知（独立近30天）' })).toBeVisible();
});

test('PG-AN-006 无来源拒因明确未知，不伪造比例或 Offer 日期预测', { session: 'pgF1RAnalyticsMatrix' }, async ({ app, screen, browser }) => {
  const snapshot = await readSnapshot(browser);
  expect(snapshot.rejections.total).toBe(2);
  expect(snapshot.rejections.unknown).toBe(2);
  expect(snapshot.rejections.reasons).toEqual([]);
  await openAnalytics(app, screen);
  await screen.getByRole('button', { name: '全部', exact: true }).tap();
  await expect(screen.getByText('暂无有来源的拒绝原因，不据此推断拒绝模式。')).toBeVisible();
  await expect(screen.getByText('所选追踪记录日期范围内当前拒绝 2 条；其中 2 条没有明确来源的拒因，资料不足。')).toBeVisible();
  await expect(screen.getByText('没有行业平均或可验证预测依据，暂不判断回复率优劣或预计收到 Offer 的日期。')).toBeVisible();
  expect(await screen.getByText(/40%/).count()).toBe(0);
  expect(await screen.getByText(/预计收到 Offer 的日期：/).count()).toBe(0);
  await browser.reload();
  await expect(screen.getByText('暂无有来源的拒绝原因，不据此推断拒绝模式。')).toBeVisible();
});

for (const [id, reason] of [
  ['PG-AN-002/date-boundaries', '缺9周前、跨年、未来/无效日期专用 fixture'],
  ['PG-AN-003', '缺0/19.9/20/39.9/40%与14/15天专用 fixture'],
  ['PG-AN-004/api-failure', 'API不可用恢复需隔离 FAULT 批次'],
  ['PG-AN-005', '[LIVE] AI周报需模型及冻结当周数据'],
  ['PG-AN-007/008', '[LIVE] 拒信/薪资反馈需Agent、来源及A/B隔离 fixture'],
  ['PG-VIS-004/device', '缺真实移动设备/移动引擎，不能以 viewport 代替'],
] as const) test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
