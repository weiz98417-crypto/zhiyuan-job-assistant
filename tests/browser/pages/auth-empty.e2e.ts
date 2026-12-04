import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import pg from 'pg';

const options = { timeout: 120_000, trace: 'off', video: 'off' } as const;
const acceptedFirstAdminMessage = '注册成功！你是第一位管理员，请登录。';
const acceptedMemberMessage = '注册成功，等待管理员审批';

function manifest() {
  const filename = process.env.E2E_EMPTY_AUTH_MANIFEST;
  if (!filename) throw new Error('E2E_EMPTY_AUTH_MANIFEST is required; use scripts/run-empty-auth-browser.mjs.');
  const value = JSON.parse(fs.readFileSync(filename, 'utf8')) as {
    batch: string; databaseName: string; connectionString: string; appOrigin: string;
  };
  const database = new URL(value.connectionString);
  if (database.hostname !== '127.0.0.1' || database.port !== '45441' || database.pathname !== `/${value.databaseName}` || !value.databaseName.startsWith('qa_pg_empty_auth_')) {
    throw new Error('Refusing to inspect a database outside the empty-auth port-45441 namespace.');
  }
  return value;
}

async function userRows() {
  const fixture = manifest();
  const client = new pg.Client({ connectionString: fixture.connectionString });
  await client.connect();
  try {
    const result = await client.query('SELECT username, role, status, token_version, must_change_password FROM users ORDER BY username');
    return result.rows as Array<{ username: string; role: string; status: string; token_version: number; must_change_password: boolean }>;
  } finally {
    await client.end();
  }
}

function evidence(name: string, value: Record<string, unknown>) {
  const directory = process.env.E2E_AUTH_EVIDENCE_DIR;
  if (!directory) return;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ test: name, ...value }, null, 2) + '\n', 'utf8');
}

function uniqueUsername(prefix: string) {
  return `${prefix}${randomBytes(6).toString('hex')}`;
}

test('PG-AUTH-005 sequential 空库首注册与后续审批', options, async ({ app, screen, browser }) => {
  test.skip(!process.env.E2E_EMPTY_AUTH_MANIFEST, 'Requires a fresh empty-auth database and runner.');
  const fixture = manifest();
  const username = uniqueUsername('qae');
  // Exactly 16 characters exercises the first-superadmin minimum, not merely >16.
  const password = `Qa!${randomBytes(6).toString('hex')}9`;
  const secondUsername = uniqueUsername('qem');
  const secondPassword = `Qa!${randomBytes(7).toString('hex')}9`;
  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(username);
  await screen.getByLabel('显示名', { exact: true }).fill('空库首位管理员');
  await screen.getByLabel('密码', { exact: true }).fill(password);
  await screen.getByRole('button', { name: '注 册' }).tap();
  await expect(screen.getByText(acceptedFirstAdminMessage, { exact: true })).toBeVisible();
  const firstRows = await userRows();
  expect(firstRows).toHaveLength(1);
  expect(firstRows[0]).toMatchObject({ username, role: 'superadmin', status: 'active', token_version: 0, must_change_password: false });

  await app.open('/register');
  await screen.getByLabel('用户名', { exact: true }).fill(secondUsername);
  await screen.getByLabel('显示名', { exact: true }).fill('空库后续成员');
  await screen.getByLabel('密码', { exact: true }).fill(secondPassword);
  await screen.getByRole('button', { name: '注 册' }).tap();
  await expect(screen.getByText(acceptedMemberMessage, { exact: true })).toBeVisible();
  const rows = await userRows();
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.username === username)).toMatchObject({ role: 'superadmin', status: 'active' });
  expect(rows.find((row) => row.username === secondUsername)).toMatchObject({ role: 'member', status: 'pending' });

  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(username);
  await screen.getByPlaceholder('输入密码').fill(password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  const identity = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return response.status === 200 ? await response.json() as { role: string } : null;
  });
  expect(identity?.role).toBe('superadmin');
  evidence('pg-auth-005-sequential', { batch: fixture.batch, databasePort: 45441, firstAdminRole: 'superadmin', subsequentRole: 'member', subsequentStatus: 'pending', totalUsers: rows.length });
});

test('PG-AUTH-005 concurrent 空库并发首注册唯一 superadmin', options, async ({ app }) => {
  test.skip(!process.env.E2E_EMPTY_AUTH_MANIFEST, 'Requires a fresh empty-auth database and runner.');
  const fixture = manifest();
  await app.open('/register');
  const usernames = [`qac${randomBytes(6).toString('hex')}`, `qad${randomBytes(6).toString('hex')}`];
  const passwords = usernames.map(() => `Qa!${randomBytes(12).toString('hex')}`);
  const register = async (index: number) => {
    const response = await fetch(`${fixture.appOrigin}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: fixture.appOrigin },
      body: JSON.stringify({ username: usernames[index], password: passwords[index], displayName: `并发首注册 ${index + 1}` }),
    });
    return { status: response.status };
  };
  const completed = await Promise.all([register(0), register(1)]);
  expect(completed.map((item) => item.status)).toEqual([200, 200]);
  const rows = await userRows();
  expect(rows).toHaveLength(2);
  expect(rows.filter((row) => row.role === 'superadmin' && row.status === 'active')).toHaveLength(1);
  expect(rows.filter((row) => row.role === 'member' && row.status === 'pending')).toHaveLength(1);
  evidence('pg-auth-005-concurrent', { batch: fixture.batch, databasePort: 45441, concurrentRequests: 2, responseStatuses: completed.map((item) => item.status), activeSuperadmins: 1, pendingMembers: 1 });
});
