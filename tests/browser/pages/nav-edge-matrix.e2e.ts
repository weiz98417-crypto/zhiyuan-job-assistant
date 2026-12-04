import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test.setup('authenticate PG-F1-R for navigation edges', { sessions: ['pgF1RNavEdges'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1RNavEdges');
});

const routes = [
  '/', '/agent', '/profile', '/memory', '/cv', '/discover', '/evaluate',
  '/evaluate/jds', '/evaluate/reports', '/evaluate/history', '/tracker', '/interview',
  '/compare', '/analytics', '/settings', '/changelog',
];

test('PG-NAV-008 尾斜线规范化且不改变目标上下文', { session: 'pgF1RNavEdges' }, async ({ app, screen, browser }) => {
  for (const route of routes) {
    await app.open(route === '/' ? '/' : `${route}/`);
    const expected = route === '/' ? '/' : route;
    await expect(browser).toHaveURL(expected);
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  }
});

test('PG-NAV-008 非法 query 不绑定任意对象或白屏', { session: 'pgF1RNavEdges' }, async ({ app, screen, browser }) => {
  for (const route of ['/evaluate/reports?report=not-a-number', '/evaluate?id=-1', '/tracker?status=not-a-status', '/compare?offerId=999999999']) {
    await app.open(route);
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    expect((await browser.evaluate(() => document.body.innerText)).length).toBeGreaterThan(20);
  }
});

test('PG-NAV-008 未知路由显示明确 404 且可返回工作台', { session: 'pgF1RNavEdges' }, async ({ app, screen, browser }) => {
  await app.open('/qa-route-that-does-not-exist');
  await expect(screen.getByText('404', { exact: true }).first()).toBeVisible();
  await expect(screen.getByRole('link', { name: /返回|工作台|首页|今日手帳/ }).first()).toBeVisible();
  await app.open('/');
  await expect(browser).toHaveURL('/');
});

test('PG-NAV-002 侧栏折叠偏好跨刷新与普通页保持', { session: 'pgF1RNavEdges' }, async ({ app, screen, browser }) => {
  await app.open('/agent');
  const toggle = screen.getByRole('button', { name: /收起导航|展开导航/ });
  await expect(toggle).toBeVisible();
  const before = await toggle.getAttribute('title');
  await toggle.tap();
  await expect(toggle).not.toHaveAttribute('title', String(before));
  const collapsed = await toggle.getAttribute('title');
  await browser.reload();
  await expect(toggle).toHaveAttribute('title', String(collapsed));
  await app.open('/tracker');
  expect(await browser.evaluate(() => localStorage.getItem('workbench.rail.collapsed'))).toBe(collapsed === '展开导航' ? '1' : '0');
  expect(await browser.evaluate(() => document.documentElement.style.overflow)).toBe('');
});
