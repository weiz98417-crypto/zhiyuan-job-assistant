import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test.setup('authenticate PG-F1-R for navigation', { sessions: ['pgF1RNav'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1RNav');
});

test('PG-NAV-003 命令面板搜索、键盘导航与空态', { session: 'pgF1RNav' }, async ({ app, screen, browser }) => {
  await app.open('/agent');
  await expect(screen.getByRole('button', { name: '⌘K 唤起命令面板' })).toBeVisible();
  await browser.keyboard.press('Control+K');
  const palette = screen.getByRole('dialog', { name: '命令面板' });
  await expect(palette).toBeVisible();
  const search = palette.getByLabel('搜索工作台、对话或操作');
  await search.fill('数据分析');
  await search.press('Enter');
  await expect(browser).toHaveURL('/analytics');

  await browser.keyboard.press('Control+K');
  await palette.getByLabel('搜索工作台、对话或操作').fill('不存在的命令');
  await expect(palette.getByText('没有匹配的命令', { exact: true })).toBeVisible();
  await browser.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});

test('PG-NAV-004 移动菜单可达底部 tab 外页面', { session: 'pgF1RNav' }, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open('/');
  await expect(screen.getByRole('navigation', { name: '快捷导航' })).toBeVisible();
  await screen.getByRole('button', { name: '打开菜单' }).tap();
  const menu = screen.getByRole('dialog', { name: '导航与旅程' });
  await expect(menu).toBeVisible();
  await menu.getByRole('link', { name: 'Offer 评估' }).tap();
  await expect(browser).toHaveURL('/compare');
  await expect(menu).toBeHidden();
});

test('PG-NAV-005 移动主题切换跨刷新持久', { session: 'pgF1RNav' }, async ({ app, screen, browser }) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open('/');
  await screen.getByRole('button', { name: '打开菜单' }).tap();
  const menu = screen.getByRole('dialog', { name: '导航与旅程' });
  await menu.getByRole('button', { name: '深色', exact: true }).tap();
  await browser.keyboard.press('Escape');
  await browser.reload();
  await screen.getByRole('button', { name: '打开菜单' }).tap();
  await expect(menu.getByRole('button', { name: '浅色', exact: true })).toBeVisible();
});

test('PG-NAV-006 Agent 滚动锁离开后释放', { session: 'pgF1RNav' }, async ({ app, browser }) => {
  await app.open('/agent');
  await expect.poll(async () => browser.evaluate(() => ({
    body: document.body.style.overflow,
    root: document.documentElement.style.overflow,
    marker: document.documentElement.dataset.workbenchScrollLock ?? '',
  }))).toEqual({ body: 'hidden', root: 'hidden', marker: 'agent' });
  await app.open('/tracker');
  await expect.poll(async () => browser.evaluate(() => ({
    body: document.body.style.overflow,
    root: document.documentElement.style.overflow,
    marker: document.documentElement.dataset.workbenchScrollLock ?? '',
  }))).toEqual({ body: '', root: '', marker: '' });
});
