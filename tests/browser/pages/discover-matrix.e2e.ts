import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

type Job = { id: number; company: string; title: string; status: string };
type ApiBody = {
  success?: boolean;
  data?: { jobs?: Job[]; history?: Array<{ scanId: string }>; total?: number; scanId?: string; status?: string };
};

async function getJson(browser: Browser, path: string): Promise<{ status: number; body: ApiBody }> {
  return JSON.parse(await browser.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, { cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    return JSON.stringify({ status: response.status, body });
  }, path)) as { status: number; body: ApiBody };
}

test.setup('authenticate pgF0 for empty discover matrix', { sessions: ['discMatrix006F0'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF0');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('discMatrix006F0');
});

test.setup('authenticate pgF1R for discover readback matrix', { sessions: ['discMatrix001R'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('discMatrix001R');
});

test('PG-DISC-001 岗位列表读取与 GET 状态集合一致（不启动扫描）', { session: 'discMatrix001R' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  await expect(screen.getByRole('heading', { name: '岗位发现', exact: true })).toBeVisible();
  const statuses = ['new', 'viewed', 'saved', 'evaluating', 'evaluated'];
  const batches = await Promise.all(statuses.map((status) => getJson(browser, `/api/scan/jobs?status=${status}&limit=50`)));
  const jobs = batches.flatMap((batch) => batch.body.data?.jobs ?? []);
  expect(batches.every((batch) => batch.status === 200 && batch.body.success === true)).toBe(true);
  if (!jobs.length) {
    await expect(screen.getByRole('heading', { name: /尚未开始岗位发现|本次岗位发现已结束/ })).toBeVisible();
  } else {
    await expect(screen.getByText(jobs[0].company, { exact: true }).first()).toBeVisible();
  }
});

test('PG-DISC-001 空关键词禁用、中英逗号与排除/地点/上限仅规范化展示', { session: 'discMatrix001R' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  const keyword = screen.getByPlaceholder('例如：AI产品经理、大模型产品经理、数据产品经理');
  const start = screen.getByRole('button', { name: '开始岗位发现', exact: true }).first();
  await keyword.fill('   ');
  await expect(start).toBeDisabled();
  await keyword.fill('AI产品经理，Agent产品经理');
  await screen.getByPlaceholder('例如：实习,销售,客服,外包').fill('实习，销售');
  await screen.getByPlaceholder('留空为全国，例如：北京、上海、杭州、深圳').fill(' 上海 ');
  await screen.getByRole('combobox').selectOption('20');
  await expect(start).toBeEnabled();
  await expect(screen.getByText('地点：上海', { exact: true })).toBeVisible();
  await expect(screen.getByText('上限：本次最多展示 20 个岗位机会', { exact: true })).toBeVisible();
  await browser.reload();
  await expect(keyword).toHaveValue('AI产品经理,大模型产品经理,Agent产品经理,数据产品经理,AI运营');
  await expect(screen.getByPlaceholder('例如：实习,销售,客服,外包')).toHaveValue('实习,销售,客服,外包,劳务,兼职,电话销售,地推');
});

test('PG-DISC-006 扫描源 tab 展示静态来源配置且可返回结果', { session: 'discMatrix001R' }, async ({ app, screen }) => {
  await app.open('/discover');
  await screen.getByRole('button', { name: '扫描源', exact: true }).tap();
  await expect(screen.getByText('国内目标公司 · 官网优先 · 平台补扫', { exact: true })).toBeVisible();
  await expect(screen.getByText('大厂产品与数据', { exact: true })).toBeVisible();
  await expect(screen.getByText('内容与社区', { exact: true })).toBeVisible();
  await expect(screen.getByText('AI 与硬件', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '岗位机会', exact: true }).tap();
  await expect(screen.getByPlaceholder('例如：AI产品经理、大模型产品经理、数据产品经理')).toBeVisible();
});

test('PG-DISC-006 扫描历史空态或记录与 GET total/首屏一致', { session: 'discMatrix006F0' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  await screen.getByRole('button', { name: '扫描历史', exact: true }).tap();
  const history = await getJson(browser, '/api/scan/history?page=1&limit=10');
  expect(history.status).toBe(200);
  const rows = history.body.data?.history ?? [];
  if (!rows.length) {
    expect(history.body.data?.total).toBe(0);
    await expect(screen.getByText('暂无扫描历史', { exact: true })).toBeVisible();
  } else {
    await expect(browser.locator('button[aria-expanded]')).toHaveCount(rows.length);
  }
});

test('PG-DISC-006 历史诊断展开/收起与刷新后 GET 再读回', { session: 'discMatrix001R' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  const before = await getJson(browser, '/api/scan/history?page=1&limit=10');
  const first = before.body.data?.history?.[0];
  await screen.getByRole('button', { name: '扫描历史', exact: true }).tap();
  if (!first) {
    await expect(screen.getByText('暂无扫描历史', { exact: true })).toBeVisible();
  } else {
    const trigger = browser.locator('button[aria-expanded]').first();
    await trigger.tap();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await getJson(browser, `/api/scan/status?scanId=${encodeURIComponent(first.scanId)}`)).status).toBe(200);
    await trigger.tap();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '岗位发现', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '扫描历史', exact: true }).tap();
  const after = await getJson(browser, '/api/scan/history?page=1&limit=10');
  expect(after.body.data?.history?.map((row) => row.scanId)).toEqual(before.body.data?.history?.map((row) => row.scanId));
});

test('PG-DISC-008 已跳过列表与 GET dismissed 状态一致（无 fixture 时显式空态）', { session: 'discMatrix006F0' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  await screen.getByRole('button', { name: '已跳过', exact: true }).tap();
  const dismissed = await getJson(browser, '/api/scan/jobs?status=dismissed&limit=50');
  expect(dismissed.status).toBe(200);
  const jobs = dismissed.body.data?.jobs ?? [];
  if (!jobs.length) {
    await expect(screen.getByRole('heading', { name: /尚未开始岗位发现|本次岗位发现已结束/ })).toBeVisible();
  } else {
    await expect(screen.getByText(jobs[0].company, { exact: true }).first()).toBeVisible();
    await expect(screen.getByRole('button', { name: '恢复', exact: true }).first()).toBeVisible();
  }
});

test('PG-DISC-002 当前 active 扫描 GET 与页面 running/pending 展示一致', { session: 'discMatrix001R' }, async ({ app, screen, browser }) => {
  await app.open('/discover');
  const active = await getJson(browser, '/api/scan/status?active=true');
  expect(active.status).toBe(200);
  const scan = active.body.data;
  if (scan && (scan.status === 'running' || scan.status === 'pending')) {
    await expect(screen.getByRole('button', { name: '取消扫描', exact: true })).toBeVisible();
    await expect(screen.getByText(/正在扫描 \d+\/\d+ 家公司/)).toBeVisible();
  } else {
    await expect(screen.getByRole('button', { name: '取消扫描', exact: true })).toBeHidden();
  }
});

for (const [id, reason] of [
  ['PG-DISC-002/004/005-real-scan-cancel-external', '避免真实扫描；pending/running 生命周期、取消竞争、外站超时/验证码需 FAULT + PG-F5 受控站点'],
  ['PG-DISC-008/skip-undo-write-fault', '当前 fixture 未声明 scan jobs，跳过/撤销会改共享数据；PATCH 失败回滚需 FAULT，不能伪造通过'],
] as const) {
  test(`${id} [blocked/not-run]`, { skip: `blocked/not-run: ${reason}` }, async () => {});
}
