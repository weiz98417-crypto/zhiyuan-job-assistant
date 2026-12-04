import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

const acceptedRecoveryMessage = '如账户有效，密码找回申请已提交。请联系管理员完成身份核验。';

test('PG-AUTH-001/002 登录表单、Enter 提交、深链与刷新', async ({ app, screen, browser }) => {
  const member = credentials.user('pgF1R');
  await app.open('/login');
  await expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeVisible();
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('请输入用户名', { exact: true })).toBeVisible();
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('请输入密码', { exact: true })).toBeVisible();
  await screen.getByPlaceholder('输入密码').fill(member.password);
  await screen.getByPlaceholder('输入密码').press('Enter');
  await expect(browser).toHaveURL('/');
  await app.open('/tracker');
  await browser.reload();
  await expect(browser).toHaveURL('/tracker');
  await expect(screen.getByPlaceholder('搜索公司或岗位...')).toBeVisible();
});

test('PG-AUTH-003 错误密码与不存在账号使用统一错误', async ({ app, screen }) => {
  const member = credentials.user('authMember');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  await screen.getByPlaceholder('输入密码').fill('Qa!WrongPassword2026');
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('用户名或密码错误', { exact: true })).toBeVisible();
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill('qa_no_such_account');
  await screen.getByPlaceholder('输入密码').fill('Qa!WrongPassword2026');
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('用户名或密码错误', { exact: true })).toBeVisible();
});

for (const [alias, message] of [
  ['authPending', '账户尚未通过审批，请联系管理员'],
  ['authRejected', '账户已被拒绝，无法登录'],
  ['authDisabled', '账户已被拒绝，无法登录'],
] as const) {
  test(`PG-AUTH-003 ${alias} 状态登录被拒绝`, async ({ app, screen }) => {
    const user = credentials.user(alias);
    await app.open('/login');
    await screen.getByPlaceholder('输入用户名').fill(user.username);
    await screen.getByPlaceholder('输入密码').fill(user.password);
    await screen.getByRole('button', { name: '登 录' }).tap();
    await expect(screen.getByText(message, { exact: true })).toBeVisible();
  });
}

test('PG-AUTH-004 注册、待审批、管理员批准与成员登录', async ({ app, screen, browser }) => {
  const admin = credentials.user('authAdmin');
  const username = `qaa_${Date.now().toString().slice(-10)}`;
  const password = `Qa!${Date.now().toString(36)}Approve9`;
  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('显示名', { exact: true }).fill('PG-AUTH 新成员');
  await screen.getByLabel('密码', { exact: true }).fill(password);
  await screen.getByRole('button', { name: '注 册' }).tap();
  await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeVisible();

  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(username);
  await screen.getByPlaceholder('输入密码').fill(password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('账户尚未通过审批，请联系管理员', { exact: true })).toBeVisible();

  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(admin.username);
  await screen.getByPlaceholder('输入密码').fill(admin.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await app.open('/admin/users');
  const row = browser.locator('tr').filter({ hasText: username });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '通过', exact: true }).tap();
  await expect(screen.getByText('审批通过', { exact: true })).toBeVisible();

  await browser.evaluate(async () => ({ status: (await fetch('/api/auth/logout', { method: 'POST' })).status }));
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(username);
  await screen.getByPlaceholder('输入密码').fill(password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
});

test('PG-AUTH-006/007 用户名与密码边界拒绝', async ({ app, screen }) => {
  const existing = credentials.user('authMember');
  const username = `qab_${Date.now().toString().slice(-8)}`;
  const validPassword = 'Qa!Boundary2026';
  await app.open('/register');
  await screen.getByLabel('显示名', { exact: true }).fill('PG-AUTH 边界');
  await screen.getByLabel('密码', { exact: true }).fill(validPassword);
  for (const invalid of ['abc', '1abc', 'a'.repeat(21), existing.username]) {
    await screen.getByLabel('用户名', { exact: true }).fill(invalid);
    await screen.getByRole('button', { name: '注 册' }).tap();
    await expect(screen.getByText('用户名需以字母开头，长度 4-20 位', { exact: true })).toBeVisible();
  }
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  for (const [password, message] of [
    ['Qa!short1', '密码至少需要 12 个字符'],
    ['password123', '该密码过于常见，请使用更难猜测的密码'],
    [`${username}Qa!2026`, '密码不能包含用户名或其他账号信息'],
    ['密'.repeat(25), '密码的 UTF-8 编码不能超过 72 字节'],
  ] as const) {
    await screen.getByLabel('密码', { exact: true }).fill(password);
    await screen.getByRole('button', { name: '注 册' }).tap();
    await expect(screen.getByText(message, { exact: true })).toBeVisible();
  }
});

test('PG-AUTH-006 用户名 4/20 合法边界可注册', async ({ app, screen }) => {
  const suffix = Date.now().toString();
  const password = 'Qa!Boundary2026';
  for (const username of [`a${suffix.slice(-3)}`, `a${suffix.slice(-1)}${suffix.slice(-8).padEnd(18, '0')}`.slice(0, 20)]) {
    await app.open('/register');
    await screen.getByLabel('用户名', { exact: true }).fill(username);
    await screen.getByLabel('显示名', { exact: true }).fill('PG-AUTH 合法边界');
    await screen.getByLabel('密码', { exact: true }).fill(password);
    await screen.getByRole('button', { name: '注 册' }).tap();
    await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeVisible();
  }
});

test('PG-AUTH-009 找回申请对有效与不存在账号返回统一文案', async ({ app, screen }) => {
  const member = credentials.user('authMember');
  for (const account of [member.username, 'qa_no_such_account']) {
    await app.open('/forgot-password');
    await screen.getByLabel('用户名或邮箱').fill(account);
    await screen.getByRole('button', { name: '提交找回申请' }).tap();
    await expect(screen.getByText(acceptedRecoveryMessage, { exact: true })).toBeVisible();
  }
});

test('PG-AUTH-010 强制改密、旧密码失效与新密码登录', async ({ app, screen, browser }) => {
  const user = credentials.user('authForced');
  const newPassword = 'Qa!Changed2026Secure';
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/change-password');
  await app.open('/');
  await expect(browser).toHaveURL('/change-password');
  const blocked = await browser.evaluate(async () => ({ status: (await fetch('/api/users/me')).status }));
  expect(blocked.status).toBe(428);

  await screen.getByLabel('当前或临时密码').fill(user.password);
  await screen.getByLabel('新密码').fill(newPassword);
  await screen.getByLabel('确认新密码').fill('Qa!Mismatch2026');
  await screen.getByRole('button', { name: '修改密码并重新登录' }).tap();
  await expect(screen.getByText('两次输入的新密码不一致', { exact: true })).toBeVisible();
  await screen.getByLabel('确认新密码').fill(newPassword);
  await screen.getByRole('button', { name: '修改密码并重新登录' }).tap();
  await expect(browser).toHaveURL('/login');

  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('用户名或密码错误', { exact: true })).toBeVisible();
  await screen.getByPlaceholder('输入密码').fill(newPassword);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
});

test('PG-AUTH-010 管理员重置、临时密码与强制改密', { trace: 'off', video: 'off' }, async ({ app, screen, browser }) => {
  const admin = credentials.user('authAdmin');
  const user = credentials.user('authReset');
  const newPassword = 'Qa!Reset2026Secure';
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(admin.username);
  await screen.getByPlaceholder('输入密码').fill(admin.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await app.open('/admin/users');
  const row = browser.locator('tr').filter({ hasText: user.username });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '重置密码', exact: true }).tap();
  const dialog = screen.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('当前登录账号密码').fill(admin.password);
  await dialog.getByLabel('操作原因').fill('PG-AUTH 隔离重置验证');
  await dialog.getByRole('button', { name: '验证并执行' }).tap();
  await expect(screen.getByRole('heading', { name: '一次性临时密码' })).toBeVisible();
  const temporaryPassword = await browser.locator('code').textContent();
  expect(temporaryPassword).toBeTruthy();
  await screen.getByRole('button', { name: '我已妥善记录' }).tap();

  await browser.evaluate(async () => ({ status: (await fetch('/api/auth/logout', { method: 'POST' })).status }));
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(String(temporaryPassword));
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/change-password');
  await screen.getByLabel('当前或临时密码').fill(String(temporaryPassword));
  await screen.getByLabel('新密码').fill(newPassword);
  await screen.getByLabel('确认新密码').fill(newPassword);
  await screen.getByRole('button', { name: '修改密码并重新登录' }).tap();
  await expect(browser).toHaveURL('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(newPassword);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
});

test('PG-AUTH-012 退出、后退、深链与 API 均失效', async ({ app, screen, browser }) => {
  const member = credentials.user('authMember');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  await screen.getByPlaceholder('输入密码').fill(member.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await screen.getByRole('button', { name: '退出登录' }).tap();
  await expect(browser).toHaveURL('/login');
  await browser.back();
  await expect(browser).toHaveURL('/login');
  await app.open('/tracker');
  await expect(browser).toHaveURL('/login');
  const response = await browser.evaluate(async () => ({ status: (await fetch('/api/users/me')).status }));
  expect(response.status).toBe(401);
});
