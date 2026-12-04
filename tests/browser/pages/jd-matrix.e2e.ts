import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';
import type { App, Screen } from 'e2e';
import { PDFParse } from 'pdf-parse';

// PG-F1-R is treated as read-only except for the reversible JD edit test. All
// business writes go through visible controls; API calls below are GET-only.
type JdRow = {
  id: number;
  company: string;
  role: string;
  sourceType: string;
  sourceUrl?: string;
  body: string;
  keywords: string[];
  reportId: number | null;
  createdAt: string;
};
type ReportRow = {
  id: number;
  report_num: number;
  date: string;
  company: string;
  role: string;
  archetype: string;
  overall_score: number | null;
  legitimacy: string;
  blocks_json: string | Record<string, { content: string; score?: number }>;
  keywords_json: string | string[];
  salary_data_source?: string | null;
};
type ApplicationRow = { id: number; company: string; role: string; status: string; report_path?: string };
type ApiBody = { success: boolean; data?: unknown; error?: string };

const fixedClockScript = `(() => {
  const RealDate = Date;
  const fixed = RealDate.parse('2026-11-30T10:00:00+08:00');
  class FixedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  window.Date = FixedDate;
})();`;

async function getJson(browser: Browser, path: string): Promise<{ status: number; body: ApiBody }> {
  return JSON.parse(await browser.evaluate(async (requestPath) => {
    const response = await fetch(requestPath, { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({ status: response.status, body });
  }, path)) as { status: number; body: ApiBody };
}

async function readJds(browser: Browser): Promise<JdRow[]> {
  const result = await getJson(browser, '/api/data/jds');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as JdRow[]).map((row) => ({ ...row, id: Number(row.id) }));
}

async function readJd(browser: Browser, id: number): Promise<JdRow> {
  const result = await getJson(browser, `/api/data/jds?id=${id}`);
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return { ...(result.body.data as JdRow), id: Number((result.body.data as JdRow).id) };
}

async function readReports(browser: Browser): Promise<ReportRow[]> {
  const result = await getJson(browser, '/api/data/reports');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as ReportRow[]).map((row) => ({ ...row, id: Number(row.id), report_num: Number(row.report_num) }));
}

async function readApplications(browser: Browser): Promise<ApplicationRow[]> {
  const result = await getJson(browser, '/api/data/applications');
  expect(result.status).toBe(200);
  expect(result.body.success).toBe(true);
  return (result.body.data as ApplicationRow[]).map((row) => ({ ...row, id: Number(row.id) }));
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  return (value as T | undefined) ?? fallback;
}

function jdCards(browser: Browser) {
  return browser.locator('h3').filter({ hasText: 'PG-F1-R Report' });
}

function reportCards(browser: Browser) {
  return browser.locator('div.cursor-pointer').filter({ hasText: 'PG-F1-R Report' });
}

async function visibleReportNums(browser: Browser): Promise<number[]> {
  return (await reportCards(browser).allTextContents()).map((text) => {
    const match = /Report R(\d+)/.exec(text);
    return match ? Number(match[1]) : -1;
  });
}

async function openJdDetail(app: App, screen: Screen, browser: Browser, company: string) {
  await app.open('/evaluate/jds');
  await expect(screen.getByRole('heading', { name: 'JD 库' })).toBeVisible();
  await screen.getByPlaceholder('搜索公司、职位、关键词...').fill(company);
  const card = browser.locator('h3').filter({ hasText: company });
  await expect(card).toHaveCount(1);
  await card.tap();
  const dialog = screen.getByRole('dialog', { name: 'JD 详情' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(company);
  return dialog;
}

async function saveJdViaUi(
  app: App,
  screen: Screen,
  browser: Browser,
  current: JdRow,
  next: Pick<JdRow, 'company' | 'role' | 'body'>,
) {
  const detail = await openJdDetail(app, screen, browser, current.company);
  await detail.getByRole('button', { name: '编辑', exact: true }).tap();
  const editor = screen.getByRole('dialog', { name: '编辑 JD' });
  await expect(editor).toBeVisible();
  await editor.getByDisplayValue(current.company, { exact: true }).fill(next.company);
  await editor.getByDisplayValue(current.role, { exact: true }).fill(next.role);
  await editor.getByDisplayValue(current.body, { exact: true }).fill(next.body);
  await editor.getByRole('button', { name: '保存', exact: true }).tap();
  await expect(editor).toBeHidden();
  await expect.poll(async () => {
    const saved = await readJd(browser, current.id);
    return { company: saved.company, role: saved.role, body: saved.body };
  }).toEqual(next);
}

test.setup('authenticate PG-F1-R for JD matrix', { sessions: ['jdMatrixR'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1R');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', '登 录').tap();
  await expect(browser).toHaveURL('/');
  await session.save('jdMatrixR');
});

test.beforeEach(async ({ app }) => {
  await app.open('/evaluate');
});

test('PG-JD-001 总览数量、平均分与真实 Agent 入口一致', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const [jds, reports] = await Promise.all([readJds(browser), readReports(browser)]);
  expect(jds).toHaveLength(10);
  expect(reports).toHaveLength(10);
  await app.open('/evaluate');
  await expect(screen.getByRole('heading', { name: 'JD 管理' })).toBeVisible();
  await expect(screen.getByRole('link', { name: /JD 库/ })).toContainText('10');
  await expect(screen.getByRole('link', { name: /报告库/ })).toContainText('10');
  await expect(screen.getByText('4.2', { exact: true })).toBeVisible();
  await expect(screen.getByRole('link', { name: /前往 Agent Chat 评估新 JD/ })).toHaveAttribute('href', '/agent');
  await browser.reload();
  await expect(screen.getByRole('link', { name: /报告库/ })).toContainText('10');
});

const jdSearchCases = [
  { name: 'company', query: 'Report R03', expected: [3] },
  { name: 'role', query: 'PM R07', expected: [7] },
  { name: 'body', query: '需求访谈', expected: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { name: 'keyword', query: 'Excel', expected: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { name: 'no-match', query: 'PG-JD-NOT-PRESENT', expected: [] },
] as const;

for (const item of jdSearchCases) {
  test(`PG-JD-002/search-${item.name} 精确 fixture 集合`, { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
    await app.open('/evaluate/jds');
    await expect(screen.getByRole('heading', { name: 'JD 库' })).toBeVisible();
    await screen.getByPlaceholder('搜索公司、职位、关键词...').fill(item.query);
    await expect(jdCards(browser)).toHaveCount(item.expected.length);
    for (const num of item.expected) {
      await expect(screen.getByRole('heading', { name: `PG-F1-R Report R${String(num).padStart(2, '0')}`, exact: true })).toBeVisible();
    }
    if (item.expected.length === 0) await expect(screen.getByText('没有找到匹配的 JD', { exact: true })).toBeVisible();
    expect(await readJds(browser)).toHaveLength(10);
  });
}

test('PG-JD-002 现有来源/报告筛选叠加、空结果与清除', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const jds = await readJds(browser);
  expect(jds.every((jd) => jd.sourceType === 'paste' && jd.reportId != null)).toBe(true);
  await app.open('/evaluate/jds');
  await screen.getByRole('button', { name: '粘贴', exact: true }).tap();
  await screen.getByRole('button', { name: '有报告', exact: true }).tap();
  await expect(jdCards(browser)).toHaveCount(10);
  for (const source of ['OCR 识别', '链接', 'Agent', '岗位发现']) {
    await screen.getByRole('button', { name: source, exact: true }).tap();
    await expect(jdCards(browser)).toHaveCount(0);
    await expect(screen.getByText('没有找到匹配的 JD', { exact: true })).toBeVisible();
    await screen.getByRole('button', { name: source, exact: true }).tap();
  }
  await screen.getByRole('button', { name: '无报告', exact: true }).tap();
  await expect(jdCards(browser)).toHaveCount(0);
  await screen.getByRole('button', { name: '清除筛选', exact: true }).tap();
  await expect(jdCards(browser)).toHaveCount(10);
});

test('PG-JD-003 编辑取消零写入，保存后刷新与 API 精确读回并恢复', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const original = (await readJds(browser)).find((jd) => jd.company === 'PG-F1-R Report R03')!;
  expect(original).toBeDefined();
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const edited = {
    company: `PG-JD-003-company-${run}`,
    role: `PG-JD-003-role-${run}`,
    body: `PG-JD-003-body-${run}\n第二行`,
  };
  try {
    const detail = await openJdDetail(app, screen, browser, original.company);
    await detail.getByRole('button', { name: '编辑', exact: true }).tap();
    const editor = screen.getByRole('dialog', { name: '编辑 JD' });
    await editor.getByDisplayValue(original.company, { exact: true }).fill(edited.company);
    await editor.getByRole('button', { name: '取消', exact: true }).tap();
    await expect(editor).toBeHidden();
    expect(await readJd(browser, original.id)).toMatchObject({ company: original.company, role: original.role, body: original.body });

    await saveJdViaUi(app, screen, browser, original, edited);
    await browser.reload();
    const reopened = await openJdDetail(app, screen, browser, edited.company);
    await expect(reopened).toContainText(edited.company);
    await expect(reopened).toContainText(edited.role);
    await expect(reopened).toContainText(edited.body);
  } finally {
    const current = await readJd(browser, original.id);
    await saveJdViaUi(app, screen, browser, current, { company: original.company, role: original.role, body: original.body });
  }
});

test('PG-JD-004 删除确认可取消且 API 记录保持', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const jd = (await readJds(browser)).find((item) => item.company === 'PG-F1-R Report R04')!;
  const detail = await openJdDetail(app, screen, browser, jd.company);
  await detail.getByRole('button', { name: '删除', exact: true }).tap();
  const confirm = screen.getByRole('alertdialog', { name: '确认删除' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '取消', exact: true }).tap();
  await expect(confirm).toBeHidden();
  expect((await readJd(browser, jd.id)).company).toBe(jd.company);
  await expect(jdCards(browser).filter({ hasText: jd.company })).toHaveCount(1);
});

const scoreCases = [
  { label: '4.5+', expected: [9, 8, 7] },
  { label: '4.0+', expected: [9, 8, 7, 6, 5] },
  { label: '3.5+', expected: [9, 8, 7, 6, 5, 4, 3] },
  { label: '<3.5', expected: [2, 1] },
] as const;

for (const item of scoreCases) {
  test(`PG-JD-005/score-${item.label} 评分边界精确集合`, { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
    await browser.addInitScript(fixedClockScript);
    await app.open('/evaluate/reports');
    await expect(reportCards(browser)).toHaveCount(10);
    await screen.getByRole('button', { name: item.label, exact: true }).tap();
    await expect.poll(() => visibleReportNums(browser)).toEqual([...item.expected]);
    const reports = await readReports(browser);
    expect(reports.map((report) => report.overall_score)).toEqual([null, 5, 4.99, 4.5, 4.49, 4, 3.99, 3.5, 3.49, 0]);
  });
}

test('PG-JD-005 搜索、7/30 天、四排序与清过滤', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  await browser.addInitScript(fixedClockScript);
  await app.open('/evaluate/reports');
  await expect(reportCards(browser)).toHaveCount(10);
  await screen.getByPlaceholder('搜索公司、职位、关键词...').fill('Report R05');
  await expect.poll(() => visibleReportNums(browser)).toEqual([5]);
  await screen.getByRole('button', { name: '清空搜索', exact: true }).tap();
  await screen.getByRole('button', { name: '最近 7 天', exact: true }).tap();
  await expect(reportCards(browser)).toHaveCount(10);
  await screen.getByRole('button', { name: '最近 30 天', exact: true }).tap();
  await expect(reportCards(browser)).toHaveCount(10);
  await screen.getByRole('button', { name: '清除筛选', exact: true }).tap();

  await screen.getByRole('button', { name: '评分高→低', exact: true }).tap();
  await expect.poll(async () => (await visibleReportNums(browser)).filter((num) => num !== 10)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);
  await expect(reportCards(browser).filter({ hasText: 'Report R10' })).toContainText('待复核');
  await screen.getByRole('button', { name: '评分低→高', exact: true }).tap();
  await expect.poll(async () => (await visibleReportNums(browser)).filter((num) => num !== 10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const label of ['最新', '最早']) {
    await screen.getByRole('button', { name: label, exact: true }).tap();
    await expect.poll(async () => (await visibleReportNums(browser)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  }
});

test('PG-JD-006 R05 A–G、合法性与关键词归属正确', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  await app.open('/evaluate/reports?report=5');
  const sheet = screen.getByRole('dialog').filter({ hasText: 'PG-F1-R Report R05' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('PG-F1-R Report R05 — PM R05');
  await expect(sheet).toContainText('normal');
  const report = (await readReports(browser)).find((item) => item.report_num === 5)!;
  const blocks = parseJson<Record<string, { content: string; score: number }>>(report.blocks_json, {});
  const labels = ['A · 职位概览', 'B · 简历匹配', 'C · 职级与策略', 'D · 薪资与市场', 'E · 定制化方案', 'F · 面试准备', 'G · 职位合法性'];
  for (const [index, label] of labels.entries()) {
    const key = String.fromCharCode(97 + index);
    await expect(sheet.getByRole('button', { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toBeVisible();
    await expect(sheet).toContainText(blocks[key].content);
  }
  expect(parseJson<string[]>(report.keywords_json, [])).toEqual(['SQL', 'Excel', '需求分析']);
  await browser.reload();
  await expect(screen.getByRole('dialog').filter({ hasText: 'PG-F1-R Report R05' })).toContainText(blocks.g.content);
});

test('PG-JD-006 R10 未知评分显示待复核且不出现 NaN/超满分', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  await app.open('/evaluate/reports?report=10');
  const sheet = screen.getByRole('dialog').filter({ hasText: 'PG-F1-R Report R10' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('待复核');
  await expect(sheet).not.toContainText('NaN');
  await expect(sheet).not.toContainText('6.0');
  expect((await readReports(browser)).find((report) => report.report_num === 10)?.overall_score).toBeNull();
});

for (const item of [
  { query: '5', status: 200, company: 'PG-F1-R Report R05' },
  { query: '999999', status: 404, company: null },
  { query: 'abc', status: 400, company: null },
  { query: '0', status: 400, company: null },
] as const) {
  test(`PG-JD-008/deep-link-${item.query} 深链身份与刷新`, { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
    const api = await getJson(browser, `/api/data/reports/${item.query}`);
    expect(api.status).toBe(item.status);
    await app.open(`/evaluate/reports?report=${item.query}`);
    if (item.company) {
      await expect(screen.getByRole('dialog').filter({ hasText: item.company })).toBeVisible();
      await browser.reload();
      await expect(screen.getByRole('dialog').filter({ hasText: item.company })).toBeVisible();
    } else {
      await expect(screen.getByRole('alert').filter({ hasText: '报告' })).toBeVisible();
      await expect(screen.getByRole('dialog')).toHaveCount(0);
      await browser.reload();
      await expect(screen.getByRole('alert').filter({ hasText: '报告' })).toBeVisible();
    }
  });
}

test('PG-JD-008 JD 查看报告必须保留所选 report 身份', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const detail = await openJdDetail(app, screen, browser, 'PG-F1-R Report R05');
  await detail.getByRole('button', { name: '查看评估报告', exact: true }).tap();
  await expect(browser).toHaveURL('/evaluate/reports?report=5');
  await expect(screen.getByRole('dialog').filter({ hasText: 'PG-F1-R Report R05' })).toBeVisible();
});

test('PG-JD-008 history 点击必须呈现目标报告而非总览', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const report = (await readReports(browser)).find((item) => item.report_num === 5)!;
  await app.open('/evaluate/history');
  await screen.getByRole('link').filter({ hasText: report.company }).tap();
  await expect(browser).toHaveURL(`/evaluate?id=${report.id}`);
  await expect(screen.getByText(report.company, { exact: true })).toBeVisible();
  await expect(screen.getByText(`${report.company} — ${report.role}`, { exact: true })).toBeVisible();
});

test('PG-JD-009 所选报告 PDF 可解析且中文、A–G 与 API 一致', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  await expect(screen.getByRole('heading', { name: 'JD 管理' })).toBeVisible();
  const report = (await readReports(browser)).find((item) => item.report_num === 5)!;
  await app.open('/evaluate/reports?report=5');
  const sheet = screen.getByRole('dialog').filter({ hasText: report.company });
  await expect(sheet).toBeVisible();
  const link = sheet.getByRole('link', { name: '下载 PDF', exact: true });
  await expect(link).toHaveAttribute('href', `/api/reports/${report.id}/pdf`);
  const encoded = await browser.evaluate(async (url: string) => {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`GET ${url} failed: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    return btoa(binary);
  }, `/api/reports/${report.id}/pdf`);
  const bytes = Buffer.from(encoded, 'base64');
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const parser = new PDFParse({ data: bytes });
  try {
    const text = await parser.getText();
    const info = await parser.getInfo();
    const normalized = text.text.replace(/\s+/g, '');
    expect(info.total).toBeGreaterThanOrEqual(1);
    expect(normalized).toContain(report.company.replace(/\s+/g, ''));
    expect(normalized).toContain(report.role.replace(/\s+/g, ''));
    for (const label of ['A职位概览', 'B简历匹配', 'C职级与策略', 'D薪资与市场', 'E定制化方案', 'F面试准备', 'G合法性与风险']) {
      expect(normalized).toContain(label.replace(/\s+/g, ''));
    }
    const blocks = parseJson<Record<string, { content: string }>>(report.blocks_json, {});
    for (const block of Object.values(blocks)) expect(normalized).toContain(block.content.replace(/\s+/g, ''));
  } finally {
    await parser.destroy();
  }
});

test('PG-JD-010 R10 未知评分拒绝加入追踪且不产生写入', { session: 'jdMatrixR' }, async ({ app, screen, browser }) => {
  const before = await readApplications(browser);
  expect(before).toHaveLength(16);
  await app.open('/evaluate/reports?report=10');
  const sheet = screen.getByRole('dialog').filter({ hasText: 'PG-F1-R Report R10' });
  await sheet.getByRole('button', { name: '加入追踪', exact: true }).tap();
  await expect(sheet.getByText('加入追踪失败，请稍后重试。', { exact: true })).toBeVisible();
  const after = await readApplications(browser);
  expect(after).toHaveLength(16);
  expect(after.some((item) => item.company === 'PG-F1-R Report R10')).toBe(false);
});

for (const [id, reason] of [
  ['PG-JD-002/five-sources-no-report-unknown', '现有 fixture 的 10 条 JD 全部为 paste 且有报告；五来源、无报告、未知来源组合需 PG-F2/F5/F6'],
  ['PG-JD-003/keyword-long-agent-consumption', '当前编辑 UI 未提供 keyword；超长 JD 需 PG-F6，Agent 使用新版需 LIVE 独立证据'],
  ['PG-JD-004/confirm-delete-foreign-and-fault', '共享 fixture 无可删除后经 UI 重建的 JD；他人 ID 需 PG-F2，接口失败需 FAULT'],
  ['PG-JD-005/date-window-boundaries', '10 份报告日期相同，7/30 天排除边界需 PG-F6 多日期 fixture'],
  ['PG-JD-006/salary-source-and-stale', 'fixture 未提供薪资来源/陈旧标记字段，需 PG-F6 带来源报告'],
  ['PG-JD-007/legacy-missing-bad-json', '旧 string/object blocks、缺字段、坏 JSON、异常分数需 PG-F6'],
  ['PG-JD-008/cross-user-report', 'B 用户报告深链需 PG-F2，不能用当前用户数据替代'],
  ['PG-JD-009/long-table-pagination', '长 A–G、表格、分页与逐页裁切检查需 PG-F6 长报告 fixture'],
  ['PG-JD-010/normal-add-idempotency', '正常加入追踪会新增共享 application 且当前 UI 无删除入口，为保护 16 条 tracker oracle 不执行'],
  ['PG-JD-011/delete-and-load-fault', '删除报告会破坏共享 fixture 且无法经 UI 恢复；加载失败/恢复需 FAULT，旧格式需 PG-F6'],
] as const) {
  test(`${id} [blocked/not-run]`, { skip: `blocked/not-run: ${reason}` }, async () => {});
}
