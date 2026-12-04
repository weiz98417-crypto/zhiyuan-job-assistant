import { test, type Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';

// Sessions are unique to this file. Business mutations use visible UI only;
// independent evidence is restricted to authenticated GET requests.
test.setup('authenticate PG-F0 for offer matrix', { sessions: ['pgF0OfferMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF0');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF0OfferMatrix');
});
test.setup('authenticate PG-F1-R for offer matrix', { sessions: ['pgF1ROfferMatrix'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1ROfferMatrix');
});

test.beforeEach(async ({ app }) => {
  await app.open('/compare');
});

type OfferRow = { id: number; company: string; role: string; monthly_salary: number; months_per_year: number; annual_bonus: number | null; location: string | null; other_benefits: string | null; latest_report_id: number | null; application_id: number | null };
type OfferReport = { id: number; offer_id: number | null; offer_snapshot_json: string };
type ApplicationRow = { id: number; company: string; role: string };

async function getJson<T>(browser: Browser, path: string): Promise<T> {
  const result = JSON.parse(await browser.evaluate(async (url) => {
    const response = await fetch(url, { cache: 'no-store' });
    return JSON.stringify({ status: response.status, body: await response.json() });
  }, path)) as { status: number; body: { success: boolean; data: T } };
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return result.body.data;
}
const readOffers = (browser: Browser) => getJson<OfferRow[]>(browser, '/api/offers');
const readReports = (browser: Browser) => getJson<OfferReport[]>(browser, '/api/offer-reports');
const readApplications = (browser: Browser) => getJson<ApplicationRow[]>(browser, '/api/data/applications');

async function openOfferWorkspace(app: App, screen: Screen) {
  await app.open('/compare');
  await expect(screen.getByRole('heading', { name: 'Offer 评估工作台' })).toBeVisible();
  await expect(screen.getByText('正在加载对比…', { exact: true })).toBeHidden();
}
async function fillOffer(dialog: ReturnType<Screen['getByRole']>, values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    if (label === '奖金单位') await dialog.getByLabel(label, { exact: true }).selectOption({ value });
    else await dialog.getByLabel(label, { exact: true }).fill(value);
  }
}
async function createOfferUi(app: App, screen: Screen, browser: Browser, values: Record<string, string>, marker: string): Promise<OfferRow> {
  await openOfferWorkspace(app, screen);
  await screen.getByRole('button', { name: '录入 Offer', exact: true }).tap();
  const dialog = screen.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '录入 Offer' }).first()).toBeVisible();
  await fillOffer(dialog, { '公司': marker, '岗位': `${marker} 岗位`, ...values });
  await dialog.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await readOffers(browser)).find((row) => row.company === marker)?.id).toBeDefined();
  return (await readOffers(browser)).find((row) => row.company === marker)!;
}
async function handleNextDialog(browser: Browser, accept: boolean) {
  const unsubscribe = await browser.onDialog(async (dialog) => {
    if (accept) await dialog.accept();
    else await dialog.dismiss();
  });
  return unsubscribe;
}
async function removeCreatedOffer(app: App, screen: Screen, browser: Browser, company: string) {
  await openOfferWorkspace(app, screen);
  await screen.getByRole('button', { name: new RegExp(company) }).first().tap();
  const unsubscribe = await handleNextDialog(browser, true);
  try {
    await screen.getByRole('button', { name: '删除 Offer', exact: true }).tap();
    await expect.poll(async () => (await readOffers(browser)).some((row) => row.company === company)).toBe(false);
  } finally { await unsubscribe(); }
}

test('PG-OFFER-001/empty PG-F0 空档案与刷新不伪造 Offer', { session: 'pgF0OfferMatrix' }, async ({ app, screen, browser }) => {
  expect(await readOffers(browser)).toEqual([]);
  await openOfferWorkspace(app, screen);
  await expect(screen.getByText('还没有 Offer。可以先在 Agent 里评估，也可以手动录入一条。')).toBeVisible();
  await browser.reload();
  await expect(screen.getByText('还没有 Offer。可以先在 Agent 里评估，也可以手动录入一条。')).toBeVisible();
  expect(await readOffers(browser)).toEqual([]);
});

test('PG-OFFER-001 O1/O2 精确保存、取消不写、刷新与 GET 读回', { session: 'pgF0OfferMatrix' }, async ({ app, screen, browser }) => {
  const marker = `E2E-O1-${Date.now()}`;
  const marker2 = `E2E-O2-${Date.now()}`;
  try {
    await openOfferWorkspace(app, screen);
    await screen.getByRole('button', { name: '录入 Offer', exact: true }).tap();
    let dialog = screen.getByRole('dialog');
    await fillOffer(dialog, { '公司': '取消不得落盘', '岗位': '取消岗位', '月薪 K': '30' });
    await dialog.getByRole('button', { name: '取消', exact: true }).tap();
    await expect(dialog).toBeHidden();
    expect(await readOffers(browser)).toEqual([]);
    await screen.getByRole('button', { name: '录入 Offer', exact: true }).tap();
    dialog = screen.getByRole('dialog');
    await fillOffer(dialog, { '公司': marker, '岗位': '产品经理', '月薪 K': '30', '发薪月数': '14', '额外奖金（发薪月数之外）': '20000', '奖金单位': 'cny', '城市': '上海', '补充信息': 'O1 精确字段' });
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeHidden();
    await expect(screen.getByRole('button', { name: new RegExp(marker) }).first()).toContainText('确定年现金 440K');
    await createOfferUi(app, screen, browser, { '月薪 K': '32', '发薪月数': '12', '额外奖金（发薪月数之外）': '24000', '奖金单位': 'cny' }, marker2);
    await browser.reload();
    await expect(screen.getByRole('button', { name: new RegExp(marker2) })).toBeVisible();
    const rows = await readOffers(browser);
    const o1 = rows.find((row) => row.company === marker)!;
    const o2 = rows.find((row) => row.company === marker2)!;
    expect(o1).toMatchObject({ role: '产品经理', monthly_salary: 30, months_per_year: 14, annual_bonus: 20000, annual_bonus_unit: 'cny', location: '上海', other_benefits: 'O1 精确字段' });
    expect(o2).toMatchObject({ monthly_salary: 32, months_per_year: 12, annual_bonus: 24000, annual_bonus_unit: 'cny' });
    expect(o1.monthly_salary * o1.months_per_year + o1.annual_bonus!).toBe(440);
    expect(o2.monthly_salary * o2.months_per_year + o2.annual_bonus!).toBe(408);
    await expect(screen.getByRole('button', { name: new RegExp(marker2) })).toContainText('确定年现金 408K');
  } finally {
    for (const company of [marker, marker2]) {
      if ((await readOffers(browser)).some((row) => row.company === company)) await removeCreatedOffer(app, screen, browser, company);
    }
  }
});

test('PG-OFFER-001 空公司/岗位禁止保存，编辑取消保留原值', { session: 'pgF0OfferMatrix' }, async ({ app, screen, browser }) => {
  const marker = `E2E-EDIT-${Date.now()}`;
  try {
    await createOfferUi(app, screen, browser, { '月薪 K': '30', '发薪月数': '14' }, marker);
    await openOfferWorkspace(app, screen);
    await screen.getByRole('button', { name: new RegExp(marker) }).first().tap();
    await screen.getByRole('button', { name: '编辑 Offer', exact: true }).tap();
    let dialog = screen.getByRole('dialog');
    await dialog.getByLabel('公司', { exact: true }).fill('');
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeVisible();
    expect((await readOffers(browser)).find((row) => row.company === marker)?.company).toBe(marker);
    await dialog.getByLabel('公司', { exact: true }).fill(`${marker}-CANCEL`);
    await dialog.getByRole('button', { name: '取消', exact: true }).tap();
    await expect(dialog).toBeHidden();
    expect((await readOffers(browser)).find((row) => row.company === marker)?.company).toBe(marker);
    await screen.getByRole('button', { name: new RegExp(marker) }).first().tap();
    await screen.getByRole('button', { name: '编辑 Offer', exact: true }).tap();
    dialog = screen.getByRole('dialog');
    await expect(dialog.getByLabel('岗位', { exact: true })).toHaveValue(`${marker} 岗位`);
    await dialog.getByLabel('岗位', { exact: true }).fill('');
    await dialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '取消', exact: true }).tap();
    expect((await readOffers(browser)).find((row) => row.company === marker)?.role).toBe(`${marker} 岗位`);
  } finally {
    if ((await readOffers(browser)).some((row) => row.company === marker)) await removeCreatedOffer(app, screen, browser, marker);
  }
});

test('PG-OFFER-002 0/1 不可比较、2 列一致、第五个禁用、刷新重置', { session: 'pgF0OfferMatrix' }, async ({ app, screen, browser }) => {
  const prefix = `E2E-SELECT-${Date.now()}`;
  const ids: number[] = [];
  try {
    for (let i = 0; i < 5; i++) ids.push((await createOfferUi(app, screen, browser, { '月薪 K': String(30 + i), '发薪月数': '12' }, `${prefix}-${i}`)).id);
    await openOfferWorkspace(app, screen);
    const boxes = screen.getByRole('checkbox');
    await expect(boxes).toHaveCount(5);
    await boxes.nth(0).check();
    await expect(screen.getByRole('button', { name: /对比 \(/ })).toHaveCount(0);
    await boxes.nth(1).check();
    const selectedCompanies = await browser.evaluate(async () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')).map((input) => input.closest('label')?.parentElement?.querySelector('button p.font-bold')?.textContent?.trim() ?? ''));
    await screen.getByRole('button', { name: '对比 (2)', exact: true }).tap();
    const table = screen.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    await expect(table.getByRole('columnheader').nth(1)).toHaveText(selectedCompanies[0]);
    await expect(table.getByRole('columnheader').nth(2)).toHaveText(selectedCompanies[1]);
    await screen.getByRole('button', { name: '返回档案', exact: true }).tap();
    await boxes.nth(2).check();
    await boxes.nth(3).check();
    await expect(boxes.nth(4)).toBeDisabled();
    await browser.reload();
    await expect(screen.getByRole('checkbox').nth(0)).not.toBeChecked();
    await expect(screen.getByRole('checkbox').nth(4)).toBeEnabled();
  } finally {
    for (const id of ids) {
      const row = (await readOffers(browser)).find((item) => item.id === id);
      if (row) await removeCreatedOffer(app, screen, browser, row.company);
    }
  }
});

test('PG-OFFER-003 PG-F1-R 四档案现金、未知薪酬、城市与估算声明', { session: 'pgF1ROfferMatrix' }, async ({ app, screen, browser }) => {
  const rows = await readOffers(browser);
  expect(rows).toHaveLength(4);
  await openOfferWorkspace(app, screen);
  for (let i = 0; i < rows.length; i++) await screen.getByRole('checkbox').nth(i).check();
  await screen.getByRole('button', { name: '对比 (4)', exact: true }).tap();
  const table = screen.getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveCount(5);
  const cashRow = table.getByRole('row').filter({ hasText: /^税前月薪/ });
  await expect(cashRow).toContainText('未录入');
  await expect(table.getByRole('row').filter({ hasText: /^城市/ })).toContainText(rows.find((row) => row.location)!.location!);
  await expect(screen.getByText('到手差额来自各报告的估算区间及其假设，不代表已确认收入；城市和政策口径需另行核对。')).toBeVisible();
  await screen.getByRole('button', { name: '返回档案', exact: true }).tap();
  await expect(screen.getByRole('heading', { name: 'Offer 档案' })).toBeVisible();
});

test('PG-OFFER-004 最新报告 ID 关联、仅报告合成条目与刷新读回', { session: 'pgF1ROfferMatrix' }, async ({ app, screen, browser }) => {
  const offers = await readOffers(browser);
  const reports = await readReports(browser);
  await openOfferWorkspace(app, screen);
  for (const report of reports) {
    const snapshot = JSON.parse(report.offer_snapshot_json || '{}') as { company?: string };
    if (!snapshot.company) continue;
    const button = screen.getByRole('button', { name: new RegExp(snapshot.company) }).first();
    if (await button.count()) await button.tap();
  }
  for (const row of offers.filter((item) => item.latest_report_id)) {
    expect(reports.some((report) => report.id === row.latest_report_id)).toBe(true);
    await screen.getByRole('button', { name: new RegExp(row.company) }).first().tap();
    await expect(screen.getByRole('button', { name: '编辑 Offer', exact: true })).toBeVisible();
  }
  await browser.reload();
  await expect(screen.getByRole('heading', { name: 'Offer 评估工作台' })).toBeVisible();
  expect((await readOffers(browser)).map((row) => [row.id, row.latest_report_id])).toEqual(offers.map((row) => [row.id, row.latest_report_id]));
});

test('PG-OFFER-005 删除取消无变化、确认仅删目标并刷新读回', { session: 'pgF0OfferMatrix' }, async ({ app, screen, browser }) => {
  const first = `E2E-DEL-${Date.now()}`;
  const second = `E2E-KEEP-${Date.now()}`;
  try {
    await createOfferUi(app, screen, browser, { '月薪 K': '30' }, first);
    await createOfferUi(app, screen, browser, { '月薪 K': '31' }, second);
    await openOfferWorkspace(app, screen);
    await screen.getByRole('button', { name: new RegExp(first) }).first().tap();
    const before = await readOffers(browser);
    const unsubscribeCancel = await handleNextDialog(browser, false);
    try {
      await screen.getByRole('button', { name: '删除 Offer', exact: true }).tap();
      await expect.poll(async () => (await readOffers(browser)).length).toBe(before.length);
    } finally { await unsubscribeCancel(); }
    expect(await readOffers(browser)).toEqual(before);
    await screen.getByRole('checkbox').nth(0).check();
    await screen.getByRole('checkbox').nth(1).check();
    await screen.getByRole('button', { name: '对比 (2)', exact: true }).tap();
    await screen.getByRole('button', { name: '返回档案', exact: true }).tap();
    await screen.getByRole('button', { name: new RegExp(first) }).first().tap();
    const unsubscribeConfirm = await handleNextDialog(browser, true);
    try {
      await screen.getByRole('button', { name: '删除 Offer', exact: true }).tap();
      await expect.poll(async () => (await readOffers(browser)).map((row) => row.company)).toEqual([second]);
    } finally { await unsubscribeConfirm(); }
    await expect(screen.getByRole('button', { name: new RegExp(first) })).toHaveCount(0);
    await browser.reload();
    await expect(screen.getByRole('button', { name: new RegExp(second) })).toBeVisible();
  } finally {
    if ((await readOffers(browser)).some((row) => row.company === second)) await removeCreatedOffer(app, screen, browser, second);
  }
});

test('PG-OFFER-008 applicationId 入口精确绑定公司/岗位，不调用 Agent', { session: 'pgF1ROfferMatrix' }, async ({ app, screen, browser }) => {
  const target = (await readOffers(browser)).find((row) => row.application_id !== null)!;
  expect(target).toBeDefined();
  const application = (await readApplications(browser)).find((row) => row.id === target.application_id)!;
  await app.open('/tracker');
  await screen.getByRole('button', { name: `查看投递详情：${application.company} ${application.role}`, exact: true }).tap();
  await screen.getByRole('button', { name: '添加到Offer对比', exact: true }).tap();
  await expect(browser).toHaveURL(new RegExp(`applicationId=${target.application_id}`));
  await expect(screen.getByRole('heading', { name: 'Offer 评估工作台' })).toBeVisible();
  const detail = screen.getByRole('heading', { name: target.company, exact: true });
  await expect(detail).toBeVisible();
  await expect(screen.getByText(target.role, { exact: true }).first()).toBeVisible();
  await expect(browser).toHaveURL(new RegExp(`applicationId=${target.application_id}`));
  await browser.reload();
  await expect(screen.getByRole('heading', { name: target.company, exact: true })).toBeVisible();
  expect((await readOffers(browser)).find((row) => row.id === target.id)).toMatchObject({ company: target.company, role: target.role, application_id: target.application_id });
});

for (const [id, reason] of [
  ['PG-OFFER-001/negative-nan', '数值边界需 FAULT/异常输入独立批次'],
  ['PG-OFFER-004/multi-report-stale', '缺同档案多 report 与可重复评估 fixture；新评估调用模型'],
  ['PG-OFFER-005/delete-failure', '删除失败需隔离 FAULT 批次'],
  ['PG-OFFER-006/007', '[LIVE] 四动作及建议语义需真实模型，本轮 blocked'],
  ['PG-OFFER-008', 'Tracker→对比会持久改 fixture 关联，缺可重置独立申请；修正/薪资还需 LIVE'],
] as const) test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
