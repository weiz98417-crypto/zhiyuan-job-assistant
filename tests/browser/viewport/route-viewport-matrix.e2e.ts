import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

const errorHook = `(() => {
  window.__qaErrors = [];
  window.addEventListener('error', (event) => window.__qaErrors.push('error: ' + event.message));
  window.addEventListener('unhandledrejection', (event) => window.__qaErrors.push('unhandledrejection: ' + String(event.reason)));
})();`;

test.setup('authenticate PG-F1-R for viewport audit', { sessions: ['pgF1RViewport'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1RViewport');
});

test.setup('authenticate superadmin for viewport audit', { sessions: ['authAdminViewport'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('authAdminViewport');
});

const memberRoutes = [
  '/', '/agent', '/explore', '/profile', '/memory', '/cv', '/discover', '/evaluate',
  '/evaluate/jds', '/evaluate/reports', '/evaluate/history', '/tracker', '/interview',
  '/compare', '/analytics', '/settings', '/changelog', '/change-password',
];
const adminRoutes = [
  '/admin/users', '/admin/security-events', '/admin/memory', '/admin/insights',
  '/admin/agent-runs', '/admin/agent-traces', '/admin/agent-reviews',
];

for (const [session, routes] of [['pgF1RViewport', memberRoutes], ['authAdminViewport', adminRoutes]] as const) {
  for (const route of routes) {
    test(`PG-VIS-003 ${route} 1280 与 320 视口无整页横溢出`, { session }, async ({ app, screen, browser }) => {
      await browser.addInitScript(errorHook);
      const observations: Array<Record<string, unknown>> = [];
      for (const viewport of [{ width: 1280, height: 720 }, { width: 320, height: 568 }]) {
        await browser.setViewport(viewport);
        await app.open(route);
        if (route === '/explore') await expect(browser).toHaveURL('/agent?tab=explore');
        await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
        const geometry = await browser.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          errors: (window as unknown as { __qaErrors: string[] }).__qaErrors,
          textLength: document.body.innerText.length,
          overflowX: getComputedStyle(document.documentElement).overflowX,
          overflowY: getComputedStyle(document.documentElement).overflowY,
        }));
        observations.push({ viewport, ...geometry });
        expect(geometry.textLength, `${route} 不应为空白页`).toBeGreaterThan(20);
        expect(geometry.scrollWidth, `${route} 整页横向溢出`).toBeLessThanOrEqual(geometry.width + 1);
        expect(geometry.bodyScrollWidth, `${route} body 横向溢出`).toBeLessThanOrEqual(geometry.width + 1);
        expect(geometry.errors, `${route} 页面运行错误`).toEqual([]);
      }
      console.log(`VIEWPORT_AUDIT ${route} ${JSON.stringify(observations)}`);
    });
  }
}

for (const route of ['/login', '/register', '/forgot-password']) {
  test(`PG-VIS-003 ${route} 公共页 320 与 1280 视口`, async ({ app, screen, browser }) => {
    await browser.addInitScript(errorHook);
    for (const viewport of [{ width: 1280, height: 720 }, { width: 320, height: 568 }]) {
      await browser.setViewport(viewport);
      await app.open(route);
      await expect(screen.getByRole('heading').first()).toBeVisible();
      const geometry = await browser.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        errors: (window as unknown as { __qaErrors: string[] }).__qaErrors,
      }));
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
      expect(geometry.errors).toEqual([]);
      await app.screenshot(`PG-VIS-003 ${route} ${viewport.width}`);
    }
  });
}
