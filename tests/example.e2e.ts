import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('登录页显示求职手账的登录入口', async ({ app, screen }) => {
  await app.open('/login');
  await expect(screen.getByRole('heading', '欢迎回来')).toBeVisible();
  await expect(screen.getByPlaceholder('输入用户名')).toBeVisible();
  await expect(screen.getByPlaceholder('输入密码')).toBeVisible();
  await expect(screen.getByRole('button', '登 录')).toBeVisible();
});

test('空表单提交提示填写用户名', async ({ app, screen }) => {
  await app.open('/login');
  await screen.getByRole('button', '登 录').tap();
  await expect(screen.getByText('请输入用户名')).toBeVisible();
});

test('忘记密码入口可以跳转', async ({ app, screen, browser }) => {
  await app.open('/login');
  await screen.getByRole('link', '忘记密码').tap();
  await expect(browser).toHaveURL('/forgot-password');
});
