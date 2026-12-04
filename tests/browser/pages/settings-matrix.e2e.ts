import { afterEach, describe, test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { App, Screen } from 'e2e';
import { readLatestDownload } from '../helpers/download';

// Sessions pgF0/pgF1R come from pg-f1-fixture.e2e.ts via credentials.user().
// PG-F0 is the mutation sandbox; PG-F1-R is read-only. Business writes are UI-only;
// API calls are authenticated GET read-backs and localStorage reads are independent.
type ProfileSnapshot = {
  data: Record<string, unknown>;
  goals: Record<string, unknown>;
  history: unknown[];
};

async function readProfile(browser: Browser): Promise<ProfileSnapshot> {
  const result = JSON.parse(await browser.evaluate(async () => {
    const response = await fetch('/api/data/profile', { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({
      status: response.status,
      success: body.success,
      data: body.data?.data as Record<string, unknown> | undefined,
      goals: body.data?.goals as Record<string, unknown> | undefined,
      history: body.data?.history as unknown[] | undefined,
    });
  })) as { status: number; success: boolean; data?: Record<string, unknown>; goals?: Record<string, unknown>; history?: unknown[] };
  expect(result.status).toBe(200);
  expect(result.success).toBe(true);
  return { data: result.data ?? {}, goals: result.goals ?? {}, history: result.history ?? [] };
}

async function readOwnerLocal(browser: Browser) {
  return JSON.parse(await browser.evaluate(() => {
    const owner = JSON.parse(localStorage.getItem('zhiyuan:active-owner:v1') || '{}') as { ownerId?: string };
    if (!owner.ownerId) throw new Error('Missing browser owner');
    const prefix = `zhiyuan:owner:${encodeURIComponent(owner.ownerId)}:`;
    const profile = localStorage.getItem(`${prefix}zhiyuan-profile`);
    const news = localStorage.getItem(`${prefix}zhiyuan-news-settings`);
    return JSON.stringify({
      profile: profile ? JSON.parse(profile) as Record<string, unknown> : null,
      news: news ? JSON.parse(news) as { targetCompanies: string[]; refreshInterval: string } : null,
    });
  })) as { profile: Record<string, unknown> | null; news: { targetCompanies: string[]; refreshInterval: string } | null };
}

async function resetProfileViaUi(app: App, screen: Screen, browser: Browser) {
  const current = await readProfile(browser);
  if (Object.keys(current.data).length === 0 && Object.keys(current.goals).length === 0) return;
  await app.open('/profile');
  await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
  await screen.getByRole('button', { name: '重置画像', exact: true }).tap();
  await screen.getByRole('button', { name: '确认重置', exact: true }).tap();
  await expect.poll(async () => {
    const snapshot = await readProfile(browser);
    return { data: Object.keys(snapshot.data).length, goals: Object.keys(snapshot.goals).length };
  }).toEqual({ data: 0, goals: 0 });
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
}

const statusLabels: Record<string, string> = {
  evaluated: '已评估',
  applied: '已投递',
  responded: '已回复',
  interview: '面试中',
  offer: '已获Offer',
  rejected: '已拒绝',
  discarded: '已放弃',
  skip: '跳过',
};

describe('PG-SET mutation matrix (PG-F0)', () => {
  afterEach(async ({ app, screen, browser }) => {
    await resetProfileViaUi(app, screen, browser);
  });

  test('PG-SET-001 基本信息七字段经 UI 保存、刷新、local 与服务器读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const values = {
      姓名: `PG-SET-001-${run}`,
      邮箱: `qa-${run}@example.invalid`,
      电话: `138${String(Date.now()).slice(-8)}`,
      城市: `杭州-${run}`,
      LinkedIn: `https://example.invalid/in/${run}`,
      GitHub: `https://example.invalid/gh/${run}`,
      作品集: `https://example.invalid/portfolio/${run}`,
    };
    await app.open('/settings');
    await expect(screen.getByRole('heading', { name: '个人设置' })).toBeVisible();
    for (const [label, value] of Object.entries(values)) await screen.getByLabel(label, { exact: true }).fill(value);
    const expected = {
      fullName: values.姓名,
      email: values.邮箱,
      phone: values.电话,
      location: values.城市,
      linkedin: values.LinkedIn,
      github: values.GitHub,
      portfolioUrl: values.作品集,
    };
    await expect.poll(async () => (await readProfile(browser)).data).toMatchObject(expected);
    await expect.poll(async () => (await readOwnerLocal(browser)).profile).toMatchObject(expected);
    await browser.reload();
    for (const [label, value] of Object.entries(values)) await expect(screen.getByLabel(label, { exact: true })).toHaveValue(value);
    expect((await readProfile(browser)).data).toMatchObject(expected);
  });

  test('PG-SET-002 职业定位、优势、薪资灵活度与非法区间不落盘', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const headline = `PG-SET-002-headline-${run}`;
    const superpower = `PG-SET-002-superpower-${run}`;
    await app.open('/settings');
    await screen.getByLabel('职业头衔', { exact: true }).fill(headline);
    await screen.getByPlaceholder('添加优势').fill(superpower);
    await screen.getByPlaceholder('添加优势').press('Enter');
    await screen.getByLabel('最低 (K)', { exact: true }).fill('20');
    await screen.getByLabel('最高 (K)', { exact: true }).fill('30');
    await screen.getByRole('button', { name: '不接受低于区间', exact: true }).tap();
    await expect.poll(async () => (await readProfile(browser)).data).toMatchObject({
      headline,
      superpowers: [superpower],
      salaryMinK: 20,
      salaryMaxK: 30,
      salaryFlexibility: 'firm',
    });

    await expect.poll(async () => (await readOwnerLocal(browser)).profile).toMatchObject({ headline, superpowers: [superpower], salaryMinK: 20, salaryMaxK: 30, salaryFlexibility: 'firm' });
    await screen.getByLabel('最低 (K)', { exact: true }).fill('40');
    await expect(screen.getByRole('alert').filter({ hasText: '薪资区间须为非负数' })).toHaveText('薪资区间须为非负数，且最低薪资不能高于最高薪资；无效值未保存。');
    expect((await readProfile(browser)).data).toMatchObject({ salaryMinK: 20, salaryMaxK: 30 });
    await screen.getByLabel('最低 (K)', { exact: true }).fill('20');
    await expect(screen.getByRole('alert').filter({ hasText: '薪资区间' })).toHaveCount(0);
    await browser.reload();
    await expect(screen.getByLabel('职业头衔', { exact: true })).toHaveValue(headline);
    await expect(screen.getByText(superpower, { exact: false })).toBeVisible();
    await expect(screen.getByLabel('最低 (K)', { exact: true })).toHaveValue('20');
    await expect(screen.getByLabel('最高 (K)', { exact: true })).toHaveValue('30');
    expect((await readOwnerLocal(browser)).profile).toMatchObject({ headline, superpowers: [superpower], salaryFlexibility: 'firm' });
  });

  test('PG-SET-003 目标公司去重、删除、刷新频次及服务器 goals 读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const company = `PG-SET-003-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await app.open('/settings');
    const input = screen.getByLabel('目标公司', { exact: true });
    await input.fill(company);
    await input.press('Enter');
    await input.fill(company);
    await input.press('Enter');
    await expect(screen.getByText(company, { exact: true })).toHaveCount(1);
    await screen.getByRole('button', { name: '每 12 小时', exact: true }).tap();
    await expect.poll(async () => (await readProfile(browser)).goals).toMatchObject({
      target_companies: [company],
      news_refresh_interval: '12h',
    });
    await expect.poll(async () => (await readOwnerLocal(browser)).news).toEqual({ targetCompanies: [company], refreshInterval: '12h' });
    await browser.reload();
    await expect(screen.getByText(company, { exact: true })).toHaveCount(1);
    expect((await readProfile(browser)).goals).toMatchObject({ target_companies: [company], news_refresh_interval: '12h' });

    const chip = browser.locator(`xpath=//span[normalize-space(.)="${company}"]`);
    await expect(chip).toHaveCount(1);
    await chip.getByRole('button').tap();
    await expect(screen.getByText(company, { exact: true })).toHaveCount(0);
    await expect.poll(async () => (await readProfile(browser)).goals.target_companies).toEqual([]);
  });

  test('PG-SET-007 清除本地数据取消/确认且服务器资料保留', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const marker = `PG-SET-007-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await app.open('/settings');
    await screen.getByLabel('姓名', { exact: true }).fill(marker);
    await expect.poll(async () => (await readProfile(browser)).data.fullName).toBe(marker);

    let unregister = await browser.onDialog('dismiss');
    await screen.getByRole('button', { name: '清除本地数据', exact: true }).tap();
    await unregister();
    await expect(screen.getByLabel('姓名', { exact: true })).toHaveValue(marker);
    expect((await readProfile(browser)).data.fullName).toBe(marker);

    unregister = await browser.onDialog('accept');
    await screen.getByRole('button', { name: '清除本地数据', exact: true }).tap();
    await unregister();
    await expect(screen.getByText('当前账号的本地资料已清除，云端资料保持不变。', { exact: true })).toBeVisible();
    await expect(screen.getByLabel('姓名', { exact: true })).toHaveValue('');
    expect((await readProfile(browser)).data.fullName).toBe(marker);
  });
});

test('PG-SET-004 PG-F1-R 导出全部投递与服务器 16 条独立集合一致', { session: 'pgF1R' }, async ({ app, screen, browser }) => {
  await app.open('/settings');
  const applications = await browser.evaluate(async () => {
    const response = await fetch('/api/data/applications', { cache: 'no-store' });
    const body = await response.json();
    return { status: response.status, data: body.data as Array<{ company: string; role: string; status: string }> };
  });
  expect(applications.status).toBe(200);
  expect(applications.data).toHaveLength(16);
  const download = await browser.waitForDownload(() => screen.getByRole('button', { name: '导出数据', exact: true }).tap());
  expect(download.suggestedFilename).toBe('applications.md');
  const markdown = (await readLatestDownload(download.suggestedFilename)).content.toString('utf8');
  const rows = markdown.split('\n').filter((line) => /^\| \d+ \|/.test(line));
  expect(rows).toHaveLength(applications.data.length);
  for (const application of applications.data) {
    expect(markdown).toContain(`| ${application.company} | ${application.role} |`);
    expect(markdown).toContain(`| ${statusLabels[application.status]} |`);
  }
});

test('PG-SET-009/change-password-entry 设置页进入真实改密认证链', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  await app.open('/settings');
  await screen.getByRole('button', { name: '修改密码', exact: true }).tap();
  await expect(browser).toHaveURL('/change-password');
  await expect(screen.getByRole('heading', { name: '设置新密码' })).toBeVisible();
  await expect(screen.getByLabel('当前或临时密码', { exact: true })).toBeVisible();
  await expect(screen.getByLabel('新密码', { exact: true })).toBeVisible();
  await expect(screen.getByLabel('确认新密码', { exact: true })).toBeVisible();
});

for (const [id, reason] of [
  ['PG-SET-002/url-and-length', '当前 UI 未实现非法 URL/超长值校验，属实现缺口，不能降低预期记为通过'],
  ['PG-SET-003/server-save-failure', '服务器保存故障须独立 FAULT 批次，禁止 mock'],
  ['PG-SET-005/markdown-import', '缺少正常/重复/同公司不同角色/坏格式/非 MD 的真实文件 fixture'],
  ['PG-SET-006/cli-import', '缺少有/无/已存在/部分坏记录的 CLI fixture 与既有 profile 样本'],
  ['PG-SET-008/a-b-isolation', '缺少 PG-F2 A/B 资料、导出/PDF/面试故事文件 fixture'],
  ['PG-SET-009/storage-faults', 'local JSON 损坏、storage 禁用/满、IndexedDB 失败须 FAULT/DEVICE 独立批次'],
] as const) {
  test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
}
