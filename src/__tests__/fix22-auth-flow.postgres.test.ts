import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresFixture, type PostgresFixture } from './helpers/postgres-fixture';

const browser = vi.hoisted(() => ({ token: '' }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => browser.token ? { value: browser.token } : undefined }) }));

const configuredRedis = process.env.FIX22_REDIS_URL;
describe.skipIf(!configuredRedis)('FIX-22 HTTP auth with real PostgreSQL, bcrypt, JWT and Redis', () => {
  let fixture: PostgresFixture;
  let redis: ReturnType<typeof createClient>;
  let login: typeof import('@/app/api/auth/login/route').POST;
  let recovery: typeof import('@/app/api/auth/password/recovery-request/route').POST;
  let changePassword: typeof import('@/app/api/auth/password/change/route').POST;
  let auth: typeof import('@/lib/auth');
  let loginLimiter: ReturnType<typeof import('@/lib/security/login-rate-limit').getLoginRateLimiter>;
  let recoveryLimiter: ReturnType<typeof import('@/lib/security/password-recovery-rate-limit').getPasswordRecoveryRateLimiter>;
  const keys = new Set<string>();
  const run = randomUUID().replaceAll('-', '').slice(0, 10);
  const password = 'Synthetic#6-original-only';
  const username = `member${run}`;
  const userId = `member-${run}`;

  beforeAll(async () => {
    const target = new URL(configuredRedis!);
    if (target.hostname !== '127.0.0.1' || target.port !== '56342' || target.pathname !== '/0') {
      throw new Error('FIX-22 requires the dedicated Redis fixture at 127.0.0.1:56342/0');
    }
    vi.stubEnv('REDIS_URL', configuredRedis!);
    vi.stubEnv('AUTH_RATE_LIMIT_SECRET', `synthetic-fix22-${randomUUID()}`);
    vi.stubEnv('JWT_SECRET', `synthetic-fix22-jwt-${randomUUID()}`);
    fixture = await createPostgresFixture();
    redis = createClient({ url: configuredRedis!, socket: { reconnectStrategy: false } });
    redis.on('error', () => undefined);
    await redis.connect();
    auth = await import('@/lib/auth');
    const hash = await auth.hashPassword(password);
    await fixture.database.query('INSERT INTO users(id,username,password_hash,display_name,role,status,token_version) VALUES($1,$2,$3,$4,$5,$6,0)',
      [userId, username, hash, 'Synthetic Member', 'member', 'active']);
    await fixture.database.query('INSERT INTO users(id,username,password_hash,display_name,role,status,token_version) VALUES($1,$2,$3,$4,$5,$6,0)',
      [`admin-${run}`, `admin${run}`, hash, 'Synthetic Admin', 'superadmin', 'active']);
    login = (await import('@/app/api/auth/login/route')).POST;
    recovery = (await import('@/app/api/auth/password/recovery-request/route')).POST;
    changePassword = (await import('@/app/api/auth/password/change/route')).POST;
    loginLimiter = (await import('@/lib/security/login-rate-limit')).getLoginRateLimiter();
    recoveryLimiter = (await import('@/lib/security/password-recovery-rate-limit')).getPasswordRecoveryRateLimiter();
  }, 40_000);

  afterAll(async () => {
    if (redis?.isOpen) {
      if (keys.size) await redis.del([...keys]);
      await redis.quit();
    }
    await (await import('@/lib/security/redis-client')).closeSecurityRedisClient();
    await fixture?.close();
    vi.unstubAllEnvs();
  });

  function request(path: string, body: unknown, sourceIp: string) {
    return new NextRequest(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost', 'x-real-ip': sourceIp },
      body: JSON.stringify(body),
    });
  }
  function rememberLogin(account: string, sourceIp: string) {
    for (const type of ['pair', 'account', 'ip'] as const) keys.add(loginLimiter.keyForTesting(type, account, sourceIp));
  }
  function rememberRecovery(account: string, sourceIp: string) {
    keys.add(recoveryLimiter.keyForTesting('account', account));
    keys.add(recoveryLimiter.keyForTesting('ip', sourceIp));
  }
  const credentialState = async () => (await fixture.database.query('SELECT id,password_hash,token_version,must_change_password FROM users ORDER BY id')).rows;

  it('gives indistinguishable recovery acknowledgements and persists a request only for the known user', async () => {
    const stable = await credentialState();
    const sourceIp = '192.0.2.170';
    const unknown = `unknown${run}`;
    rememberRecovery(username, sourceIp);
    rememberRecovery(unknown, sourceIp);
    const knownResponse = await recovery(request('/api/auth/password/recovery-request', { account: username }, sourceIp));
    const unknownResponse = await recovery(request('/api/auth/password/recovery-request', { account: unknown }, sourceIp));
    expect(knownResponse.status).toBe(202);
    expect(unknownResponse.status).toBe(202);
    expect(await knownResponse.json()).toEqual(await unknownResponse.json());
    expect((await fixture.database.query('SELECT user_id,status FROM password_recovery_requests')).rows).toEqual([{ user_id: userId, status: 'pending' }]);
    expect(await credentialState()).toEqual(stable);
  });

  it('uses real full-hour recovery counters and blocks the fourth HTTP request with zero account mutation', async () => {
    const account = `limit${run}`;
    const sourceIp = '192.0.2.171';
    rememberRecovery(account, sourceIp);
    const stable = await credentialState();
    const requestsBefore = (await fixture.database.query('SELECT * FROM password_recovery_requests ORDER BY id')).rows;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await recovery(request('/api/auth/password/recovery-request', { account }, sourceIp))).status).toBe(202);
    }
    const limited = await recovery(request('/api/auth/password/recovery-request', { account }, sourceIp));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(3590);
    const accountKey = recoveryLimiter.keyForTesting('account', account);
    expect(await redis.get(accountKey)).toBe('4');
    expect(await redis.pTTL(accountKey)).toBeGreaterThan(3_590_000);
    expect(await credentialState()).toEqual(stable);
    expect((await fixture.database.query('SELECT * FROM password_recovery_requests ORDER BY id')).rows).toEqual(requestsBefore);
  });

  it('changes the real password once, revokes every old session and requires fresh credentials', async () => {
    const sourceIp = '192.0.2.172';
    rememberLogin(username, sourceIp);
    const first = await auth.signToken({ id: userId, username, role: 'member', tokenVersion: 0 });
    const second = await auth.signToken({ id: userId, username, role: 'member', tokenVersion: 0 });
    browser.token = first;
    const newPassword = 'Synthetic#9-replacement-only';
    const response = await changePassword(request('/api/auth/password/change', { currentPassword: password, newPassword }, sourceIp));
    expect(response.status).toBe(200);
    expect(response.cookies.get('auth_token')?.value).toBe('');
    expect(response.cookies.get('auth_token')?.maxAge).toBe(0);
    const saved = (await fixture.database.query('SELECT password_hash,token_version FROM users WHERE id=$1', [userId])).rows[0];
    expect(saved.token_version).toBe(1);
    expect(await auth.comparePassword(newPassword, saved.password_hash)).toBe(true);
    expect(await auth.comparePassword(password, saved.password_hash)).toBe(false);
    for (const token of [first, second]) {
      browser.token = token;
      const stale = await changePassword(request('/api/auth/password/change', { currentPassword: newPassword, newPassword: password }, sourceIp));
      expect(stale.status).toBe(401);
    }
    expect((await fixture.database.query('SELECT token_version FROM users WHERE id=$1', [userId])).rows[0].token_version).toBe(1);
    expect((await login(request('/api/auth/login', { username, password }, sourceIp))).status).toBe(401);
    const freshLogin = await login(request('/api/auth/login', { username, password: newPassword }, sourceIp));
    expect(freshLogin.status).toBe(200);
    const token = freshLogin.cookies.get('auth_token')?.value;
    expect(token).toBeTruthy();
    expect(await auth.verifyToken(token!)).toMatchObject({ userId, tokenVersion: 1 });
    browser.token = token!;
    await expect(auth.verifyTokenVersion((await auth.verifyToken(token!))!)).resolves.toBeUndefined();
  });

  it('blocks login after five real failures and does not append a sixth failure or change credentials', async () => {
    const account = `missing${run}`;
    const sourceIp = '192.0.2.173';
    rememberLogin(account, sourceIp);
    const stable = await credentialState();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await login(request('/api/auth/login', { username: account, password }, sourceIp))).status).toBe(401);
    }
    const before = (await fixture.database.query('SELECT id FROM auth_security_events ORDER BY id')).rows;
    const limited = await login(request('/api/auth/login', { username: account, password }, sourceIp));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(890);
    expect(await redis.get(loginLimiter.keyForTesting('pair', account, sourceIp))).toBe('5');
    expect(await credentialState()).toEqual(stable);
    expect((await fixture.database.query('SELECT id FROM auth_security_events ORDER BY id')).rows).toEqual(before);
  });
});
