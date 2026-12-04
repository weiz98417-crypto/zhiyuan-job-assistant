import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';

// Read-only PG-ADMIN matrix: business mutations are deliberately not issued via API.
type ApiBody = {
  users?: Array<{ id: string; username: string; status: string; role: string }>;
  summary?: { all: number; pending: number; active: number; rejected: number };
  events?: Array<{ id: string; eventType: string; outcome: string }>;
  total?: number;
  success?: boolean;
  enabled?: boolean;
  data?: unknown;
  recentRuns?: Array<{ id: string; status: string }>;
  runsByStatus?: Record<string, number>;
};

async function getJson(browser: Browser, path: string): Promise<{ status: number; body: ApiBody }> {
  return JSON.parse(await browser.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, { cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    return JSON.stringify({ status: response.status, body });
  }, path)) as { status: number; body: ApiBody };
}

async function login(app: App, screen: Screen, browser: Browser, session: { save(name: string): Promise<void> }, userKey: 'authAdmin' | 'pgF1R', sessionName: string) {
  const user = credentials.user(userKey);
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save(sessionName);
}

test.setup('authenticate authAdmin for admin matrix', { sessions: ['adminMatrix011Admin'] }, async ({ app, screen, browser, session }) => {
  await login(app, screen, browser, session, 'authAdmin', 'adminMatrix011Admin');
});

test.setup('authenticate pgF1R for admin denial matrix', { sessions: ['adminMatrix001Member'] }, async ({ app, screen, browser, session }) => {
  await login(app, screen, browser, session, 'pgF1R', 'adminMatrix001Member');
});

const adminPages = [
  ['/admin/users', '/api/admin/users?includeSummary=1', '用户管理'],
  ['/admin/security-events', '/api/admin/security-events?limit=50&offset=0', '安全审计'],
  ['/admin/memory', '/api/admin/memory', '记忆治理'],
  ['/admin/insights', '/api/admin/insights', '团队洞察'],
  ['/admin/agent-runs', '/api/admin/agent-runtime', 'Durable Agent Runtime'],
  ['/admin/agent-traces', '/api/admin/agent-traces?limit=50', 'Agent Traces'],
  ['/admin/agent-reviews', '/api/admin/agent-reviews?limit=50', 'Agent 复盘治理'],
] as const;

test('PG-ADMIN-001/auth-admin 七页读取与对应 GET 均可用', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  for (const [route, api, heading] of adminPages) {
    await app.open(route);
    await expect(screen.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    const response = await getJson(browser, api);
    expect(response.status, `${route} -> ${api}`).toBe(200);
  }
});

test('PG-ADMIN-001/pg-f1r 成员直访后台页与 GET 被拒且无用户数据', { session: 'adminMatrix001Member' }, async ({ app, screen, browser }) => {
  await app.open('/admin/users');
  await expect.poll(async () => (await getJson(browser, '/api/admin/users?includeSummary=1')).status).toBe(403);
  const denied = await getJson(browser, '/api/admin/users?includeSummary=1');
  expect(denied.body.users).toBeUndefined();
  await expect(screen.getByRole('heading', { name: '用户管理', exact: true })).toBeHidden();
});

test('PG-ADMIN-002 用户状态筛选数量、目标 ID 与 GET 精确一致', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/users');
  await expect(screen.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible();
  const all = await getJson(browser, '/api/admin/users?includeSummary=1');
  expect(all.status).toBe(200);
  expect(all.body.summary).toBeDefined();
  const filters = [
    ['pending', '待审批'],
    ['active', '已通过'],
    ['rejected', '已拒绝'],
  ] as const;
  for (const [status, label] of filters) {
    const expected = await getJson(browser, `/api/admin/users?includeSummary=1&status=${status}`);
    expect(expected.status).toBe(200);
    await screen.getByRole('button', { name: new RegExp(`^${label} · `) }).tap();
    await expect.poll(async () => browser.locator('table tbody tr').count()).toBe(expected.body.users?.length ?? 0);
    if (expected.body.users?.length) {
      for (const user of expected.body.users) {
        expect(user.status).toBe(status);
        await expect(browser.locator('table tbody').getByText(user.username, { exact: false }).first()).toBeVisible();
      }
    } else {
      await expect(browser.locator('table tbody').getByText('暂无数据', { exact: true })).toBeVisible();
    }
  }
});

test('PG-ADMIN-006 安全事件无匹配空态、清空与刷新 GET 读回', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/security-events');
  await expect(screen.getByRole('heading', { name: '安全审计', exact: true })).toBeVisible();
  await screen.getByPlaceholder('例如 login_failure').fill('PG-ADMIN-NOT-PRESENT-006');
  await expect(screen.getByRole('combobox')).toBeVisible();
  await screen.getByRole('combobox').selectOption({ value: 'success' });
  await screen.getByRole('button', { name: '筛选', exact: true }).tap();
  await expect(screen.getByText('没有符合条件的安全事件', { exact: true })).toBeVisible();
  const empty = await getJson(browser, '/api/admin/security-events?limit=50&offset=0&eventType=PG-ADMIN-NOT-PRESENT-006&outcome=success');
  expect(empty.body).toEqual({ events: [], total: 0 });
  await screen.getByPlaceholder('例如 login_failure').fill('');
  await screen.getByRole('combobox').selectOption({ value: '' });
  await screen.getByRole('button', { name: '筛选', exact: true }).tap();
  await browser.locator('[title="刷新安全事件"]').tap();
  const readback = await getJson(browser, '/api/admin/security-events?limit=50&offset=0');
  expect(readback.status).toBe(200);
  expect(readback.body.events?.length).toBe(Math.min(readback.body.total ?? 0, 50));
});

test('PG-ADMIN-009 候选模式队列、Owner 空过滤与 GET 数量一致', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/memory');
  await expect(screen.getByRole('heading', { name: '记忆治理', exact: true })).toBeVisible();
  const readback = await getJson(browser, '/api/admin/memory');
  expect(readback.status).toBe(200);
  expect(readback.body.success).toBe(true);
  await expect(screen.getByRole('heading', { name: '候选记忆模式', exact: true })).toBeVisible();
  await screen.getByPlaceholder('Owner', { exact: true }).fill('PG-ADMIN-NOT-PRESENT-009');
  await screen.getByRole('button', { name: '应用筛选', exact: true }).tap();
  await expect(screen.getByText('暂无材料。', { exact: true })).toBeVisible();
});

test('PG-ADMIN-009 团队洞察指标与 GET 聚合只读一致', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/insights');
  await expect(screen.getByRole('heading', { name: '团队洞察', exact: true })).toBeVisible();
  const readback = await getJson(browser, '/api/admin/insights');
  expect(readback.status).toBe(200);
  const insights = (readback.body.data ?? readback.body) as { overview: { totalUsers: number; totalApplications: number; totalReports: number } };
  expect((await browser.locator('xpath=//div[text()="追踪岗位"]/../..').allTextContents())[0]).toContain(String(insights.overview.totalApplications));
  expect((await browser.locator('xpath=//div[text()="评估报告"]/../..').allTextContents())[0]).toContain(String(insights.overview.totalReports));
  expect((await browser.locator('xpath=//div[text()="活跃成员"]/../..').allTextContents())[0]).toContain(String(insights.overview.totalUsers));
});

test('PG-ADMIN-010 Runtime 状态过滤空态与 GET run 状态一致', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/agent-runs');
  await expect(screen.getByRole('heading', { name: 'Durable Agent Runtime', exact: true })).toBeVisible();
  const runtime = await getJson(browser, '/api/admin/agent-runtime');
  expect(runtime.status).toBe(200);
  const statuses = [
    ['queued', '排队'], ['running', '运行中'], ['recovering', '恢复中'], ['waiting_user', '等待用户'],
    ['paused', '已暂停'], ['verifying', '验证中'], ['cancel_requested', '取消中'], ['succeeded', '成功'],
    ['failed', '失败'], ['cancelled', '已取消'],
  ] as const;
  const emptyStatus = statuses.find(([value]) => !runtime.body.recentRuns?.some((run) => run.status === value));
  expect(emptyStatus).toBeDefined();
  const [value, label] = emptyStatus!;
  await screen.getByRole('button', { name: `${label} ${runtime.body.runsByStatus?.[value] ?? 0}`, exact: true }).tap();
  await expect(screen.getByText('当前筛选下没有 durable Run。', { exact: true })).toBeVisible();
});

test('PG-ADMIN-012 Traces 列表、空态或所选 run 详情 GET 一致', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/agent-traces');
  await expect(screen.getByRole('heading', { name: 'Agent Traces', exact: true })).toBeVisible();
  const list = await getJson(browser, '/api/admin/agent-traces?limit=50');
  expect(list.status).toBe(200);
  const traces = list.body.data as Array<{ run_id: string }>;
  if (!traces.length) {
    await expect(screen.getByText('暂无 trace（真跑一次 agent run 后出现）', { exact: true })).toBeVisible();
    await expect(screen.getByText('选择左侧一个 trace 查看调用树。', { exact: true })).toBeVisible();
    return;
  }
  await expect(browser.locator('table tbody tr')).toHaveCount(traces.length);
  await browser.locator('table tbody tr').first().tap();
  const detail = await getJson(browser, `/api/admin/agent-traces?runId=${encodeURIComponent(traces[0].run_id)}`);
  expect(detail.status).toBe(200);
  await expect(screen.getByRole('heading', { name: traces[0].run_id, exact: true })).toBeVisible();
  await expect(screen.getByText('选择左侧一个 trace 查看调用树。', { exact: true })).toBeHidden();
});

test('PG-ADMIN-012 复盘结论过滤、详情证据与候选空态读回', { session: 'adminMatrix011Admin' }, async ({ app, screen, browser }) => {
  await app.open('/admin/agent-reviews');
  await expect(screen.getByRole('heading', { name: 'Agent 复盘治理', exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '失败', exact: true }).tap();
  const response = await getJson(browser, '/api/admin/agent-reviews?limit=50&verdict=fail&candidateStatus=candidate');
  expect(response.status).toBe(200);
  const reviews = response.body.data as Array<{ id: number; verdict: string }>;
  expect(reviews.every((review) => review.verdict === 'fail')).toBe(true);
  if (!reviews.length) {
    await expect(screen.getByText(/还没有复盘记录。完成一次 Agent Run 后这里会显示结果。|复盘台账未启用。/)).toBeVisible();
  } else {
    await expect(browser.locator('table tbody tr')).toHaveCount(reviews.length);
    await expect(screen.getByRole('heading', { name: `复盘详情 #${reviews[0].id}`, exact: true })).toBeVisible();
  }
});

for (const [id, reason] of [
  ['PG-ADMIN-002/approval-recovery-write', '批准/拒绝/找回会改变共享 auth fixture，缺少专用可写批次与审计 oracle；本轮只读'],
  ['PG-ADMIN-006/009/010/012-fault-write', '故障注入需 FAULT，候选审批/run 操作需可写隔离 fixture；不以 UI Toast 代替持久化'],
] as const) {
  test(`${id} [blocked/not-run]`, { skip: `blocked/not-run: ${reason}` }, async () => {});
}
