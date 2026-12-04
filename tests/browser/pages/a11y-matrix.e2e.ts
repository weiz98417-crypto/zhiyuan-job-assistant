import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect, type Screen } from 'e2e';

test.setup('authenticate PG-F1-R for accessibility matrix', { sessions: ['pgF1RA11yMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1RA11yMatrix');
});

test.setup('authenticate admin for accessibility matrix', { sessions: ['authAdminA11yMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('authAdmin');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('authAdminA11yMatrix');
});

type FieldObservation = {
  index: number;
  tag: string;
  type: string;
  name: string;
  nameSource: 'aria-label' | 'aria-labelledby' | 'label' | 'missing';
};

async function observeFields(browser: Browser, scope = 'body') {
  return browser.evaluate((selectorScope) => {
    const fields = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      `${selectorScope} input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), ${selectorScope} select, ${selectorScope} textarea`,
    )].filter((field) => field.getClientRects().length > 0 && getComputedStyle(field).visibility !== 'hidden');
    return fields.map((field, index) => {
      field.setAttribute('data-qa-a11y-field', String(index));
      const labels = [...(field.labels ?? [])].map((label) => {
        const clone = label.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('input, select, textarea, button, option').forEach((node) => node.remove());
        return clone.innerText.trim();
      }).filter(Boolean);
      const labelledBy = field.getAttribute('aria-labelledby');
      const referenced = labelledBy ? labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.innerText.trim() ?? '').filter(Boolean).join(' ') : '';
      const ariaLabel = field.getAttribute('aria-label')?.trim() ?? '';
      const name = ariaLabel || referenced || labels.join(' ');
      return {
        index,
        tag: field.tagName.toLowerCase(),
        type: field.getAttribute('type') ?? '',
        name,
        nameSource: ariaLabel ? 'aria-label' : referenced ? 'aria-labelledby' : labels.length ? 'label' : 'missing',
      };
    });
  }, scope) as Promise<FieldObservation[]>;
}

async function auditFields(browser: Browser, screen: Screen, scope = 'body') {
  // Dynamic forms (CV/version/admin filters) mount after their data response.
  await expect.poll(async () => browser.evaluate((selectorScope) => ({
    skeletons: document.querySelectorAll(`${selectorScope} .animate-pulse`).length,
    loading: [...document.querySelectorAll<HTMLElement>(`${selectorScope} [role="status"], ${selectorScope} p, ${selectorScope} span`)]
      .some((element) => /^(加载中\.\.\.|正在加载|正在读取)$/.test(element.textContent?.trim() ?? '')),
  }), scope), { timeout: 30_000 }).toEqual({ skeletons: 0, loading: false });
  const fields = await observeFields(browser, scope);
  const report: FieldObservation[] = [];
  for (const field of fields) {
    report.push(field);
    expect(field.name, `${scope} field #${field.index} (${field.tag}[${field.type}]) has no label/aria name`).not.toBe('');
    const located = screen.getByLabel(field.name, { exact: true });
    expect(await located.count(), `${field.name} must resolve to exactly one control`).toBe(1);
    await expect(located).toBeAttached();
  }
  return report;
}

const publicForms = ['/login', '/register', '/forgot-password'];
const memberForms = [
  '/', '/agent', '/discover', '/evaluate', '/evaluate/jds', '/evaluate/reports', '/evaluate/history',
  '/cv', '/tracker', '/interview', '/compare', '/profile', '/memory', '/settings', '/analytics', '/changelog', '/change-password',
];
const adminForms = [
  '/admin/users', '/admin/security-events', '/admin/memory', '/admin/insights',
  '/admin/agent-runs', '/admin/agent-traces', '/admin/agent-reviews',
];

for (const route of publicForms) {
  test(`PG-VIS-006 ${route} 全表单控件 label/aria 可定位`, async ({ app, screen, browser }) => {
    await app.open(route);
    await expect(screen.getByRole('heading').first()).toBeVisible();
    const fields = await auditFields(browser, screen);
    console.log(`A11Y_FORM_FIELDS ${JSON.stringify({ route, fields })}`);
  });
}

for (const route of memberForms) {
  test(`PG-VIS-006 ${route} 全表单控件 label/aria 可定位`, { session: 'pgF1RA11yMatrix' }, async ({ app, screen, browser }) => {
    await app.open(route);
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const fields = await auditFields(browser, screen);
    console.log(`A11Y_FORM_FIELDS ${JSON.stringify({ route, fields })}`);
  });
}

for (const route of adminForms) {
  test(`PG-VIS-006 ${route} 全表单控件 label/aria 可定位`, { session: 'authAdminA11yMatrix' }, async ({ app, screen, browser }) => {
    await app.open(route);
    await expect(screen.getByRole('heading').first()).toBeVisible({ timeout: 30_000 });
    const fields = await auditFields(browser, screen);
    console.log(`A11Y_FORM_FIELDS ${JSON.stringify({ route, fields })}`);
  });
}

test('PG-VIS-005 登录 Tab/Shift+Tab/Enter 与焦点顺序', async ({ app, screen, browser }) => {
  await app.open('/login');
  const username = screen.getByLabel('用户名', { exact: true });
  const password = screen.getByLabel('密码', { exact: true });
  await username.focus();
  await expect(username).toBeFocused();
  await browser.keyboard.press('Tab');
  await expect(password).toBeFocused();
  await browser.keyboard.press('Shift+Tab');
  await expect(username).toBeFocused();
  await browser.keyboard.press('Tab');
  await browser.keyboard.press('Enter');
  await expect(screen.getByText('请输入密码', { exact: true })).toBeVisible();
  await expect(browser).toHaveURL('/login');
});

async function assertFocusTrapped(browser: Browser, dialogName: string) {
  const dialog = browser.locator(`[role="dialog"]`).filter({ hasText: dialogName });
  await expect(dialog).toBeVisible();
  for (let step = 0; step < 12; step += 1) {
    await browser.keyboard.press(step % 3 === 2 ? 'Shift+Tab' : 'Tab');
    const inside = await browser.evaluate(() => {
      const active = document.activeElement;
      return Boolean(active && active.closest('[role="dialog"]'));
    });
    expect(inside, `focus escaped ${dialogName} at step ${step}`).toBe(true);
  }
}

test('PG-VIS-005 命令面板 Dialog 键盘操作、焦点约束与返回', { session: 'pgF1RA11yMatrix' }, async ({ app, screen, browser }) => {
  await app.open('/');
  const trigger = screen.getByRole('button', { name: '⌘K 唤起命令面板' });
  await trigger.focus();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  const palette = screen.getByRole('dialog', { name: '命令面板' });
  await expect(palette).toBeVisible();
  await expect(palette.getByLabel('搜索工作台、对话或操作')).toBeFocused();
  await assertFocusTrapped(browser, '命令面板');
  await palette.getByLabel('搜索工作台、对话或操作').fill('数据分析');
  await palette.getByLabel('搜索工作台、对话或操作').press('Enter');
  await expect(browser).toHaveURL('/analytics');
  await expect(palette).toBeHidden();

  await app.open('/');
  await trigger.focus();
  await browser.keyboard.press('Control+K');
  await expect(palette).toBeVisible();
  await browser.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(browser.locator('[role="dialog"]')).toHaveCount(0);
});

test('PG-VIS-005 Tracker 详情 Sheet Enter 打开、Tab trap、Esc 返回', { session: 'pgF1RA11yMatrix' }, async ({ app, screen, browser }) => {
  await app.open('/tracker');
  const trigger = screen.getByRole('button', { name: /^查看投递详情：/ }).first();
  await expect(trigger).toBeVisible();
  await trigger.focus();
  await trigger.press('Enter');
  const sheet = screen.getByRole('dialog', { name: '投递详情' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  await assertFocusTrapped(browser, '投递详情');
  await browser.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(browser).toHaveURL('/tracker');
});

const cdpEndpoint = process.env.E2E_CDP_ENDPOINT;

type CdpTarget = { type: string; url: string; webSocketDebuggerUrl: string };
type CdpReply = { id?: number; result?: { result?: { value?: unknown } }; error?: { message: string } };

async function attachReducedMotion(endpoint: string, marker: string) {
  const targets = await (await fetch(`${endpoint.replace(/\/$/, '')}/json/list`)).json() as CdpTarget[];
  let socket: WebSocket | undefined;
  for (const target of targets.filter((entry) => entry.type === 'page')) {
    const candidate = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      candidate.addEventListener('open', () => resolve(), { once: true });
      candidate.addEventListener('error', () => reject(new Error('CDP target connection failed')), { once: true });
    });
    const owned = await new Promise<unknown>((resolve, reject) => {
      candidate.addEventListener('message', (event) => {
        const reply = JSON.parse(String(event.data)) as CdpReply;
        if (reply.id === 1) resolve(reply.result?.result?.value);
      });
      candidate.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `document.documentElement.getAttribute(${JSON.stringify(marker)})`, returnByValue: true } }));
      candidate.addEventListener('error', () => reject(new Error('CDP marker read failed')), { once: true });
    });
    if (owned === marker) { socket = candidate; break; }
    candidate.close();
  }
  expect(socket, 'could not find the harness page in the existing CDP browser').toBeTruthy();
  let sequence = 1;
  const send = (method: string, params: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
    const id = sequence++;
    const onMessage = (event: MessageEvent) => {
      const reply = JSON.parse(String(event.data)) as CdpReply;
      if (reply.id !== id) return;
      socket!.removeEventListener('message', onMessage);
      if (reply.error) reject(new Error(reply.error.message));
      else resolve();
    };
    socket!.addEventListener('message', onMessage);
    socket!.send(JSON.stringify({ id, method, params }));
  });
  return {
    setReducedMotion: (reduced: boolean) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] }),
    // Closing only this WebSocket disconnects; it never closes the shared browser.
    disconnect: async () => {
      await new Promise<void>((resolve) => {
        socket!.addEventListener('close', () => resolve(), { once: true });
        socket!.close();
      });
    },
  };
}

test('PG-VIS-002 reduced-motion 媒体偏好、CSS 与键盘功能', { session: 'pgF1RA11yMatrix' }, async ({ app, screen, browser }) => {
  test.skip(true, 'blocked/not-run: CDP media-emulation target ownership is unproven (CONT-B14-CDP-001); do not mock matchMedia');
  await app.open('/discover');
  await expect(screen.getByRole('heading', { name: '岗位发现' })).toBeVisible();
  const marker = `qa-reduced-${crypto.randomUUID()}`;
  await browser.evaluate((value) => {
    document.documentElement.setAttribute('data-qa-reduced-owner', value);
    return null;
  }, marker);
  const initialReduced = await browser.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  // Media emulation only; navigation and assertions stay on @e2e-dev/web.
  // This attaches to the already-running CDP target and never launches/closes a browser.
  const cdp = await attachReducedMotion(cdpEndpoint!, marker);
  try {
    await cdp.setReducedMotion(true);
    await browser.reload();
    await expect(screen.getByRole('heading', { name: '岗位发现' })).toBeVisible();
    expect(await browser.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    const motion = await browser.evaluate(() => {
      const visible = [...document.querySelectorAll<HTMLElement>('body *')].filter((element) => element.getClientRects().length > 0);
      const offenders = visible.filter((element) => {
        const style = getComputedStyle(element);
        const seconds = (value: string) => value.split(',').map((part) => Number.parseFloat(part) || 0);
        return [...seconds(style.animationDuration), ...seconds(style.transitionDuration)].some((duration) => duration > 0.000011);
      }).slice(0, 10).map((element) => ({ tag: element.tagName, className: element.className, animation: getComputedStyle(element).animationDuration, transition: getComputedStyle(element).transitionDuration }));
      return { offenders, controls: visible.length };
    });
    expect(motion.offenders, 'reduced-motion must suppress CSS animation/transition duration').toEqual([]);
    const explanation = screen.getByRole('button', { name: '说明', exact: true });
    await explanation.focus();
    await explanation.press('Enter');
    await expect(screen.getByText('扫描说明', { exact: true })).toBeVisible();
    await explanation.press('Enter');
    await expect(screen.getByText('扫描说明', { exact: true })).toBeHidden();
    console.log(`A11Y_REDUCED_MOTION ${JSON.stringify({ ...motion, mediaEmulated: true, keyboardUsable: true })}`);
  } finally {
    await cdp.setReducedMotion(initialReduced);
    await cdp.disconnect();
  }
});

// Explicit non-pass records: these require hardware, fixtures, or human review.
test('PG-VIS-004 真实移动软键盘/旋转/安全区: blocked (DEVICE-HARDWARE; not-run)', () => {
  test.skip(true, 'blocked/not-run: viewport emulation cannot verify a real soft keyboard');
});

test('PG-VIS-001/002 人工美术审查: blocked (human review; not-run)', () => {
  test.skip(true, 'blocked/not-run: screenshots/computed styles cannot replace human art review');
});
