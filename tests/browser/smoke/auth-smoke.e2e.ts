import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

const hasCredentials = Boolean(process.env.E2E_USER_ADMIN_USERNAME && process.env.E2E_USER_FRESH_USERNAME);

test('W1-AUTH-001 访客访问受保护页与 API 被拒绝', async ({ app, browser }) => {
  await app.open('/');
  await expect(browser).toHaveURL('/login');
  const response = await browser.evaluate(async () => {
    const result = await fetch('/api/users/me');
    return { status: result.status };
  });
  expect(response.status).toBe(401);
});

test('W1-AUTH-002 登录页、空表单与找回入口', async ({ app, screen, browser }) => {
  await app.open('/login');
  await expect(screen.getByRole('heading', '欢迎回来')).toBeVisible();
  await expect(screen.getByPlaceholder('输入用户名')).toBeVisible();
  await expect(screen.getByPlaceholder('输入密码')).toBeVisible();
  await screen.getByRole('button', '登 录').tap();
  await expect(screen.getByText('请输入用户名')).toBeVisible();
  await screen.getByRole('link', '忘记密码').tap();
  await expect(browser).toHaveURL('/forgot-password');
});

test('W1-AUTH-003 注册非法显示名与弱密码不进入审批', async ({ app, screen }) => {
  const username = `qa_${Date.now().toString().slice(-10)}`;
  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('密码', { exact: true }).fill('Q7#short');
  await screen.getByLabel('显示名', { exact: true }).fill('\u200b\u200e\ufe0f');
  await screen.getByRole('button', '注 册').tap();
  await expect(screen.getByText('显示名须为 1–64 个可见字符，不能包含控制字符', { exact: true })).toBeVisible();
  await screen.getByLabel('显示名', { exact: true }).fill('QA 浏览器候选人');
  await screen.getByRole('button', '注 册').tap();
  await expect(screen.getByText('密码至少需要 12 个字符', { exact: true })).toBeVisible();
  await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeHidden();
});

test('W1-AUTH-004 管理员真实登录并读回身份', async ({ app, screen, browser }) => {
  if (!hasCredentials) test.skip('QA credentials are not configured');
  const admin = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(admin.username);
  await screen.getByPlaceholder('输入密码').fill(admin.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  const me = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return { status: response.status, body: await response.json() };
  });
  expect(me.status).toBe(200);
  expect(me.body).toMatchObject({ username: admin.username, role: 'superadmin' });
});

test('W1-AUTH-005 成员真实登录并读回身份', async ({ app, screen, browser }) => {
  if (!hasCredentials) test.skip('QA credentials are not configured');
  const fresh = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(fresh.username);
  await screen.getByPlaceholder('输入密码').fill(fresh.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  const me = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return { status: response.status, body: await response.json() };
  });
  expect(me.status).toBe(200);
  expect(me.body).toMatchObject({ username: fresh.username, role: 'member' });
});
