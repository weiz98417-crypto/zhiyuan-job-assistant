import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect, type Secret, type Screen } from 'e2e';

const options = { timeout: 180_000, trace: 'off', video: 'off' } as const;
type AuthTab = Window & { __authQaPopup?: Window; __authQaCsrf?: string };

async function login(screen: Screen, browser: Browser, username: string, password: Secret) {
  await browser.goto('/login');
  await screen.getByPlaceholder('输入用户名').fill(username);
  await screen.getByPlaceholder('输入密码').fill(password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await browser.evaluate(async () => { await fetch('/api/auth/csrf'); return true; });
}

async function openOldTab(browser: Browser) {
  await browser.goto('/login');
  await expect(browser).toHaveURL('/login');
  await browser.evaluate(async () => {
    const host = window as AuthTab;
    host.__authQaPopup?.close();
    const popup = window.open('/login', '_blank', 'noopener=false');
    if (!popup) throw new Error('The browser blocked the second tab.');
    popup.name = 'qa-auth-old-tab';
    host.__authQaPopup = popup;
    await new Promise<void>((resolve, reject) => {
      if (popup.document.readyState === 'complete') return resolve();
      popup.addEventListener('load', () => resolve(), { once: true });
      setTimeout(() => reject(new Error('The old tab did not load.')), 15_000);
    });
    const csrf = await fetch('/api/auth/csrf');
    if (!csrf.ok) throw new Error('Could not initialize CSRF for the write-race probe.');
    host.__authQaCsrf = ((await csrf.json()) as { csrfToken: string }).csrfToken;
    return true;
  });
}

async function oldTabIdentity(browser: Browser) {
  return await browser.evaluate(async () => {
    const popup = (window as AuthTab).__authQaPopup;
    if (!popup) throw new Error('The old tab is unavailable.');
    const response = await popup.fetch('/api/users/me');
    return response.status;
  });
}

async function oldTabReloadsToLogin(browser: Browser) {
  await browser.evaluate(() => {
    const popup = (window as AuthTab).__authQaPopup;
    if (!popup) throw new Error('The old tab is unavailable.');
    popup.location.reload();
    return true;
  });
  await expect.poll(async () => (await browser.evaluate(() => (window as AuthTab).__authQaPopup?.location.pathname ?? '')), { timeout: 20_000 }).toBe('/login');
  // The locator assertion above is intentionally paired with a positive URL
  // read: a missing popup must never satisfy a negated assertion.
  expect(await browser.evaluate(() => Boolean((window as AuthTab).__authQaPopup))).toBe(true);
}

function evidence(name: string, value: Record<string, unknown>) {
  const directory = process.env.E2E_AUTH_EVIDENCE_DIR;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ test: name, ...value }, null, 2) + '\n', 'utf8');
}

async function adminMutation(input: { baseUrl: string; targetId: string; body: Record<string, unknown>; cookieHeader: string; csrfToken: string }) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: input.baseUrl, cookie: input.cookieHeader, 'x-csrf-token': input.csrfToken };
  const response = await fetch(`${input.baseUrl}/api/admin/users/${encodeURIComponent(input.targetId)}`, {
    method: 'PUT', headers, body: JSON.stringify(input.body),
  });
  return response.status;
}

async function adminUiLogin(app: { open(path: string): Promise<void> }, screen: Screen, browser: Browser) {
  const admin = credentials.user('authAdmin');
  await login(screen, browser, admin.username, admin.password);
  await app.open('/admin/users');
  await expect(screen.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible();
  await browser.evaluate(async () => { await fetch('/api/auth/csrf'); return true; });
  const values = await browser.cookies();
  const auth = values.find((cookie) => cookie.name === 'auth_token');
  const csrf = values.find((cookie) => cookie.name === 'csrf_token');
  if (!auth || !csrf) throw new Error('Admin auth/CSRF cookies were not established.');
  // Opaque values stay in test-process memory only; never assert, print, or
  // serialize this header.
  const cookieHeader = `auth_token=${auth.value}; csrf_token=${csrf.value}`;
  return { cookieHeader, csrfToken: csrf.value };
}

async function restoreOldCookies(browser: Browser, oldCookies: Awaited<ReturnType<Browser['cookies']>>) {
  await browser.setCookies(oldCookies.filter((cookie) => ['auth_token', 'csrf_token'].includes(cookie.name)));
}

test('PG-AUTH-011 改密后旧 token、旧标签与恢复登录', options, async ({ app, screen, browser }) => {
  const user = credentials.user('authReset');
  const newPassword = `Qa!${randomBytes(12).toString('hex')}`;
  await login(screen, browser, user.username, user.password);
  await openOldTab(browser);
  const oldCookies = await browser.cookies();
  await app.open('/change-password');
  await screen.getByLabel('当前或临时密码').fill(user.password);
  await screen.getByLabel('新密码').fill(newPassword);
  await screen.getByLabel('确认新密码').fill(newPassword);
  await screen.getByRole('button', { name: '修改密码并重新登录' }).tap();
  await expect(browser).toHaveURL('/login');
  await browser.evaluate(() => {
    const popup = window.open('', 'qa-auth-old-tab');
    if (!popup) throw new Error('The named old tab is unavailable.');
    (window as AuthTab).__authQaPopup = popup;
    return true;
  });
  await restoreOldCookies(browser, oldCookies);
  expect(await oldTabIdentity(browser)).toBe(401);
  await oldTabReloadsToLogin(browser);
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(screen.getByText('用户名或密码错误', { exact: true })).toBeVisible();
  await screen.getByPlaceholder('输入密码').fill(newPassword);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  const identity = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return response.status === 200 ? (await response.json()) as { username: string } : null;
  });
  expect(identity?.username).toBe(user.username);
  evidence('pg-auth-011-password', { oldTokenIdentityStatus: 401, oldTabRedirect: '/login', oldPasswordRejected: true, recoveredLoginStatus: 200 });
});

test('PG-AUTH-011 禁用后旧 token 的下载/API 写入重放与恢复', options, async ({ app, screen, browser }) => {
  const member = credentials.user('authMember');
  await login(screen, browser, member.username, member.password);
  const me = await browser.evaluate(async () => await (await fetch('/api/users/me')).json() as { id: string });
  const oldCookies = await browser.cookies();
  const oldAuth = oldCookies.find((cookie) => cookie.name === 'auth_token');
  const oldCsrf = oldCookies.find((cookie) => cookie.name === 'csrf_token');
  if (!oldAuth || !oldCsrf) throw new Error('Member auth/CSRF cookies were not established.');
  const oldCookieHeader = `auth_token=${oldAuth.value}; csrf_token=${oldCsrf.value}`;
  await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
  const admin = await adminUiLogin(app, screen, browser);
  const baseUrl = app.baseUrl;
  if (!baseUrl) throw new Error('Missing app base URL.');
  let mutationStatus: number;
  try {
    mutationStatus = await adminMutation({ baseUrl, targetId: me.id, body: { status: 'rejected', reason: 'PG-AUTH-011 隔离禁用重放' }, cookieHeader: admin.cookieHeader, csrfToken: admin.csrfToken });
    expect(mutationStatus).toBe(200);
    const replay = await Promise.all([
      fetch(`${baseUrl}/api/users/me`, { headers: { cookie: oldCookieHeader } }).then((response) => response.status),
      fetch(`${baseUrl}/api/reports/1/pdf`, { headers: { cookie: oldCookieHeader } }).then((response) => response.status),
      fetch(`${baseUrl}/api/data/applications`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl, cookie: oldCookieHeader, 'x-csrf-token': oldCsrf.value },
        body: JSON.stringify({ company: 'PG-AUTH-011 disabled replay', role: '合成岗位', status: 'evaluated' }),
      }).then((response) => response.status),
    ]);
    expect(replay).toEqual([401, 401, 401]);
    evidence('pg-auth-011-disabled-replay', { mutationStatus, oldTokenIdentityStatus: replay[0], oldDownloadStatus: replay[1], oldWriteStatus: replay[2], inFlightRace: 'not-run; deterministic post-revocation replay only' });
  } finally {
    await adminMutation({ baseUrl, targetId: me.id, body: { status: 'active', reason: 'PG-AUTH-011 隔离重放后恢复' }, cookieHeader: admin.cookieHeader, csrfToken: admin.csrfToken });
  }
  await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
  await login(screen, browser, member.username, member.password);
});

test('PG-AUTH-011 角色变更后旧 token 重放失效并恢复成员登录', options, async ({ app, screen, browser }) => {
  const member = credentials.user('authMember');
  await login(screen, browser, member.username, member.password);
  const oldCookies = await browser.cookies();
  const oldAuth = oldCookies.find((cookie) => cookie.name === 'auth_token');
  const oldCsrf = oldCookies.find((cookie) => cookie.name === 'csrf_token');
  if (!oldAuth || !oldCsrf) throw new Error('Member auth/CSRF cookies were not established.');
  const oldCookieHeader = `auth_token=${oldAuth.value}; csrf_token=${oldCsrf.value}`;
  await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
  await adminUiLogin(app, screen, browser);
  const row = browser.locator('tr').filter({ hasText: member.username });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '升为管理员', exact: true }).tap();
  const dialog = screen.getByRole('dialog');
  await dialog.getByLabel('当前登录账号密码').fill(credentials.user('authAdmin').password);
  await dialog.getByLabel('操作原因').fill('PG-AUTH-011 隔离角色变更');
  await dialog.getByRole('button', { name: '验证并执行' }).tap();
  await expect(screen.getByText('安全操作已完成', { exact: true })).toBeVisible();
  let recovered = false;
  try {
    const baseUrl = app.baseUrl;
    if (!baseUrl) throw new Error('Missing app base URL.');
    const replay = await Promise.all([
      fetch(`${baseUrl}/api/users/me`, { headers: { cookie: oldCookieHeader } }).then((response) => response.status),
      fetch(`${baseUrl}/api/admin/users`, { headers: { cookie: oldCookieHeader } }).then((response) => response.status),
      fetch(`${baseUrl}/api/reports/1/pdf`, { headers: { cookie: oldCookieHeader } }).then((response) => response.status),
    ]);
    expect(replay[0]).toBe(401);
    expect([401, 403]).toContain(replay[1]);
    expect(replay[2]).toBe(401);
    await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
    await adminUiLogin(app, screen, browser);
    const adminRow = browser.locator('tr').filter({ hasText: member.username });
    await adminRow.getByRole('button', { name: '降为成员', exact: true }).tap();
    const restoreDialog = screen.getByRole('dialog');
    await restoreDialog.getByLabel('当前登录账号密码').fill(credentials.user('authAdmin').password);
    await restoreDialog.getByLabel('操作原因').fill('PG-AUTH-011 隔离角色恢复');
    await restoreDialog.getByRole('button', { name: '验证并执行' }).tap();
    await expect(screen.getByText('安全操作已完成', { exact: true })).toBeVisible();
    await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
    await login(screen, browser, member.username, member.password);
    const recoveredRole = await browser.evaluate(async () => {
      const response = await fetch('/api/users/me');
      return response.status === 200 ? (await response.json()) as { role: string } : null;
    });
    expect(recoveredRole?.role).toBe('member');
    recovered = true;
    evidence('pg-auth-011-role-replay', { roleMutationUi: 'success', oldTokenIdentityStatus: replay[0], oldAdminApiStatus: replay[1], oldDownloadStatus: replay[2], recoveredRole: 'member', recoveredLoginStatus: 200, inFlightRace: 'not-run; deterministic post-revocation replay only' });
  } finally {
    if (!recovered) {
      await browser.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); return true; });
      await adminUiLogin(app, screen, browser);
      const recoveryRow = browser.locator('tr').filter({ hasText: member.username });
      await expect(recoveryRow).toBeVisible();
      const demote = recoveryRow.getByRole('button', { name: '降为成员', exact: true });
      if (await demote.count()) {
        await demote.tap();
        const recoveryDialog = screen.getByRole('dialog');
        await recoveryDialog.getByLabel('当前登录账号密码').fill(credentials.user('authAdmin').password);
        await recoveryDialog.getByLabel('操作原因').fill('PG-AUTH-011 失败后角色恢复');
        await recoveryDialog.getByRole('button', { name: '验证并执行' }).tap();
        await expect(screen.getByText('安全操作已完成', { exact: true })).toBeVisible();
      }
    }
  }
});
