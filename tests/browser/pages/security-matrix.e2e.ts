import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect, type App, type Screen } from 'e2e';

type JsonObject = Record<string, unknown>;
type JsonArray = JsonObject[];
type SessionAlias = 'pgF1R' | 'pgF1I';

type HttpResult = {
  status: number;
  text: string;
  headers: Record<string, string>;
};

async function login(browser: Browser, app: App, screen: Screen, alias: SessionAlias) {
  const user = credentials.user(alias);
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await app.open('/');
  await expect(screen.getByRole('heading', { name: '今日手账' })).toBeVisible();
}

async function logout(browser: Browser, app: App, screen: Screen) {
  await screen.getByRole('button', { name: '退出登录' }).tap();
  await expect(browser).toHaveURL('/login');
  await app.open('/login');
}

async function xhr(browser: Browser, request: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<HttpResult> {
  return browser.evaluate(async (input) => new Promise<HttpResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(input.method || 'GET', input.url, true);
    for (const [name, value] of Object.entries(input.headers || {})) xhr.setRequestHeader(name, value);
    xhr.onload = () => {
      const headers: Record<string, string> = {};
      for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/)) {
        const index = line.indexOf(':');
        if (index > 0) headers[line.slice(0, index).toLowerCase()] = line.slice(index + 1).trim();
      }
      resolve({ status: xhr.status, text: xhr.responseText, headers });
    };
    xhr.onerror = () => reject(new Error(`Browser request failed: ${input.url}`));
    xhr.send(input.body ?? null);
  }), request);
}

function bodyOf(result: HttpResult): JsonObject {
  return JSON.parse(result.text || '{}') as JsonObject;
}

function dataOf(result: HttpResult): JsonArray {
  const data = bodyOf(result).data;
  expect(Array.isArray(data)).toBe(true);
  return data as JsonArray;
}

async function getCsrf(browser: Browser): Promise<string> {
  const result = await xhr(browser, { url: '/api/auth/csrf' });
  expect(result.status).toBe(200);
  const token = bodyOf(result).csrfToken;
  expect(typeof token).toBe('string');
  return token as string;
}

async function api(browser: Browser, path: string, options: {
  method?: string;
  body?: JsonObject;
  csrf?: string;
} = {}): Promise<HttpResult> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.csrf) headers['X-CSRF-Token'] = options.csrf;
  return xhr(browser, {
    url: path,
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

async function externalApi(browser: Browser, path: string, options: {
  method?: string;
  body?: JsonObject;
  csrf?: string;
  origin?: string;
}): Promise<HttpResult> {
  const cookies = await browser.cookies();
  const headers: Record<string, string> = { Cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ') };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.csrf) headers['X-CSRF-Token'] = options.csrf;
  if (options.origin) headers.Origin = options.origin;
  const response = await fetch(new URL(path, await browser.url()), { method: options.method ?? 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  return { status: response.status, text: await response.text(), headers: Object.fromEntries(response.headers.entries()) };
}

async function ownerLists(browser: Browser) {
  const [applications, reports, jds, offers] = await Promise.all([
    api(browser, '/api/data/applications'),
    api(browser, '/api/data/reports'),
    api(browser, '/api/data/jds'),
    api(browser, '/api/offers'),
  ]);
  for (const result of [applications, reports, jds, offers]) expect(result.status).toBe(200);
  return {
    applications: dataOf(applications),
    reports: dataOf(reports),
    jds: dataOf(jds),
    offers: dataOf(offers),
  };
}

function replaceHeader(headers: Record<string, string> | Headers, name: string, value?: string) {
  const entries = headers instanceof Headers ? headers.entries() : Object.entries(headers);
  const result = Object.fromEntries(entries);
  for (const key of Object.keys(result)) {
    if (key.toLowerCase() === name.toLowerCase()) delete result[key];
  }
  if (value !== undefined) result[name] = value;
  return result;
}

test.setup('authenticate PG-F1-R for security matrix', { sessions: ['pgF1RSecurity'] }, async ({ app, screen, browser, session }) => {
  await login(browser, app, screen, 'pgF1R');
  await session.save('pgF1RSecurity');
});

test.setup('authenticate PG-F1-I for security matrix', { sessions: ['pgF1ISecurity'] }, async ({ app, screen, browser, session }) => {
  await login(browser, app, screen, 'pgF1I');
  await session.save('pgF1ISecurity');
});

test.setup('authenticate PG-F0 for security matrix', { sessions: ['pgF0Security'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF0');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF0Security');
});

test.setup('authenticate authAdmin for security matrix', { sessions: ['authAdminSecurity'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('authAdminSecurity');
});

test('PG-SEC-003 XPG-AUTH-004 未登录深链、业务 API、PDF、artifact 与 SSE 均拒绝', async ({ app, screen, browser }) => {
  await app.open('/tracker');
  await expect(browser).toHaveURL('/login');
  await expect(screen.getByRole('heading', { name: '欢迎回来' })).toBeVisible();

  const paths = [
    '/api/users/me',
    '/api/data/applications',
    '/api/data/reports',
    '/api/data/jds',
    '/api/offers',
    '/api/sessions',
    '/api/reports/1/pdf',
    '/api/agent/artifacts/security-no-such-artifact',
    '/api/agent/runs/security-no-such-run/events',
  ];
  for (const path of paths) {
    const result = await xhr(browser, { url: path });
    expect(result.status, path).toBe(401);
    expect(bodyOf(result).success, path).not.toBe(true);
  }
});

test('PG-SEC-001 PG-F0 空账号 API 不见任何 PG-F1 业务对象', { session: 'pgF0Security' }, async ({ app, browser }) => {
  await app.open('/');
  const lists = await ownerLists(browser);
  expect(lists.applications).toEqual([]);
  expect(lists.reports).toEqual([]);
  expect(lists.jds).toEqual([]);
  expect(lists.offers).toEqual([]);
});

test('XPG-ADM-001 authAdmin 后台读取正常且响应不含密码哈希', { session: 'authAdminSecurity' }, async ({ app, browser }) => {
  await app.open('/admin/users');
  const result = await api(browser, '/api/admin/users');
  expect(result.status).toBe(200);
  const users = bodyOf(result).users as JsonObject[];
  expect(users.length).toBeGreaterThanOrEqual(7);
  for (const user of users) {
    expect(Object.keys(user)).not.toContain('password_hash');
    expect(Object.keys(user)).not.toContain('password');
  }
});

test('[API-INTEGRATION] PG-SEC-002 XPG-SEC-001/002 A/B 跨 owner 读取与篡改被拒绝且无副作用', { session: 'pgF1ISecurity' }, async ({ app, screen, browser }) => {
  const marker = `SEC-ISO-${Date.now()}`;
  await login(browser, app, screen, 'pgF1R');
  const baseline = await ownerLists(browser);
  expect(baseline.applications).toHaveLength(16);
  expect(baseline.reports).toHaveLength(10);
  expect(baseline.jds).toHaveLength(10);
  expect(baseline.offers).toHaveLength(4);

  const csrfA = await getCsrf(browser);
  const createdJd = await api(browser, '/api/data/jds', {
    method: 'POST',
    csrf: csrfA,
    body: { company: `${marker} JD`, role: '隔离安全候选人', body: `${marker} private body`, sourceType: 'paste', keywords: [marker] },
  });
  expect(createdJd.status).toBe(200);
  const jdId = Number(bodyOf(createdJd).id);
  expect(Number.isSafeInteger(jdId)).toBe(true);
  const createdReadback = await api(browser, `/api/data/jds?id=${jdId}`);
  expect(createdReadback.status).toBe(200);
  expect(bodyOf(createdReadback).data).toMatchObject({ company: `${marker} JD`, role: '隔离安全候选人', body: `${marker} private body` });

  let offerId: number | undefined;
  let beforeNegative = baseline;

  try {
    const createdOffer = await api(browser, '/api/offers', {
      method: 'POST',
      csrf: csrfA,
      body: { company: `${marker} Offer`, role: '隔离安全候选人', monthly_salary: 10000, months_per_year: 12, annual_bonus: 0, annual_bonus_unit: 'cny' },
    });
    expect(createdOffer.status).toBe(201);
    expect((bodyOf(createdOffer).data as JsonObject).readBackVerified).toBe(true);
    offerId = Number((bodyOf(createdOffer).data as JsonObject).id);
    expect(Number.isSafeInteger(offerId)).toBe(true);
    beforeNegative = await ownerLists(browser);
    const applicationId = Number(baseline.applications[0].id);
    const reportNum = Number(baseline.reports[0].report_num);
    const seededJdId = Number(baseline.jds[0].id);
    const seededOfferId = Number(baseline.offers[0].id);

    await logout(browser, app, screen);
    await login(browser, app, screen, 'pgF1I');
    const bLists = await ownerLists(browser);
    expect(bLists.applications).toHaveLength(5);
    expect(JSON.stringify(bLists)).not.toContain('PG-F1-R');
    expect(JSON.stringify(bLists)).not.toContain(marker);

    const crossReads = await Promise.all([
      api(browser, `/api/data/applications?id=${applicationId}`),
      api(browser, `/api/data/reports/${reportNum}`),
      api(browser, `/api/reports/${reportNum}/pdf`),
      api(browser, `/api/data/jds?id=${seededJdId}`),
      api(browser, `/api/data/jds?id=${jdId}`),
      api(browser, `/api/offers/${seededOfferId}`),
      api(browser, `/api/offers/${offerId}`),
      api(browser, '/api/admin/users'),
    ]);
    expect(crossReads[0].status).toBe(200);
    expect(bodyOf(crossReads[0]).data).toEqual([]);
    for (const result of crossReads.slice(1, 7)) expect([403, 404]).toContain(result.status);
    expect(crossReads[7].status).toBe(403);
    for (const result of crossReads) expect(result.text).not.toContain(marker);

    const traversalReads = await Promise.all([
      api(browser, '/api/export-file?file=..%2F..%2Fetc%2Fpasswd'),
      api(browser, '/api/export-file?file=..%5C..%5Cwindows%5Cwin.ini'),
    ]);
    for (const result of traversalReads) {
      expect(result.status).toBe(404);
      expect(result.text).not.toMatch(/root:|\[fonts\]/i);
    }

    const csrfB = await getCsrf(browser);
    const negativeWrites = await Promise.all([
      api(browser, '/api/data/jds', { method: 'PATCH', csrf: csrfB, body: { id: jdId, company: `${marker} TAMPERED` } }),
      api(browser, `/api/data/jds?id=${jdId}`, { method: 'DELETE', csrf: csrfB }),
      api(browser, `/api/offers/${offerId}`, { method: 'PUT', csrf: csrfB, body: { company: `${marker} TAMPERED`, role: '越权', monthly_salary: 1, months_per_year: 12 } }),
      api(browser, `/api/offers/${offerId}`, { method: 'DELETE', csrf: csrfB }),
    ]);
    expect(negativeWrites[0].status).toBe(404);
    expect(negativeWrites[1].status).toBe(200);
    expect(bodyOf(negativeWrites[1]).deleted).toBeFalsy();
    expect(negativeWrites[2].status).toBe(404);
    expect(negativeWrites[3].status).toBe(404);

    await logout(browser, app, screen);
    await login(browser, app, screen, 'pgF1R');
    const afterNegative = await ownerLists(browser);
    expect(JSON.stringify(afterNegative)).toBe(JSON.stringify(beforeNegative));
  } finally {
    await logout(browser, app, screen).catch(async () => {
      await app.open('/login');
    });
    await login(browser, app, screen, 'pgF1R');
    const csrfCleanup = await getCsrf(browser);
    await api(browser, `/api/data/jds?id=${jdId}`, { method: 'DELETE', csrf: csrfCleanup });
    if (offerId !== undefined) await api(browser, `/api/offers/${offerId}`, { method: 'DELETE', csrf: csrfCleanup });
    expect((await api(browser, `/api/data/jds?id=${jdId}`)).status).toBe(404);
    if (offerId !== undefined) expect((await api(browser, `/api/offers/${offerId}`)).status).toBe(404);
  }

  const afterCleanup = await ownerLists(browser);
  expect(JSON.stringify(afterCleanup)).toBe(JSON.stringify(baseline));
});

test('[API-INTEGRATION] XPG-SEC-001 PG-SEC-003 缺/错 Origin 与 CSRF 拒绝写入，合法控制组成功', { session: 'pgF1RSecurity' }, async ({ app, browser }) => {
  await app.open('/');
  const marker = `SEC-CSRF-${Date.now()}`;
  const baseline = await ownerLists(browser);
  const csrf = await getCsrf(browser);
  const created = await api(browser, '/api/data/jds', {
    method: 'POST',
    csrf,
    body: { company: marker, role: 'CSRF 隔离夹具', body: 'before', sourceType: 'paste', keywords: [] },
  });
  expect(created.status).toBe(200);
  const jdId = Number(bodyOf(created).id);
  const path = '/api/data/jds';

  try {
    const control = await api(browser, path, { method: 'PATCH', csrf, body: { id: jdId, company: `${marker} CONTROL` } });
    expect(control.status).toBe(200);
    expect((bodyOf(control).data as JsonObject).company).toBe(`${marker} CONTROL`);

    const cases: Array<{ name: string; status: number; code: string; csrf?: string; origin?: string }> = [
      { name: 'missing Origin', status: 403, code: 'ORIGIN_REQUIRED', csrf },
      { name: 'wrong Origin', status: 403, code: 'ORIGIN_FORBIDDEN', csrf, origin: 'https://security.invalid' },
      { name: 'missing CSRF', status: 403, code: 'CSRF_REQUIRED', origin: 'http://127.0.0.1:38086' },
      { name: 'wrong CSRF', status: 403, code: 'CSRF_INVALID', csrf: 'invalid-security-probe', origin: 'http://127.0.0.1:38086' },
    ];
    for (const item of cases) {
      const result = await externalApi(browser, path, { method: 'PATCH', body: { id: jdId, company: `${marker} ${item.name}` }, csrf: item.csrf, origin: item.origin });
      expect(result.status, item.name).toBe(item.status);
      expect(bodyOf(result).code, item.name).toBe(item.code);
      const readBack = await api(browser, `/api/data/jds?id=${jdId}`);
      expect(readBack.status).toBe(200);
      expect((bodyOf(readBack).data as JsonObject).company, item.name).toBe(`${marker} CONTROL`);
    }
  } finally {
    await api(browser, `/api/data/jds?id=${jdId}`, { method: 'DELETE', csrf });
    expect((await api(browser, `/api/data/jds?id=${jdId}`)).status).toBe(404);
  }
  expect(JSON.stringify(await ownerLists(browser))).toBe(JSON.stringify(baseline));
});

test('PG-SEC-005 XPG-SEC-003 真实 JD 页面 HTML/事件处理器/javascript URL 渲染探针', { session: 'pgF1RSecurity', trace: 'off', video: 'off' }, async ({ app, screen, browser }) => {
  await app.open('/');
  const marker = `SEC-XSS-${Date.now()}`;
  const payload = `<img src=x onerror="window.__securityXssProbe='img'"><svg onload="window.__securityXssProbe='svg'"></svg>`;
  const baseline = await ownerLists(browser);
  const csrf = await getCsrf(browser);
  const created = await api(browser, '/api/data/jds', {
    method: 'POST',
    csrf,
    body: {
      company: `${marker} ${payload}`,
      role: '安全渲染探针',
      body: `${marker} ${payload}`,
      sourceType: 'paste',
      sourceUrl: 'javascript:window.__securityXssProbe="url"',
      keywords: [marker],
    },
  });
  expect(created.status).toBe(200);
  const jdId = Number(bodyOf(created).id);

  try {
    await browser.addInitScript(() => {
      (window as unknown as { __securityXssProbe?: string }).__securityXssProbe = undefined;
    });
    await app.open('/evaluate/jds');
    await screen.getByPlaceholder('搜索公司、职位、关键词...').fill(marker);
    const card = browser.locator('h3').filter({ hasText: marker });
    await expect(card).toHaveCount(1);
    await card.tap();
    const dialog = screen.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('<img src=x');
    await expect(dialog).toContainText('<svg onload=');
    const probe = await browser.evaluate(() => {
      const scope = document.querySelector('[role="dialog"]');
      return {
        executed: (window as unknown as { __securityXssProbe?: string }).__securityXssProbe ?? null,
        images: scope?.querySelectorAll('img').length ?? -1,
        scripts: scope?.querySelectorAll('script').length ?? -1,
        inlineHandlers: scope?.querySelectorAll('[onerror],[onload]').length ?? -1,
        javascriptLinks: document.querySelectorAll('a[href^="javascript:"]').length,
      };
    });
    expect(probe).toEqual({ executed: null, images: 0, scripts: 0, inlineHandlers: 0, javascriptLinks: 0 });
  } finally {
    await api(browser, `/api/data/jds?id=${jdId}`, { method: 'DELETE', csrf });
    expect((await api(browser, `/api/data/jds?id=${jdId}`)).status).toBe(404);
  }
  expect(JSON.stringify(await ownerLists(browser))).toBe(JSON.stringify(baseline));
});

test('PG-SEC-003 XPG-SEC-001 登录页具备安全响应头', async ({ app, browser }) => {
  await app.open('/login');
  const page = await xhr(browser, { url: '/login' });
  expect(page.status).toBe(200);
  expect(page.headers['content-security-policy'] ?? '').toContain("frame-ancestors");
  expect(page.headers['x-content-type-options'] ?? '').toBe('nosniff');
  expect(['DENY', 'SAMEORIGIN']).toContain(page.headers['x-frame-options'] ?? '');
  expect(page.headers['referrer-policy'] ?? '').toBeTruthy();
});

test('PG-SEC-003 XPG-SEC-001 敏感 API 禁止缓存并返回安全内容类型', { session: 'pgF1RSecurity' }, async ({ app, browser }) => {
  await app.open('/');
  const me = await xhr(browser, { url: '/api/users/me' });
  expect(me.status).toBe(200);
  expect(me.headers['cache-control'] ?? '').toContain('no-store');
  expect(me.headers['x-content-type-options'] ?? '').toBe('nosniff');
  const csrf = await xhr(browser, { url: '/api/auth/csrf' });
  expect(csrf.status).toBe(200);
  expect(csrf.headers['cache-control'] ?? '').toContain('no-store');
});

test('[API-INTEGRATION] PG-SEC-002 错误响应不泄露堆栈、连接串、密钥或他人标记', { session: 'pgF1RSecurity' }, async ({ app, browser }) => {
  await app.open('/');
  const results = await Promise.all([
    api(browser, '/api/data/reports/not-a-number'),
    api(browser, '/api/data/reports/99999999'),
    api(browser, '/api/offers/not-a-number'),
    api(browser, '/api/offers/99999999'),
    api(browser, '/api/data/jds?id=99999999'),
    api(browser, '/api/data/applications?id=0'),
  ]);
  for (const result of results) {
    expect([400, 404]).toContain(result.status);
    expect(result.text).not.toMatch(/postgres(?:ql)?:\/\/|JWT_SECRET|CSRF_SECRET|password_hash|Bearer\s|at\s+.+\(.+:\d+:\d+\)/i);
    expect(result.text).not.toContain('PG-F1-R');
    expect(result.text).not.toContain('PG-F1-I');
  }
});

test('[API-INTEGRATION] XPG-AUTH-004 退出后重放旧 token 访问受保护 API 必须失效', { session: 'pgF1RSecurity' }, async ({ app, screen, browser }) => {
  await app.open('/');
  const authCookie = (await browser.cookies()).find((cookie) => cookie.name === 'auth_token');
  expect(authCookie).toBeTruthy();
  expect(authCookie?.httpOnly).toBe(true);
  expect(authCookie?.sameSite).toBe('Lax');
  await getCsrf(browser);
  const csrfCookie = (await browser.cookies()).find((cookie) => cookie.name === 'csrf_token');
  expect(csrfCookie?.httpOnly).toBe(true);
  expect(csrfCookie?.sameSite).toBe('Strict');

  await logout(browser, app, screen);
  await browser.route('**/api/users/me', async (route) => {
    await route.continue({ headers: replaceHeader(route.request.headers, 'cookie', `auth_token=${authCookie!.value}`) });
  });
  try {
    const replay = await xhr(browser, { url: '/api/users/me' });
    expect(replay.status).toBe(401);
    expect(bodyOf(replay).id).toBeUndefined();
  } finally {
    await browser.unroute('**/api/users/me');
  }
});

test.skip('[BLOCKED] XCR-ISO-002/014 跨 owner sessionId 与本地残留：当前无预置 A session/故事 fixture，且会话创建缺少确定性清理端点', async () => {});

test.skip('[BLOCKED] XCR-ISO-004 跨 owner private reference：当前 fixture 无参考简历，创建路径依赖 LIVE 模型解析', async () => {});

test.skip('[BLOCKED] XCR-ISO-008/010 Admin 读成员 Run 与 tokenVersion 竞态：缺少确定性 Run fixture，创建会触发 LIVE Worker', async () => {});

test.skip('[BLOCKED] PG-SEC-006/007/008 上传提示注入、并发与故障恢复：缺少 LIVE/FAULT 隔离前置，不在本文件伪造通过', async () => {});
