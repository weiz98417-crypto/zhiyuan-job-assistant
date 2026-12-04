import { afterEach, describe, test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { App, Screen } from 'e2e';
import { readLatestDownload } from '../helpers/download';

// Sessions pgF0/pgF1R come from pg-f1-fixture.e2e.ts via credentials.user().
// Business writes use PG-F0 through visible controls; the API is GET-only evidence.
// The mutation suite resets the server profile through the UI after each test.
type ProfileSnapshot = {
  data: Record<string, unknown>;
  goals: Record<string, unknown>;
  history: Array<{ timestamp: string; event: string; changes: string[] }>;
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
      history: body.data?.history as ProfileSnapshot['history'] | undefined,
    });
  })) as { status: number; success: boolean; data?: Record<string, unknown>; goals?: Record<string, unknown>; history?: ProfileSnapshot['history'] };
  expect(result.status).toBe(200);
  expect(result.success).toBe(true);
  return { data: result.data ?? {}, goals: result.goals ?? {}, history: result.history ?? [] };
}

async function seedProfile(app: App, screen: Screen, browser: Browser, marker: string) {
  await app.open('/settings');
  await expect(screen.getByRole('heading', { name: '个人设置' })).toBeVisible();
  await screen.getByLabel('姓名', { exact: true }).fill(marker);
  await expect.poll(async () => (await readProfile(browser)).data.fullName).toBe(marker);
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
  // The current reset handler briefly installs a raw row shape; reload proves the
  // authoritative empty profile rather than accepting a transient render crash.
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
}

async function saveSingleGoal(browser: Browser, screen: Screen, role: string) {
  await browser.locator('button[title="编辑目标"]').tap();
  const dialog = screen.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '编辑求职目标' })).toBeVisible();
  await dialog.getByPlaceholder('岗位名称，如：AI产品经理').fill(role);
  await dialog.getByRole('combobox').selectOption({ label: '高级' });
  await dialog.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await readProfile(browser)).goals.targetRoles).toEqual([{ role, level: '高级' }]);
}

test.beforeEach(async ({ app }) => {
  await app.open('/profile');
});

test('PG-PROFILE-001/empty-fields PG-F0 空目标/技能/历史可读且服务器同步一致', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const before = await readProfile(browser);
  await app.open('/profile');
  await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
  await expect(screen.getByText('还未设定求职目标方向', { exact: true })).toBeVisible();
  await expect(screen.getByText('尚未识别到技能信息', { exact: true })).toBeVisible();
  await expect(screen.getByText('去 Agent 对话中聊聊你的技能', { exact: true })).toBeVisible();
  await expect(screen.getByText('偏好数据将从 JD 评估中逐步积累', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '从服务器同步', exact: true }).tap();
  await expect(screen.getByText('画像已从服务器同步', { exact: true })).toBeVisible();
  expect(await readProfile(browser)).toEqual(before);
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
});

describe('PG-PROFILE mutation matrix (PG-F0)', () => {
  afterEach(async ({ app, screen, browser }) => {
    await resetProfileViaUi(app, screen, browser);
  });

  test('PG-PROFILE-007/reset-render 重置成功后空态立即可见且无运行时异常', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    await browser.addInitScript(() => {
      const scope = window as typeof window & { __profileResetErrors?: string[] };
      scope.__profileResetErrors = [];
      window.addEventListener('error', (event) => scope.__profileResetErrors?.push(event.message));
      window.addEventListener('unhandledrejection', (event) => scope.__profileResetErrors?.push(String(event.reason)));
    });
    await seedProfile(app, screen, browser, `PG-PROFILE-reset-${Date.now()}`);
    await app.open('/profile');
    await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
    await screen.getByRole('button', { name: '重置画像', exact: true }).tap();
    await screen.getByRole('button', { name: '确认重置', exact: true }).tap();
    await expect(screen.getByText('还未设定求职目标方向', { exact: true })).toBeVisible();
    await expect.poll(async () => (await readProfile(browser)).goals).toEqual({});
    expect(await browser.evaluate(() => (window as typeof window & { __profileResetErrors?: string[] }).__profileResetErrors ?? [])).toEqual([]);
  });

  test('PG-PROFILE-002 目标增删校验、有效保存、取消与刷新读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const role = `PG-PROFILE-002-${run}`;
    const secondRole = `${role}-second`;
    const dealBreaker = '不接受固定 996';
    await seedProfile(app, screen, browser, `PG-PROFILE-002-${run}`);
    const before = await readProfile(browser);
    await app.open('/profile');
    await browser.locator('button[title="编辑目标"]').tap();
    let dialog = screen.getByRole('dialog');
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog.getByText('请至少填写一个目标岗位', { exact: true })).toBeVisible();
    expect((await readProfile(browser)).goals).toEqual(before.goals);

    await dialog.getByPlaceholder('岗位名称，如：AI产品经理').fill(role);
    await dialog.getByPlaceholder('最低').fill('30');
    await dialog.getByPlaceholder('最高').fill('20');
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog.getByText('最低薪资不能高于最高薪资', { exact: true })).toBeVisible();
    expect((await readProfile(browser)).goals).toEqual(before.goals);

    await dialog.getByRole('combobox').selectOption({ label: '高级' });
    await dialog.getByPlaceholder('最低').fill('20');
    await dialog.getByPlaceholder('最高').fill('30');
    await dialog.getByRole('button', { name: '添加岗位', exact: true }).tap();
    await dialog.getByPlaceholder('岗位名称，如：AI产品经理').nth(1).fill(secondRole);
    await dialog.getByRole('combobox').nth(1).selectOption({ label: '中级' });
    await dialog.getByRole('button', { name: '添加底线条件', exact: true }).tap();
    await dialog.getByPlaceholder('例如：五险一金全额、不加班').fill(dealBreaker);
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await readProfile(browser)).goals.targetRoles).toEqual([
      { role, level: '高级' },
      { role: secondRole, level: '中级' },
    ]);
    let saved = await readProfile(browser);
    expect(saved.goals.salaryRange).toEqual({ min: 20, max: 30 });
    expect(saved.goals.dealBreakers).toContain(dealBreaker);
    expect(saved.goals.source).toBe('manual');
    await expect(screen.getByText(`${role} (高级)`, { exact: true })).toBeVisible();
    await expect(screen.getByText(`${secondRole} (中级)`, { exact: true })).toBeVisible();

    await browser.reload();
    await expect(screen.getByRole('heading', { name: '求职画像' })).toBeVisible();
    expect((await readProfile(browser)).goals).toEqual(saved.goals);
    await browser.locator('button[title="编辑目标"]').tap();
    dialog = screen.getByRole('dialog');
    const goalRows = browser.locator('[role="dialog"] div.flex.gap-2.mb-2');
    await expect(goalRows).toHaveCount(3);
    await goalRows.nth(1).getByRole('button').tap();
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await readProfile(browser)).goals.targetRoles).toEqual([{ role, level: '高级' }]);
    saved = await readProfile(browser);

    await browser.locator('button[title="编辑目标"]').tap();
    dialog = screen.getByRole('dialog');
    await dialog.getByPlaceholder('岗位名称，如：AI产品经理').first().fill(`${role}-discarded`);
    await dialog.getByRole('button', { name: '取消', exact: true }).tap();
    expect((await readProfile(browser)).goals).toEqual(saved.goals);
  });

  test('PG-PROFILE-003 技能 0/50/100、删除取消/确认与至少保留一项', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const names = [`PG-PROFILE-003-zero-${run}`, `PG-PROFILE-003-mid-${run}`, `PG-PROFILE-003-full-${run}`];
    await seedProfile(app, screen, browser, `PG-PROFILE-003-${run}`);
    await app.open('/profile');
    await browser.locator('button[title="编辑技能"]').tap();
    let dialog = screen.getByRole('dialog');
    for (let index = 0; index < names.length; index += 1) {
      await dialog.getByRole('button', { name: '添加技能', exact: true }).tap();
      await dialog.getByLabel(`技能名称 ${index + 1}`, { exact: true }).fill(names[index]);
    }
    await dialog.getByRole('slider', { name: `${names[0]} 熟练度` }).press('Home');
    await expect(dialog.getByRole('slider', { name: `${names[1]} 熟练度` })).toHaveValue('50');
    await dialog.getByRole('slider', { name: `${names[2]} 熟练度` }).press('End');
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await readProfile(browser)).data.skills).toEqual([
      { name: names[0], proficiency: 0, evidence: [], source: 'manual' },
      { name: names[1], proficiency: 50, evidence: [], source: 'manual' },
      { name: names[2], proficiency: 100, evidence: [], source: 'manual' },
    ]);
    await browser.reload();
    for (const name of names) await expect(screen.getByText(name, { exact: true })).toBeVisible();

    await browser.locator('button[title="编辑技能"]').tap();
    dialog = screen.getByRole('dialog');
    await dialog.getByRole('button', { name: `删除技能 ${names[0]}`, exact: true }).tap();
    await dialog.getByRole('button', { name: '取消', exact: true }).first().tap();
    await expect(dialog.getByLabel(`技能名称 1`, { exact: true })).toHaveValue(names[0]);
    await dialog.getByRole('button', { name: `删除技能 ${names[0]}`, exact: true }).tap();
    await dialog.getByRole('button', { name: '确认删除', exact: true }).tap();
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => ((await readProfile(browser)).data.skills as Array<{ name: string }>).map((skill) => skill.name)).toEqual(names.slice(1));

    await browser.locator('button[title="编辑技能"]').tap();
    dialog = screen.getByRole('dialog');
    for (const name of names.slice(1)) {
      await dialog.getByRole('button', { name: `删除技能 ${name}`, exact: true }).tap();
      await dialog.getByRole('button', { name: '确认删除', exact: true }).tap();
    }
    const beforeInvalidSave = await readProfile(browser);
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog.getByRole('alert')).toHaveText('请至少保留一项技能');
    expect(await readProfile(browser)).toEqual(beforeInvalidSave);
    await dialog.getByRole('button', { name: '取消', exact: true }).last().tap();
  });

  test('PG-PROFILE-006/007 历史还原限制、JSON 导出、重置取消/确认与重载', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const role = `PG-PROFILE-007-${run}`;
    await seedProfile(app, screen, browser, `PG-PROFILE-007-${run}`);
    await app.open('/profile');
    await saveSingleGoal(browser, screen, role);
    await expect(screen.getByText(`${role} (高级)`, { exact: true })).toBeVisible();
    const beforeExport = await readProfile(browser);
    const download = await browser.waitForDownload(() => screen.getByRole('button', { name: '导出画像 JSON', exact: true }).tap());
    expect(download.suggestedFilename).toMatch(/^zhiyuan-profile-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse((await readLatestDownload(download.suggestedFilename)).content.toString('utf8')) as { goals: { targetRoles: Array<{ role: string; level: string }> } };
    expect(exported.goals.targetRoles).toEqual([{ role, level: '高级' }]);
    expect(exported.goals).toEqual(beforeExport.goals);

    await screen.getByRole('button', { name: '重置画像', exact: true }).tap();
    await screen.getByRole('button', { name: '取消', exact: true }).tap();
    expect((await readProfile(browser)).goals).toEqual(beforeExport.goals);
    await screen.getByRole('button', { name: '重置画像', exact: true }).tap();
    await screen.getByRole('button', { name: '确认重置', exact: true }).tap();
    await expect.poll(async () => {
      const snapshot = await readProfile(browser);
      return { data: Object.keys(snapshot.data).length, goals: Object.keys(snapshot.goals).length };
    }).toEqual({ data: 0, goals: 0 });
    await browser.reload();
    await expect(screen.getByText('还未设定求职目标方向', { exact: true })).toBeVisible();
    await expect(screen.getByText('画像已重置', { exact: true }).first()).toBeVisible();
    await screen.getByText('画像已重置', { exact: true }).first().tap();
    const historyDialog = screen.getByRole('dialog');
    await expect(historyDialog.getByRole('heading', { name: '变更详情' })).toBeVisible();
    await historyDialog.getByRole('button', { name: '还原到此版本', exact: true }).tap();
    await historyDialog.getByRole('button', { name: '确认还原', exact: true }).tap();
    await expect(screen.getByText('画像已刷新（还原功能需要历史快照支持）', { exact: true })).toBeVisible();
    const afterRestore = await readProfile(browser);
    expect(afterRestore.data).toEqual({});
    expect(afterRestore.goals).toEqual({});
    expect(afterRestore.history.some((entry) => entry.event === '画像已重置')).toBe(true);
  });

  test('PG-PROFILE-008/settings-profile-cv 职业目标跨页权威读回一致', { session: 'pgF0' }, async ({ app, screen, browser }) => {
    const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const firstRole = `PG-PROFILE-008-first-${run}`;
    const secondRole = `PG-PROFILE-008-second-${run}`;
    await seedProfile(app, screen, browser, `PG-PROFILE-008-${run}`);
    await app.open('/profile');
    await saveSingleGoal(browser, screen, firstRole);
    await app.open('/cv');
    const direction = screen.getByRole('combobox').first();
    await expect(direction.getByRole('option', { name: firstRole, exact: true })).toBeAttached();
    await direction.selectOption({ label: firstRole });
    await expect(screen.getByText(`→ 使用「${firstRole}」写作模版`, { exact: true })).toBeVisible();

    await app.open('/profile');
    await saveSingleGoal(browser, screen, secondRole);
    await app.open('/cv');
    const refreshed = screen.getByRole('combobox').first();
    await expect(refreshed.getByRole('option', { name: secondRole, exact: true })).toBeAttached();
    await expect(refreshed.getByRole('option', { name: firstRole, exact: true })).toHaveCount(0);
    expect((await readProfile(browser)).goals.targetRoles).toEqual([{ role: secondRole, level: '高级' }]);
  });
});

for (const [id, reason] of [
  ['PG-PROFILE-001/server-failure', '服务器失败须独立 FAULT 批次，禁止 mock 响应'],
  ['PG-PROFILE-003/evidence', '当前 EditSkillsDialog 没有 evidence 输入，缺该 UI 能力'],
  ['PG-PROFILE-004/candidates', '缺少带证据/重复/无证据 skill_claim candidate fixture'],
  ['PG-PROFILE-005/manual-lock-agent', '手动锁定后 Agent 更新与解锁更新必须 LIVE，当前未执行'],
  ['PG-PROFILE-006/nonzero-charts', '缺少完整技能/偏好/市场匹配历史 fixture；零字段分支已在 PG-PROFILE-001 覆盖'],
  ['PG-PROFILE-007/reset-500', '重置 500 与恢复须独立 FAULT 批次，禁止 mock'],
  ['PG-PROFILE-008/agent-read', 'Agent 查询画像必须 LIVE，当前只完成 settings/profile/CV 真实跨页读回'],
] as const) {
  test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
}
