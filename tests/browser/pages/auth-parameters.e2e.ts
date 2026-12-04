import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import pg from 'pg';

const options = { timeout: 120_000, trace: 'off', video: 'off' } as const;

function manifest() {
  const filename = process.env.E2E_PG_F1_MANIFEST;
  if (!filename) throw new Error('E2E_PG_F1_MANIFEST is required; use scripts/run-empty-auth-parameters.mjs.');
  const value = JSON.parse(fs.readFileSync(filename, 'utf8')) as { connectionString: string; databaseName: string };
  const database = new URL(value.connectionString);
  if (database.hostname !== '127.0.0.1' || database.port !== '45441' || database.pathname !== `/${value.databaseName}` || !value.databaseName.startsWith('qa_pg_f1_')) {
    throw new Error('Refusing to inspect a database outside the PG-F1 port-45441 namespace.');
  }
  return value;
}

async function databaseRead<T>(query: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: manifest().connectionString });
  await client.connect();
  try {
    return (await client.query(query, values)).rows as T[];
  } finally {
    await client.end();
  }
}

function uniqueUsername(prefix: string) {
  return `${prefix}${randomBytes(6).toString('hex')}`;
}

function evidence(name: string, value: Record<string, unknown>) {
  const directory = process.env.E2E_AUTH_EVIDENCE_DIR;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ test: name, ...value }, null, 2) + '\n', 'utf8');
}

test('PG-AUTH-002/003 登录身份读回与请求体类型参数', options, async ({ app, screen, browser }) => {
  test.skip(!process.env.E2E_PG_F1_MANIFEST, 'Requires the isolated PG-F1 fixture runner.');
  const member = credentials.user('authMember');
  await app.open('/login');
  const results = await browser.evaluate(async () => {
    const bodies = ['{', '[]', 'null', JSON.stringify({}), JSON.stringify({ username: 'qa_params', password: 42 }), JSON.stringify({ username: 42, password: 'Qa!Synthetic2026' })];
    const values = [];
    for (const body of bodies) {
      const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      values.push({ status: response.status, code: ((await response.json()) as { code?: string }).code ?? null });
    }
    return values;
  });
  expect(results.map((item) => item.status)).toEqual([400, 400, 400, 400, 400, 400]);
  expect(results.map((item) => item.code)).toEqual(['LOGIN_INVALID_JSON', 'LOGIN_INVALID_BODY', 'LOGIN_INVALID_BODY', 'LOGIN_FIELDS_REQUIRED', 'LOGIN_FIELDS_REQUIRED', 'LOGIN_FIELDS_REQUIRED']);
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  await screen.getByPlaceholder('输入密码').fill(member.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  const identity = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return response.status === 200 ? (await response.json()) as { username: string; role: string } : null;
  });
  expect(identity).toMatchObject({ username: member.username, role: 'member' });
  await browser.reload();
  const afterReload = await browser.evaluate(async () => (await fetch('/api/users/me')).status);
  expect(afterReload).toBe(200);
  evidence('pg-auth-002-003-login-parameters', { malformedStatuses: results.map((item) => item.status), malformedCodes: results.map((item) => item.code), identityMatches: true, reloadIdentityStatus: afterReload });
});

test('PG-AUTH-006 显示名边界、用户名规范化与注册请求参数', options, async ({ app, screen, browser }) => {
  test.skip(!process.env.E2E_PG_F1_MANIFEST, 'Requires the isolated PG-F1 fixture runner.');
  const username = uniqueUsername('qap');
  const before = await databaseRead<{ count: number }>('SELECT count(*)::int AS count FROM users');
  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('密码', { exact: true }).fill('Qa!DisplayBoundary2026');
  for (const displayName of ['', '   ', 'bad\u0001name', '名'.repeat(65)]) {
    await screen.getByLabel('显示名', { exact: true }).fill(displayName);
    await screen.getByRole('button', { name: '注 册' }).tap();
    await expect(screen.getByText('显示名须为 1–64 个可见字符，不能包含控制字符', { exact: true })).toBeVisible();
  }
  await screen.getByLabel('用户名', { exact: true }).fill(`  ${username}  `);
  await screen.getByLabel('显示名', { exact: true }).fill(`  ${'名'.repeat(64)}  `);
  await screen.getByRole('button', { name: '注 册' }).tap();
  await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeVisible();
  const stored = await databaseRead<{ username: string; display_name: string; role: string; status: string }>('SELECT username, display_name, role, status FROM users WHERE username=$1', [username]);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ username, display_name: '名'.repeat(64), role: 'member', status: 'pending' });

  const responses = await browser.evaluate(async (existingUsername) => {
    const bodies = ['{', '[]', JSON.stringify({ username: 'qa_missing', password: 'Qa!Synthetic2026' }), JSON.stringify({ username: 42, password: 'Qa!Synthetic2026', displayName: '参数' }), JSON.stringify({ username: 'qa_params', password: 42, displayName: '参数' }), JSON.stringify({ username: 'qa_params', password: 'Qa!Synthetic2026', displayName: '参数', email: 42 }), JSON.stringify({ username: '1invalid', password: 'Qa!Synthetic2026', displayName: '参数' }), JSON.stringify({ username: existingUsername, password: 'Qa!Synthetic2026', displayName: '参数' })];
    const values = [];
    for (const body of bodies) {
      const response = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      values.push({ status: response.status, code: ((await response.json()) as { code?: string }).code ?? null });
    }
    return values;
  }, credentials.user('authMember').username);
  expect(responses.map((item) => item.status)).toEqual([400, 400, 400, 400, 400, 400, 400, 400]);
  expect(responses[7].code).toBeNull();
  const after = await databaseRead<{ count: number }>('SELECT count(*)::int AS count FROM users');
  expect(after[0].count).toBe(before[0].count + 1);
  evidence('pg-auth-006-register-parameters', { invalidDisplayNames: 4, acceptedDisplayCharacters: 64, usernameTrimmed: true, serverStatuses: responses.map((item) => item.status), netNewUsers: after[0].count - before[0].count });
});

test('PG-AUTH-007 密码 12/72 字节边界与账号标识拒绝', options, async ({ app, screen }) => {
  test.skip(!process.env.E2E_PG_F1_MANIFEST, 'Requires the isolated PG-F1 fixture runner.');
  const password72 = `Qa!${'a'.repeat(69)}`;
  expect(new TextEncoder().encode(password72).byteLength).toBe(72);
  for (const [password, shouldAccept] of [[password72, true], [`${password72}a`, false]] as const) {
    const username = uniqueUsername('qab');
    await app.open('/register');
    await screen.getByLabel('用户名', { exact: true }).fill(username);
    await screen.getByLabel('显示名', { exact: true }).fill('密码字节边界');
    await screen.getByLabel('密码', { exact: true }).fill(password);
    await screen.getByRole('button', { name: '注 册' }).tap();
    if (shouldAccept) {
      await expect(screen.getByText('注册成功，等待管理员审批', { exact: true })).toBeVisible();
      expect(await databaseRead('SELECT id FROM users WHERE username=$1', [username])).toHaveLength(1);
    } else {
      await expect(screen.getByText('密码的 UTF-8 编码不能超过 72 字节', { exact: true })).toBeVisible();
      expect(await databaseRead('SELECT id FROM users WHERE username=$1', [username])).toHaveLength(0);
    }
  }
  const identifier = `qaident${randomBytes(5).toString('hex')}`;
  const username = uniqueUsername('qai');
  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('显示名', { exact: true }).fill('密码账号标识');
  await screen.getByLabel('邮箱', { exact: false }).fill(`${identifier}@example.invalid`);
  await screen.getByLabel('密码', { exact: true }).fill(`Qa!${identifier}2026`);
  await screen.getByRole('button', { name: '注 册' }).tap();
  await expect(screen.getByText('密码不能包含用户名或其他账号信息', { exact: true })).toBeVisible();
  expect(await databaseRead('SELECT id FROM users WHERE username=$1', [username])).toHaveLength(0);
  evidence('pg-auth-007-password-parameters', { acceptedUtf8Bytes: 72, rejectedUtf8Bytes: 73, emailIdentifierRejected: true, rejectedAccountsPersisted: 0 });
});

test('PG-AUTH-009 找回输入长度、非 active 账号与统一文案', options, async ({ app, screen, browser }) => {
  test.skip(!process.env.E2E_PG_F1_MANIFEST, 'Requires the isolated PG-F1 fixture runner.');
  const pending = credentials.user('authPending');
  const rowsBefore = await databaseRead<{ count: number }>('SELECT count(*)::int AS count FROM password_recovery_requests');
  await app.open('/forgot-password');
  const results = await browser.evaluate(async (account) => {
    const values = [];
    for (const value of ['x', 'a'.repeat(321), account, `  ${account}  `]) {
      const response = await fetch('/api/auth/password/recovery-request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: value }) });
      const body = (await response.json()) as { message?: string };
      values.push({ status: response.status, message: body.message ?? null });
    }
    return values;
  }, pending.username);
  expect(results.map((item) => item.status)).toEqual([400, 400, 202, 202]);
  expect(results[2].message).toBe('如账户有效，密码找回申请已提交。请联系管理员完成身份核验。');
  expect(results[3].message).toBe(results[2].message);
  const rowsAfter = await databaseRead<{ count: number }>('SELECT count(*)::int AS count FROM password_recovery_requests');
  expect(rowsAfter[0].count).toBe(rowsBefore[0].count);
  await screen.getByLabel('用户名或邮箱').fill(pending.username);
  await screen.getByRole('button', { name: '提交找回申请' }).tap();
  await expect(screen.getByText(results[2].message!, { exact: true })).toBeVisible();
  evidence('pg-auth-009-recovery-parameters', { statuses: results.map((item) => item.status), uniformAcceptedMessage: true, nonActiveRecoveryRowsCreated: 0 });
});

test('PG-AUTH-010 改密错误参数不改变 token 版本', options, async ({ app, screen, browser }) => {
  test.skip(!process.env.E2E_PG_F1_MANIFEST, 'Requires the isolated PG-F1 fixture runner.');
  const member = credentials.user('authMember');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  await screen.getByPlaceholder('输入密码').fill(member.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  const me = await browser.evaluate(async () => await (await fetch('/api/users/me')).json() as { id: string });
  const before = await databaseRead<{ token_version: number }>('SELECT token_version FROM users WHERE id=$1', [me.id]);
  const results = await browser.evaluate(async () => {
    const csrf = await (await fetch('/api/auth/csrf')).json() as { csrfToken: string };
    const bodies = ['{', '[]', JSON.stringify({}), JSON.stringify({ currentPassword: 'Qa!WrongCurrent2026', newPassword: 'Qa!ValidNext2026Secure' })];
    const values = [];
    for (const body of bodies) {
      const response = await fetch('/api/auth/password/change', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf.csrfToken }, body });
      values.push({ status: response.status, code: ((await response.json()) as { code?: string }).code ?? null });
    }
    return values;
  });
  expect(results.map((item) => item.status)).toEqual([400, 400, 400, 400]);
  expect(results.map((item) => item.code)).toEqual(['PASSWORD_INVALID_JSON', 'PASSWORD_INVALID_BODY', 'PASSWORD_FIELDS_REQUIRED', 'CURRENT_PASSWORD_INVALID']);
  await app.open('/change-password');
  await screen.getByLabel('当前或临时密码').fill(member.password);
  await screen.getByLabel('新密码').fill('password123');
  await screen.getByLabel('确认新密码').fill('password123');
  await screen.getByRole('button', { name: '修改密码并重新登录' }).tap();
  await expect(screen.getByText('该密码过于常见，请使用更难猜测的密码', { exact: true })).toBeVisible();
  const after = await databaseRead<{ token_version: number }>('SELECT token_version FROM users WHERE id=$1', [me.id]);
  expect(after[0].token_version).toBe(before[0].token_version);
  expect(await browser.evaluate(async () => (await fetch('/api/users/me')).status)).toBe(200);
  evidence('pg-auth-010-change-parameters', { statuses: results.map((item) => item.status), codes: results.map((item) => item.code), tokenVersionUnchanged: true, sessionStillActive: true });
});
