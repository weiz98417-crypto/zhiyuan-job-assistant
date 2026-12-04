import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test.setup('authenticate fresh member', { sessions: ['fresh'] }, async ({ app, screen, browser, session }) => {
  const fresh = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(fresh.username);
  await screen.getByPlaceholder('输入密码').fill(fresh.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('fresh');
});

test.setup('authenticate superadmin', { sessions: ['superadmin'] }, async ({ app, screen, browser, session }) => {
  const admin = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(admin.username);
  await screen.getByPlaceholder('输入密码').fill(admin.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('superadmin');
});

const memberRoutes = [
  '/', '/agent', '/explore', '/profile', '/memory', '/cv', '/discover', '/evaluate',
  '/evaluate/jds', '/evaluate/reports', '/evaluate/history', '/tracker', '/interview',
  '/compare', '/analytics', '/settings', '/changelog', '/change-password',
];

for (const route of memberRoutes) {
  test(`W1-ROUTE-MEMBER ${route}`, { session: 'fresh' }, async ({ app, screen, browser }) => {
    await app.open(route);
    if (route === '/explore') {
      await expect(browser).toHaveURL('/agent?tab=explore');
    } else {
      await expect(browser).not.toHaveURL('/login');
    }
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  });
}

const adminRoutes = [
  '/admin/users', '/admin/security-events', '/admin/memory', '/admin/insights',
  '/admin/agent-runs', '/admin/agent-traces', '/admin/agent-reviews',
];

for (const route of adminRoutes) {
  test(`W1-ROUTE-ADMIN ${route}`, { session: 'superadmin' }, async ({ app, screen, browser }) => {
    await app.open(route);
    await expect(browser).not.toHaveURL('/login');
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
  });
}

test('W1-ACL-001 成员访问管理页与 API 被拒绝', { session: 'fresh' }, async ({ app, browser }) => {
  await app.open('/admin/users');
  await expect(browser).toHaveURL('/');
  const response = await browser.evaluate(async () => {
    const result = await fetch('/api/admin/users');
    return { status: result.status };
  });
  expect(response.status).toBe(403);
});
