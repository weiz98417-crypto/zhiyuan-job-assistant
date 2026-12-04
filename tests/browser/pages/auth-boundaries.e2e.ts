import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test('W2-AUTH-001 注册、待审批、批准、登录、拒绝与拒绝登录', async ({ app, screen, browser }) => {
  const admin = credentials.user('authAdmin');
  const username = `qa_w2_${Date.now().toString().slice(-10)}`;
  const password = `Qa!${Date.now().toString(36)}Ab9`;

  const login = async (user: string, secret: string | typeof admin.password) => {
    await app.open('/login');
    await screen.getByPlaceholder('输入用户名').fill(user);
    await screen.getByPlaceholder('输入密码').fill(secret);
    await screen.getByRole('button', '登 录').tap();
  };

  const logout = async () => {
    const result = await browser.evaluate(async () => {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      return { status: response.status };
    });
    if (result.status < 200 || result.status >= 300) throw new Error(`Logout failed: ${result.status}`);
  };

  const adminStatusAction = async (action: '通过' | '拒绝') => {
    await login(admin.username, admin.password);
    await expect(browser).toHaveURL('/');
    await app.open('/admin/users');
    const row = browser.locator('tr').filter({ hasText: username });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: action, exact: true }).tap();
    await expect(screen.getByText(action === '通过' ? '审批通过' : '账户状态已更新', { exact: true })).toBeVisible();
  };

  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('密码', { exact: true }).fill(password);
  await screen.getByLabel('显示名', { exact: true }).fill('W2 隔离候选人');
  await screen.getByRole('button', '注 册').tap();
  await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeVisible();

  await login(username, password);
  await expect(screen.getByText('账户尚未通过审批，请联系管理员', { exact: true })).toBeVisible();

  await adminStatusAction('通过');
  await expect(screen.getByText('审批通过', { exact: true })).toBeVisible();

  await logout();
  await login(username, password);
  await expect(browser).toHaveURL('/');
  const me = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return { status: response.status, body: await response.json() };
  });
  expect(me.status).toBe(200);
  expect(me.body).toMatchObject({ username, role: 'member', status: 'active' });

  await logout();
  await adminStatusAction('拒绝');
  await expect(screen.getByText('账户状态已更新', { exact: true })).toBeVisible();

  await logout();
  await login(username, password);
  await expect(screen.getByText('账户已被拒绝，无法登录', { exact: true })).toBeVisible();
});
