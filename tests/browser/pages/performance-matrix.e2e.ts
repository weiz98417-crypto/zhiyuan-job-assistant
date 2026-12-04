import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect, type Screen } from 'e2e';

// PG-PERF executable subset. No release budget is asserted here: the plan's
// LCP/CLS/heap/DOM numbers are candidates, not approved thresholds.
test.setup('authenticate PG-F1-R for performance matrix', { sessions: ['pgF1RPerfMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1RPerfMatrix');
});

test.setup('authenticate admin for performance matrix', { sessions: ['authAdminPerfMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('authAdminPerfMatrix');
});

type QaWindow = Window & {
  __routeMetrics?: {
    lcp: number;
    cls: number;
    sessionClsMax: number;
    clsWithoutRecentInput: number;
    entries: number;
  };
  __networkProbe?: {
    activeFetches: number;
    activeEventSources: number;
    activeIntervals: number;
    eventSourcesOpened: number;
    eventSourcesClosed: number;
  };
  __qaErrors?: string[];
};

type NetworkProbe = {
  activeFetches: number;
  activeEventSources: number;
  activeIntervals: number;
  eventSourcesOpened: number;
  eventSourcesClosed: number;
};
type RawSample = {
  metrics: NonNullable<QaWindow['__routeMetrics']>;
  resources: number;
  navigation: Sample['navigation'];
  network: NetworkProbe;
  errors: string[];
};

const metricsInitScript = () => {
  const qa = window as QaWindow;
  const state = { lcp: 0, cls: 0, sessionClsMax: 0, clsWithoutRecentInput: 0, entries: 0 };
  let sessionValue = 0;
  let sessionStart = 0;
  let previousEntryTime = 0;
  qa.__routeMetrics = state;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.entryType !== 'largest-contentful-paint') continue;
      state.lcp = entry.startTime;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.entryType !== 'layout-shift' || (entry as unknown as { hadRecentInput: boolean }).hadRecentInput) continue;
      const shift = entry as unknown as { value: number; startTime: number };
      state.clsWithoutRecentInput += shift.value;
      if (sessionStart && shift.startTime - sessionStart < 1_000 && shift.startTime - previousEntryTime < 5_000) {
        sessionValue += shift.value;
      } else {
        sessionStart = shift.startTime;
        sessionValue = shift.value;
      }
      previousEntryTime = shift.startTime;
      state.cls = sessionValue;
      state.sessionClsMax = Math.max(state.sessionClsMax, sessionValue);
      state.entries += 1;
    }
  }).observe({ type: 'layout-shift', buffered: true });
};

const networkProbeInitScript = () => {
  const qa = window as QaWindow;
  const probe = { activeFetches: 0, activeEventSources: 0, activeIntervals: 0, eventSourcesOpened: 0, eventSourcesClosed: 0 };
  qa.__networkProbe = probe;
  qa.__qaErrors = [];
  window.addEventListener('error', (event) => qa.__qaErrors?.push(event.message));
  window.addEventListener('unhandledrejection', (event) => qa.__qaErrors?.push(String(event.reason)));
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
    if (url.includes('/api/')) probe.activeFetches += 1;
    try {
      return await nativeFetch(...args);
    } finally {
      if (url.includes('/api/')) probe.activeFetches -= 1;
    }
  };
  const sources = new Set<EventSource>();
  window.EventSource = new Proxy(window.EventSource, {
    construct(target, args, newTarget) {
      const source = Reflect.construct(target, args, newTarget) as EventSource;
      const close = source.close.bind(source);
      source.close = () => {
        sources.delete(source);
        probe.eventSourcesClosed += 1;
        close();
      };
      sources.add(source);
      probe.eventSourcesOpened += 1;
      return source;
    },
  });
  const countSources = () => { probe.activeEventSources = [...sources].filter((source) => source.readyState !== EventSource.CLOSED).length; };
  window.setInterval(countSources, 250);
  const nativeSetInterval = window.setInterval.bind(window);
  const nativeClearInterval = window.clearInterval.bind(window);
  window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const id = nativeSetInterval(handler, timeout, ...args);
    probe.activeIntervals += 1;
    return id;
  }) as typeof window.setInterval;
  window.clearInterval = ((id: number | undefined) => {
    if (id !== undefined) probe.activeIntervals -= 1;
    nativeClearInterval(id);
  }) as typeof window.clearInterval;
  probe.activeIntervals -= 1; // The observer's own 250ms interval is instrumentation, not an app subscription.
};

async function waitForPaint(browser: Browser) {
  await expect.poll(async () => browser.evaluate(() => {
    const qa = window as QaWindow;
    return qa.__routeMetrics?.lcp ?? 0;
  }), { timeout: 30_000 }).toBeGreaterThan(0);
  await browser.evaluate(() => new Promise<null>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)));
  }));
}

type Sample = {
  route: string;
  sample: number;
  cacheGroup: 'first-in-context (cold-candidate)' | 'subsequent-same-context (warm-candidate)';
  lcpMs: number;
  clsSessionWindow: number;
  clsSessionMax: number;
  clsWithoutRecentInput: number;
  layoutShiftEntries: number;
  navigation: {
    type: string;
    startTime: number;
    responseEnd: number;
    domContentLoadedEventEnd: number;
    loadEventEnd: number;
    duration: number;
    transferSize: number;
    encodedBodySize: number;
    decodedBodySize: number;
    protocol: string;
  };
  resourceCount: number;
  firstOperationMs: number | null;
};

async function verifyFirstOperation(route: string, screen: Screen, browser: Browser) {
  const started = await browser.evaluate(() => performance.now());
  switch (route) {
    case '/': {
      const refresh = screen.getByRole('button', { name: '刷新求职数据' });
      await expect(refresh).toBeEnabled({ timeout: 30_000 });
      const responses = Promise.all([
        browser.waitForResponse('**/api/data/applications'),
        browser.waitForResponse('**/api/data/reports'),
        browser.waitForResponse('**/api/offers'),
      ]);
      await refresh.tap();
      for (const response of await responses) {
        const status: number = response.status;
        expect(status).toBe(200);
        const body = await response.json<{ success: boolean }>();
        expect(body).toMatchObject({ success: true });
      }
      await expect(refresh).toBeEnabled();
      break;
    }
    case '/tracker': {
      const search = screen.getByPlaceholder('搜索公司或岗位...');
      await search.fill('PG-PERF-NO-SUCH-APPLICATION');
      await expect(search).toHaveValue('PG-PERF-NO-SUCH-APPLICATION');
      await expect(browser.locator('input[type="checkbox"]')).toHaveCount(0);
      await search.fill('');
      break;
    }
    case '/cv':
      await screen.getByRole('button', { name: '预览', exact: true }).tap();
      await expect(screen.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
      await screen.getByRole('button', { name: '编辑', exact: true }).tap();
      await expect(screen.getByRole('button', { name: '预览', exact: true })).toBeVisible();
      break;
    case '/evaluate/reports': {
      const search = screen.getByPlaceholder('搜索公司、职位、关键词...');
      await search.fill('PG-PERF-NO-SUCH-REPORT');
      await expect(screen.getByText('没有找到匹配的报告', { exact: true })).toBeVisible();
      await search.fill('');
      break;
    }
    case '/admin/users': {
      const responsePromise = browser.waitForResponse('**/api/admin/users?status=pending');
      await screen.getByRole('button', { name: /^待审批 · \d+$/ }).tap();
      const response = await responsePromise;
      const status: number = response.status;
      expect(status).toBe(200);
      const body = await response.json<{ success: boolean }>();
      expect(body).toMatchObject({ success: true });
      const filter = screen.getByRole('button', { name: /^待审批 · \d+$/ });
      expect(await filter.getAttribute('class')).toMatch(/border-\[var\(--color-primary\)\]/);
      break;
    }
    default:
      throw new Error(`No primary-operation oracle for ${route}`);
  }
  return await browser.evaluate(() => performance.now()) - started;
}

function sampleRoute(route: string, heading: string, options: { session: string }) {
  test(`PG-PERF-001 ${route} production-build 5 samples`, { session: options.session, timeout: 240_000 }, async ({ app, screen, browser }) => {
    await browser.addInitScript(metricsInitScript);
    await browser.addInitScript(networkProbeInitScript);
    const samples: Sample[] = [];
    for (let sample = 1; sample <= 5; sample += 1) {
      await app.open(route);
      await expect(screen.getByRole('heading', { name: heading }).first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => browser.evaluate(() => document.querySelectorAll('.animate-pulse').length), { timeout: 30_000 }).toBe(0);
      await waitForPaint(browser);
      // Capture navigation vitals before the first operation can add input shifts.
      const raw = await browser.evaluate((): RawSample => {
        const qa = window as QaWindow;
        const navigation = performance.getEntriesByType('navigation').find((entry) => entry.entryType === 'navigation') as (PerformanceNavigationTiming & { nextHopProtocol?: string }) | undefined;
        const nav = navigation ?? {
          type: 'unavailable', startTime: 0, responseEnd: 0, domContentLoadedEventEnd: 0,
          loadEventEnd: 0, duration: 0, transferSize: 0, encodedBodySize: 0,
          decodedBodySize: 0, nextHopProtocol: 'unavailable',
        };
        return {
          metrics: qa.__routeMetrics ?? { lcp: 0, cls: 0, sessionClsMax: 0, clsWithoutRecentInput: 0, entries: 0 },
          resources: performance.getEntriesByType('resource').length,
          navigation: {
            type: nav.type, startTime: nav.startTime, responseEnd: nav.responseEnd,
            domContentLoadedEventEnd: nav.domContentLoadedEventEnd, loadEventEnd: nav.loadEventEnd,
            duration: nav.duration, transferSize: nav.transferSize, encodedBodySize: nav.encodedBodySize,
            decodedBodySize: nav.decodedBodySize, protocol: nav.nextHopProtocol ?? 'unavailable',
          },
          network: qa.__networkProbe ?? { activeFetches: -1, activeEventSources: -1, activeIntervals: -1, eventSourcesOpened: 0, eventSourcesClosed: 0 },
          errors: qa.__qaErrors ?? [],
        };
      });
      expect(raw.metrics.lcp, 'LCP was not observed').toBeGreaterThan(0);
      expect(raw.navigation.type, 'expected a real navigation timing entry').not.toBe('unavailable');
      expect(raw.navigation.startTime, 'navigation must start at document creation').toBe(0);
      expect(raw.errors, 'page runtime errors during sample').toEqual([]);
      const operationMs = await verifyFirstOperation(route, screen, browser);
      const observation: Sample = {
        route,
        sample,
        cacheGroup: sample === 1 ? 'first-in-context (cold-candidate)' : 'subsequent-same-context (warm-candidate)',
        lcpMs: raw.metrics.lcp,
        clsSessionWindow: raw.metrics.cls,
        clsSessionMax: raw.metrics.sessionClsMax,
        clsWithoutRecentInput: raw.metrics.clsWithoutRecentInput,
        layoutShiftEntries: raw.metrics.entries,
        navigation: raw.navigation,
        resourceCount: raw.resources,
        firstOperationMs: operationMs,
      };
      samples.push(observation);
      console.log(`PERF_SAMPLE ${JSON.stringify({ ...observation, network: raw.network })}`);
    }
    const percentile = (values: number[], quantile: number) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * quantile) - 1];
    console.log(`PERF_ROUTE_SUMMARY ${JSON.stringify({
      route,
      sampleCount: samples.length,
      lcpMs: { raw: samples.map((entry) => entry.lcpMs), p75: percentile(samples.map((entry) => entry.lcpMs), 0.75) },
      clsSessionWindow: { raw: samples.map((entry) => entry.clsSessionWindow), p75: percentile(samples.map((entry) => entry.clsSessionWindow), 0.75) },
      clsSessionMax: samples.map((entry) => entry.clsSessionMax),
      firstOperationMs: { raw: samples.map((entry) => entry.firstOperationMs), p95NearestRank: percentile(samples.map((entry) => entry.firstOperationMs ?? 0), 0.95) },
      navigationTransferSize: samples.map((entry) => entry.navigation.transferSize),
      budgetStatus: 'not-approved; observations only, no pass/fail threshold',
    })}`);
  });
}

sampleRoute('/', '今日手账', { session: 'pgF1RPerfMatrix' });
sampleRoute('/tracker', '投递追踪', { session: 'pgF1RPerfMatrix' });
sampleRoute('/cv', '简历管理', { session: 'pgF1RPerfMatrix' });
sampleRoute('/evaluate/reports', '评估报告', { session: 'pgF1RPerfMatrix' });
sampleRoute('/admin/users', '用户管理', { session: 'authAdminPerfMatrix' });

const cycleRoutes = ['/', '/discover', '/agent', '/tracker', '/evaluate/reports', '/cv', '/interview', '/compare', '/profile', '/memory'];

test('PG-PERF-003 20次导航与命令面板请求、连接、DOM增长观察', { session: 'pgF1RPerfMatrix', timeout: 300_000 }, async ({ app, screen, browser }) => {
  await browser.addInitScript(networkProbeInitScript);
  await browser.addInitScript(metricsInitScript);
  const requests: Array<{ index: number; path: string; method: string }> = [];
  let navigationIndex = -1;
  await browser.route('**/*', async (route) => {
    const url = new URL(route.request.url);
    if (url.origin === new URL(app.baseUrl ?? '').origin) requests.push({ index: navigationIndex, path: url.pathname, method: route.request.method });
    await route.fallback();
  });
  const observations: Array<{ navigation: number; route: string; domNodes: number; textLength: number; network: QaWindow['__networkProbe']; overflow: string }> = [];
  for (let navigation = 0; navigation < 20; navigation += 1) {
    navigationIndex = navigation;
    const route = cycleRoutes[navigation % cycleRoutes.length];
    await app.open(route);
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    if (route === '/agent') {
      await expect.poll(async () => browser.evaluate(() => ({
        body: document.body.style.overflow,
        root: document.documentElement.style.overflow,
      }))).toEqual({ body: 'hidden', root: 'hidden' });
    }
    const search = screen.getByLabel('搜索工作台、对话或操作');
    const trigger = screen.getByRole('button', { name: '⌘K 唤起命令面板' });
    await trigger.focus();
    await expect(trigger).toBeFocused();
    const sessionsResponse = browser.waitForResponse('**/api/sessions');
    await browser.keyboard.press('Control+K');
    const palette = screen.getByRole('dialog', { name: '命令面板' });
    await expect(palette).toBeVisible();
    await expect(search).toBeFocused();
    const response = await sessionsResponse;
    const status: number = response.status;
    expect(status).toBe(200);
    const body = await response.json<{ success: boolean }>();
    expect(body).toMatchObject({ success: true });
    await browser.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(trigger).toBeFocused();
    const observation = await browser.evaluate((): { domNodes: number; textLength: number; network: NetworkProbe; overflow: string; errors: string[] } => {
      const qa = window as QaWindow;
      return {
        domNodes: document.querySelectorAll('*').length,
        textLength: document.body.innerText.length,
        network: qa.__networkProbe ?? { activeFetches: -1, activeEventSources: -1, activeIntervals: -1, eventSourcesOpened: 0, eventSourcesClosed: 0 },
        overflow: document.documentElement.style.overflow,
        errors: qa.__qaErrors ?? [],
      };
    });
    expect(observation.errors).toEqual([]);
    expect(observation.textLength).toBeGreaterThan(20);
    expect(observation.domNodes).toBeGreaterThan(0);
    if (route !== '/agent') expect(observation.overflow).toBe('');
    observations.push({ navigation: navigation + 1, route, ...observation });
  }
  await expect(screen.getByRole('heading').first()).toBeVisible();
  await expect.poll(async () => browser.evaluate(() => (window as QaWindow).__networkProbe?.activeFetches ?? -1), { timeout: 30_000 }).toBe(0);
  const finalState = await browser.evaluate((): { network: NetworkProbe; dialogs: number; errors: string[] } => {
    const qa = window as QaWindow;
    return {
      network: qa.__networkProbe ?? { activeFetches: -1, activeEventSources: -1, activeIntervals: -1, eventSourcesOpened: 0, eventSourcesClosed: 0 },
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      errors: qa.__qaErrors ?? [],
    };
  });
  expect(finalState.network?.activeEventSources, 'Agent SSE must close after leaving /agent').toBe(0);
  expect(finalState.network?.activeFetches, 'No request may remain in flight after the final page settles').toBe(0);
  expect(finalState.dialogs, 'Closed palette must not remain mounted').toBe(0);
  expect(finalState.errors).toEqual([]);
  expect(requests.filter((request) => request.path === '/api/sessions')).toHaveLength(20);
  const lastAgentIndex = cycleRoutes.lastIndexOf('/agent') + Math.floor((20 - 1) / cycleRoutes.length) * cycleRoutes.length;
  expect(requests.filter((request) => request.index > lastAgentIndex && /^\/api\/agent\/runs\/[^/]+\/events$/.test(request.path)), 'ghost Agent event subscriptions after leaving /agent').toEqual([]);
  const lastDiscoverIndex = cycleRoutes.lastIndexOf('/discover') + Math.floor((20 - 1) / cycleRoutes.length) * cycleRoutes.length;
  expect(requests.filter((request) => request.index > lastDiscoverIndex && request.path === '/api/scan/status'), 'ghost scan polling after leaving discover').toEqual([]);
  console.log(`PERF_NAV_20 ${JSON.stringify({ observations, requests, finalState, domGrowth: observations.map((entry) => entry.domNodes), limits: 'Heap/DOM/connection values are observations only; no approved budget. No active scan/task was seeded.' })}`);
});

// The 500/1000-row fixture is not present in the public PG-F1 manifest. Do not
// synthesize client rows or claim PG-PERF-002 passed from the small fixture.
for (const size of [500, 1000]) {
  test(`PG-PERF-002 ${size}条 tracker/JD/report 大数据矩阵: blocked (approved fixture not seeded; not-run)`, () => {
    test.skip(true, 'blocked/not-run: requires the isolated 500/1000-row fixture');
  });
}
