import fs from 'node:fs';
import path from 'node:path';
import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

const options = { timeout: 960_000, trace: 'off', video: 'off' } as const;

test('PG-AUTH-008 错误登录 429、Retry-After 与窗口解除后成功', options, async ({ app, screen, browser }) => {
  const member = credentials.user('authMember');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(member.username);
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await screen.getByPlaceholder('输入密码').fill('Qa!RateLimitWrong2026');
    const response = browser.waitForResponse('**/api/auth/login', { timeout: 15_000 });
    await screen.getByRole('button', { name: '登 录' }).tap();
    const received = await response;
    statuses.push(received.status);
    if (attempt < 5) await expect(screen.getByText('用户名或密码错误', { exact: true })).toBeVisible();
  }
  expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
  expect(statuses[5]).toBe(429);
  await expect(screen.getByText('请求过于频繁，请稍后再试', { exact: true })).toBeVisible();
  const denied = await browser.evaluate(async (username) => {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: 'Qa!RateLimitWrong2026' }),
    });
    return { status: response.status, retryAfter: response.headers.get('retry-after') };
  }, member.username);
  expect(denied.status).toBe(429);
  const retryAfterSeconds = Number(denied.retryAfter);
  expect(Number.isInteger(retryAfterSeconds)).toBe(true);
  expect(retryAfterSeconds).toBeGreaterThan(0);
  expect(retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
  const retryAt = Date.now() + retryAfterSeconds * 1_000 + 1_000;
  await expect.poll(() => Date.now(), { timeout: 960_000, interval: 1_000, message: 'Wait for the advertised Retry-After window; do not delete Redis keys to force recovery.' }).toBeGreaterThanOrEqual(retryAt);

  await screen.getByPlaceholder('输入密码').fill(member.password);
  const success = browser.waitForResponse('**/api/auth/login', { timeout: 15_000 });
  await screen.getByRole('button', { name: '登 录' }).tap();
  expect((await success).status).toBe(200);
  await expect(browser).toHaveURL('/');
  const identity = await browser.evaluate(async () => {
    const response = await fetch('/api/users/me');
    return response.status;
  });
  expect(identity).toBe(200);
  const directory = process.env.E2E_AUTH_EVIDENCE_DIR;
  if (directory) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'pg-auth-008-rate-limit.json'), JSON.stringify({
      test: 'PG-AUTH-008', failedAttemptStatuses: statuses.slice(0, 5), limitedStatus: statuses[5], retryAfterSeconds, retryAt, recoveredLoginStatus: 200, identityStatus: identity, redisKeysDeletedByTest: false,
    }, null, 2) + '\n', 'utf8');
  }
});
