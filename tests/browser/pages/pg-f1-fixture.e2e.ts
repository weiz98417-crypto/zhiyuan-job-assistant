import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

const fixedClockScript = `(() => {
  const RealDate = Date;
  const fixed = RealDate.parse('2026-11-30T10:00:00+08:00');
  class FixedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  window.Date = FixedDate;
})();`;

test.setup('authenticate PG-F1-R', { sessions: ['pgF1R'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1R');
});

test.setup('authenticate PG-F1-I', { sessions: ['pgF1I'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1I');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1I');
});

test.setup('authenticate PG-F0', { sessions: ['pgF0'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF0');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF0');
});

test('PG-F1-R API 与首页指标符合冻结 oracle', { session: 'pgF1R' }, async ({ app, screen, browser }) => {
  await browser.addInitScript(fixedClockScript);
  await app.open('/');
  await expect(screen.getByRole('heading', { name: '今日手账' })).toBeVisible();
  await expect(screen.getByRole('region', { name: '本周进展' })).toBeVisible();
  const data = await browser.evaluate(async () => {
    const read = async (url: string) => (await (await fetch(url, { cache: 'no-store' })).json()).data;
    const [applications, reports, offers] = await Promise.all([
      read('/api/data/applications'),
      read('/api/data/reports'),
      read('/api/offers'),
    ]);
    const statusCounts: Record<string, number> = {};
    for (const app of applications) statusCounts[app.status] = (statusCounts[app.status] ?? 0) + 1;
    return {
      applicationCount: applications.length,
      statusCounts,
      reportCount: reports.length,
      reportScores: reports
        .sort((a: { report_num: number }, b: { report_num: number }) => a.report_num - b.report_num)
        .map((report: { overall_score: number | null }) => report.overall_score),
      offerCount: offers.length,
    };
  });
  expect(data.applicationCount).toBe(16);
  expect(data.statusCounts).toEqual({ evaluated: 2, applied: 2, responded: 2, interview: 2, offer: 2, rejected: 2, discarded: 2, skip: 2 });
  expect(data.reportCount).toBe(10);
  expect(data.reportScores).toEqual([0, 3.49, 3.5, 3.99, 4, 4.49, 4.5, 4.99, 5, null]);
  expect(data.offerCount).toBe(4);

  const progress = screen.getByRole('region', { name: '本周进展' });
  await expect(progress).toBeVisible();
  await expect(progress.getByText('10', { exact: true })).toBeVisible();
  await expect(progress.getByText('8', { exact: true })).toBeVisible();
  await expect(progress.getByText('2', { exact: true })).toBeVisible();
  await expect(progress.getByText('4', { exact: true })).toBeVisible();
  await expect(progress).toContainText('本周新增 8');
  await expect(progress).toContainText('平均匹配分 4.0');
});

test('PG-F1-R 报告页把未知评分显示为待复核', { session: 'pgF1R' }, async ({ app, browser }) => {
  await browser.addInitScript(fixedClockScript);
  await app.open('/evaluate/reports');
  const cards = browser.locator('div.cursor-pointer').filter({ hasText: 'PG-F1-R Report' });
  await expect(cards).toHaveCount(10);
  const unknown = cards.filter({ hasText: 'PG-F1-R Report R10' });
  await expect(unknown).toBeVisible();
  await expect(unknown).toContainText('待复核');
});

test('PG-F1-I 服务端未来面试与浏览器本地日程一致', { session: 'pgF1I' }, async ({ app, screen, browser }) => {
  await browser.addInitScript(fixedClockScript);
  await app.open('/');
  await expect(screen.getByRole('heading', { name: '今日手账' })).toBeVisible();
  await expect(screen.getByRole('region', { name: '本周进展' })).toBeVisible();
  const applications = await browser.evaluate(async () => {
    const response = await fetch('/api/data/applications', { cache: 'no-store' });
    const body = await response.json();
    return { status: response.status, data: body.data };
  });
  expect(applications.status).toBe(200);
  expect(applications.data).toHaveLength(5);
  expect(applications.data.reduce((count: number, app: { interviews?: unknown[] }) => count + (app.interviews?.length ?? 0), 0)).toBe(4);

  const seeded = await browser.evaluate(async () => {
    const owner = JSON.parse(localStorage.getItem('zhiyuan:active-owner:v1') || '{}');
    if (!owner.ownerId) throw new Error('Missing browser owner');
    const name = `zhiyuan:owner:${encodeURIComponent(owner.ownerId)}`;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = [
      { company: 'PG-F1-I Interview A', role: 'PM A', round: 1, date: '2026-11-30', time: '10:00', format: 'video', checklist: [] },
      { company: 'PG-F1-I Interview B', role: 'PM B', round: 1, date: '2026-12-01', time: '10:00', format: 'video', checklist: [] },
      { company: 'PG-F1-I Interview C', role: 'PM C', round: 2, date: '2026-12-07', time: '10:00', format: 'video', checklist: [] },
      { company: 'PG-F1-I Interview D', role: 'PM D', round: 3, date: '2026-12-08', time: '10:00', format: 'video', checklist: [] },
    ];
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('interviews', 'readwrite');
      const store = transaction.objectStore('interviews');
      store.clear();
      for (const record of records) store.add(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    const count = await new Promise<number>((resolve, reject) => {
      const request = database.transaction('interviews', 'readonly').objectStore('interviews').count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return count;
  });
  expect(seeded).toBe(4);

  await browser.reload();
  const actions = screen.getByRole('region', { name: '接下来要做' });
  await expect(actions).toContainText('PG-F1-I Interview A');
  await expect(actions).toContainText('PG-F1-I Interview B');
  await expect(actions).toContainText('面试中记录已有 4 天未更新');
  await expect(actions).not.toContainText('PG-F1-I Interview D');
});

test('PG-HOME-001 PG-F0 空态不伪造指标并可进入真实入口', { session: 'pgF0' }, async ({ app, screen }) => {
  await app.open('/');
  await expect(screen.getByRole('heading', { name: '评估第一份 JD' })).toBeVisible();
  await expect(screen.getByText('从一份真实 JD 开始，建立你的求职节奏', { exact: true })).toBeVisible();
  const progress = screen.getByRole('region', { name: '本周进展' });
  await expect(progress.getByText('—', { exact: true })).toHaveCount(4);
  await expect(screen.getByRole('link', { name: '评估第一份 JD' })).toHaveAttribute('href', '/evaluate');
});

test('PG-HOME-006 单 API 失败显示错误并在恢复后刷新真实指标', { session: 'pgF1R' }, async ({ app, screen, browser }) => {
  await browser.addInitScript(fixedClockScript);
  await browser.route('**/api/data/reports', (route) => route.fulfill({ status: 500, json: { success: false, error: 'synthetic report failure' } }));
  await app.open('/');
  await expect(screen.getByRole('alert').filter({ hasText: '求职数据未能加载' })).toBeVisible();
  await expect(screen.getByRole('region', { name: '本周进展' })).toBeHidden();
  await browser.unroute('**/api/data/reports');
  await screen.getByRole('button', { name: '重新同步' }).first().tap();
  const progress = screen.getByRole('region', { name: '本周进展' });
  await expect(progress).toBeVisible();
  await expect(progress.getByText('10', { exact: true })).toBeVisible();
  await expect(progress).toContainText('本周新增 8');
});

test('PG-HOME-006 三个 API 全失败不伪装零数据', { session: 'pgF1R' }, async ({ app, screen, browser }) => {
  await browser.addInitScript(fixedClockScript);
  for (const path of ['**/api/data/applications', '**/api/data/reports', '**/api/offers']) {
    await browser.route(path, (route) => route.fulfill({ status: 503, json: { success: false, error: 'synthetic unavailable' } }));
  }
  await app.open('/');
  await expect(screen.getByRole('alert').filter({ hasText: '求职数据未能加载' })).toBeVisible();
  await expect(screen.getByRole('region', { name: '本周进展' })).toBeHidden();
  await expect(screen.getByText('本周新增 0', { exact: true })).toBeHidden();
});
