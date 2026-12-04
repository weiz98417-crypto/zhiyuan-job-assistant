import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { App, Screen } from 'e2e';

// Sessions pgF0/pgF1R come from pg-f1-fixture.e2e.ts via credentials.user().
// PG-F0 is the mutation sandbox. Every created version is removed through the UI;
// PG-F1-R is read-only. API calls in this file are GET-only independent read-backs.
type CvSection = { id: string; title: string; content: string };
type CvVersion = { id: string; label: string; sections: CvSection[] };
type CvDocument = {
  activeVersion: string;
  versions: Record<string, CvVersion>;
  writeToken?: string;
  reservedVersionIds?: string[];
};

async function readCv(browser: Browser): Promise<CvDocument> {
  const result = JSON.parse(await browser.evaluate(async () => {
    const response = await fetch('/api/cv/data', { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({ status: response.status, success: body.success, data: body.data as CvDocument | undefined });
  })) as { status: number; success: boolean; data?: CvDocument };
  expect(result.status).toBe(200);
  expect(result.success).toBe(true);
  expect(result.data).toBeDefined();
  return result.data!;
}

function section(doc: CvDocument, id: string, versionId = doc.activeVersion): CvSection {
  const section = doc.versions[versionId]?.sections.find((item) => item.id === id);
  expect(section, `missing CV section ${id} in ${versionId}`).toBeDefined();
  return section!;
}

async function openCv(app: App, screen: Screen) {
  await app.open('/cv');
  await expect(screen.getByRole('heading', { name: '简历管理' })).toBeVisible();
  await expect(screen.getByPlaceholder('在此填写个人概述内容...')).toBeVisible();
}

async function saveCv(screen: Screen) {
  const save = screen.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeVisible();
  await save.tap();
  await expect(screen.getByRole('button', { name: '已保存', exact: true })).toBeVisible();
  await expect(save).toHaveCount(0);
}

async function openVersionMenu(screen: Screen) {
  await screen.getByRole('button', { name: /版本:/ }).tap();
  await expect(screen.getByRole('button', { name: '新建版本', exact: true })).toBeVisible();
}

async function isolatePgF0Cv(app: App, screen: Screen, browser: Browser) {
  await openCv(app, screen);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const doc = await readCv(browser);
    const versions = Object.values(doc.versions);
    if (versions.length <= 1) break;
    const keepId = versions[0].id;
    const removable = versions.find((version) => version.id !== keepId)!;
    await deleteVersion(browser, screen, removable.label, attempt > 0);
  }
  expect(Object.keys((await readCv(browser)).versions)).toHaveLength(1);
  for (const title of ['个人概述', '工作经历', '项目经验', '教育背景', '技能']) {
    await screen.getByPlaceholder(`在此填写${title}内容...`).fill('');
  }
  if (await screen.getByRole('button', { name: '保存', exact: true }).count() > 0) await saveCv(screen);
}

function versionRow(browser: Browser, label: string) {
  return browser.locator('div.absolute.top-full > div').filter({ hasText: label });
}

function versionSwitch(screen: Screen, label: string) {
  return screen.getByRole('button', { name: new RegExp(`^v\\d+ · ${label}`) });
}

async function createVersion(browser: Browser, screen: Screen, label: string) {
  await openVersionMenu(screen);
  await screen.getByRole('button', { name: '新建版本', exact: true }).tap();
  await screen.getByPlaceholder('版本名称...').fill(label);
  await screen.getByPlaceholder('版本名称...').press('Enter');
  await expect(screen.getByRole('button', { name: /版本:/ })).toContainText(label);
  await expect.poll(async () => Object.values((await readCv(browser)).versions).some((version) => version.label === label)).toBe(true);
}

async function deleteVersion(browser: Browser, screen: Screen, label: string, menuOpen = false) {
  if (!menuOpen) await openVersionMenu(screen);
  const row = versionRow(browser, label);
  await expect(row).toHaveCount(1);
  await row.getByRole('button').nth(2).tap();
  await expect.poll(async () => Object.values((await readCv(browser)).versions).some((version) => version.label === label)).toBe(false);
}

test('PG-CV-001/empty PG-F0 展示五个可编辑默认栏目且刷新不伪造内容', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  await isolatePgF0Cv(app, screen, browser);
  for (const title of ['个人概述', '工作经历', '项目经验', '教育背景', '技能']) {
    await expect(screen.getByPlaceholder(`在此填写${title}内容...`)).toHaveValue('');
  }
  const before = await readCv(browser);
  expect(before).toBeDefined();
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '简历管理' })).toBeVisible();
  for (const title of ['个人概述', '工作经历', '项目经验', '教育背景', '技能']) {
    await expect(screen.getByPlaceholder(`在此填写${title}内容...`)).toHaveValue('');
  }
});

test('PG-CV-002 五栏目编辑、清空、保存、刷新与 API 精确读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const values: Record<string, string> = {
    个人概述: `PG-CV-002 summary ${run}\n第二行`,
    工作经历: `PG-CV-002 experience ${run}\n2026.01-2026.11`,
    项目经验: `PG-CV-002 projects ${run}\n成果 37%`,
    教育背景: `PG-CV-002 education ${run}`,
    技能: `PG-CV-002 skills ${run}\nSQL / Excel`,
  };
  await isolatePgF0Cv(app, screen, browser);
  for (const [title, value] of Object.entries(values)) {
    await screen.getByPlaceholder(`在此填写${title}内容...`).fill(value);
  }
  await saveCv(screen);
  await expect.poll(async () => {
    const doc = await readCv(browser);
    return doc.versions[doc.activeVersion]?.sections.map((item) => item.content);
  }).toEqual(Object.values(values));

  await screen.getByPlaceholder('在此填写技能内容...').fill('');
  await saveCv(screen);
  const saved = await readCv(browser);
  expect(Object.fromEntries(saved.versions[saved.activeVersion].sections.map((item) => [item.id, item.content]))).toEqual({
    summary: values.个人概述,
    experience: values.工作经历,
    projects: values.项目经验,
    education: values.教育背景,
    skills: '',
  });

  await browser.reload();
  for (const [title, value] of Object.entries({ ...values, 技能: '' })) {
    await expect(screen.getByPlaceholder(`在此填写${title}内容...`)).toHaveValue(value);
  }
  for (const title of Object.keys(values)) await screen.getByPlaceholder(`在此填写${title}内容...`).fill('');
  await saveCv(screen);
  const cleared = await readCv(browser);
  expect(cleared.versions[cleared.activeVersion].sections.every((item) => item.content === '')).toBe(true);
});

test('PG-CV-003 新建、重命名、切换、删除及最后版本保护', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const label = `PG-CV-003-${run}`;
  const renamed = `${label}-renamed`;
  await isolatePgF0Cv(app, screen, browser);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(`PG-CV-003-base-${run}`);
  await saveCv(screen);
  const before = await readCv(browser);
  const baseId = before.activeVersion;
  const baseLabel = before.versions[baseId].label;
  expect(Object.keys(before.versions)).toHaveLength(1);

  await createVersion(browser, screen, label);
  await openVersionMenu(screen);
  await versionRow(browser, label).getByRole('button').nth(1).tap();
  const renameInput = browser.locator('div.absolute.top-full input');
  await renameInput.fill(renamed);
  await renameInput.press('Tab');
  await expect(screen.getByRole('button', { name: /版本:/ })).toContainText(renamed);
  await expect.poll(async () => Object.values((await readCv(browser)).versions).some((version) => version.label === renamed)).toBe(true);

  await versionSwitch(screen, baseLabel).tap();
  await expect.poll(async () => (await readCv(browser)).activeVersion).toBe(baseId);
  await openVersionMenu(screen);
  await versionSwitch(screen, renamed).tap();
  await expect.poll(async () => (await readCv(browser)).activeVersion).not.toBe(baseId);

  await deleteVersion(browser, screen, renamed);
  const after = await readCv(browser);
  expect(after.activeVersion).toBe(baseId);
  expect(Object.keys(after.versions)).toEqual([baseId]);
  await openVersionMenu(screen);
  await expect(versionRow(browser, baseLabel).getByRole('button')).toHaveCount(1);
  await screen.getByRole('button', { name: /版本:/ }).tap();
  await screen.getByPlaceholder('在此填写个人概述内容...').fill('');
  await saveCv(screen);
});

test('PG-CV-004 dirty 切换时取消保留编辑、放弃后不落盘', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const first = `PG-CV-004-first-${run}`;
  const second = `PG-CV-004-second-${run}`;
  const draft = `PG-CV-004-unsaved-${run}`;
  await isolatePgF0Cv(app, screen, browser);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(`PG-CV-004-base-${run}`);
  await saveCv(screen);
  const before = await readCv(browser);
  const baseId = before.activeVersion;
  const baseLabel = before.versions[baseId].label;
  await createVersion(browser, screen, first);
  await createVersion(browser, screen, second);

  await screen.getByPlaceholder('在此填写个人概述内容...').fill(draft);
  await openVersionMenu(screen);
  await versionSwitch(screen, first).tap();
  const dialog = screen.getByRole('alertdialog');
  await expect(dialog).toContainText('当前版本有未保存的更改');
  await dialog.getByRole('button', { name: '取消', exact: true }).tap();
  await expect(screen.getByPlaceholder('在此填写个人概述内容...')).toHaveValue(draft);
  await expect(screen.getByRole('button', { name: /版本:/ })).toContainText(second);
  await expect(screen.getByRole('button', { name: '新建版本', exact: true })).toHaveCount(0);
  await openVersionMenu(screen);
  await versionSwitch(screen, first).tap();
  await screen.getByRole('alertdialog').getByRole('button', { name: '放弃更改', exact: true }).tap();
  await expect.poll(async () => (await readCv(browser)).activeVersion).not.toBe(baseId);
  const switched = await readCv(browser);
  expect(switched.versions[switched.activeVersion].label).toBe(first);
  expect(section(switched, 'summary').content).not.toBe(draft);

  await openVersionMenu(screen);
  await versionSwitch(screen, baseLabel).tap();
  await deleteVersion(browser, screen, first);
  await deleteVersion(browser, screen, second, true);
  expect(Object.keys((await readCv(browser)).versions)).toEqual([baseId]);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill('');
  await saveCv(screen);
});

test('PG-CV-005/diff 两版本差异来自真实正文且不改变当前版', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const label = `PG-CV-005-${run}`;
  const marker = `PG-CV-005-diff-${run}`;
  await isolatePgF0Cv(app, screen, browser);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(`PG-CV-005-base-${run}`);
  await saveCv(screen);
  const before = await readCv(browser);
  const baseId = before.activeVersion;
  await createVersion(browser, screen, label);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(marker);
  await saveCv(screen);
  await screen.getByRole('button', { name: '对比', exact: true }).tap();
  await expect(screen.getByText('版本对比', { exact: true })).toBeVisible();
  await expect(screen.getByText(marker, { exact: false })).toBeVisible();
  await expect(screen.getByText('修改了 1 个板块', { exact: true })).toBeVisible();
  const during = await readCv(browser);
  expect(during.activeVersion).not.toBe(baseId);
  expect(section(during, 'summary').content).toBe(marker);
  await screen.getByRole('button', { name: '返回编辑', exact: true }).first().tap();
  await deleteVersion(browser, screen, label);
  expect((await readCv(browser)).activeVersion).toBe(baseId);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill('');
  await saveCv(screen);
});

test('PG-CV-009 项目分栏预览、撤销与手改后禁用撤销', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const project = `项目名称：PG-CV-009-${run}\n项目成果：效率提升 37%`;
  const existing = `已有项目 PG-CV-009-existing-${run}`;
  await isolatePgF0Cv(app, screen, browser);
  await screen.getByPlaceholder('在此填写工作经历内容...').fill(`某科技公司\n产品经理\n2023.01-2026.01\n${project}`);
  await screen.getByPlaceholder('在此填写项目经验内容...').fill(existing);
  await screen.getByRole('button', { name: '预览分栏', exact: true }).tap();
  expect(await screen.getByPlaceholder('在此填写工作经历内容...').inputValue()).not.toContain('项目名称');
  await expect(screen.getByPlaceholder('在此填写项目经验内容...')).toHaveValue(new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await screen.getByRole('button', { name: '撤销预览', exact: true }).tap();
  await expect(screen.getByPlaceholder('在此填写工作经历内容...')).toHaveValue(new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  await screen.getByRole('button', { name: '预览分栏', exact: true }).tap();
  await screen.getByPlaceholder('在此填写工作经历内容...').fill(`某科技公司\n产品经理\n2023.01-2026.01\n手改保留-${run}`);
  await expect(screen.getByText('预览分栏后检测到你修改了内容，已保留这些编辑；为避免覆盖修改，撤销预览已停用。请继续核对后保存。', { exact: true })).toBeVisible();
  await expect(screen.getByRole('button', { name: '撤销预览', exact: true })).toBeHidden();
  await saveCv(screen);
  const saved = await readCv(browser);
  expect(section(saved, 'experience').content).toContain(`手改保留-${run}`);
  expect(section(saved, 'projects').content).toContain(project);
  expect(section(saved, 'projects').content).toContain(existing);
  await screen.getByPlaceholder('在此填写工作经历内容...').fill('');
  await screen.getByPlaceholder('在此填写项目经验内容...').fill('');
  await saveCv(screen);
});

test('PG-CV-010 三模板预览、超长中文、Markdown 与脚本安全', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const marker = `PG-CV-010-${run}`;
  const payload = `${marker}\n${'长中文内容'.repeat(120)}\n[纸鸢](https://example.invalid/${run})\n<img src="invalid-cv-matrix" onerror="window.__cvMatrixXss=1">`;
  await isolatePgF0Cv(app, screen, browser);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill(payload);
  await screen.getByRole('button', { name: '预览', exact: true }).tap();
  for (const template of ['简洁经典', '现代双栏', '紧凑效率']) {
    await screen.getByRole('button', { name: template, exact: true }).tap();
    await expect(screen.getByText(marker, { exact: false })).toBeVisible();
  }
  expect(await browser.evaluate(() => (window as unknown as { __cvMatrixXss?: number }).__cvMatrixXss ?? 0)).toBe(0);
  await screen.getByRole('button', { name: '编辑', exact: true }).tap();
  await expect(screen.getByPlaceholder('在此填写个人概述内容...')).toHaveValue(payload);
  await screen.getByPlaceholder('在此填写个人概述内容...').fill('');
  await saveCv(screen);
});

test('PG-CV-012/empty-cv PG-F1-R 选择真实报告后绑定 company/role 且不调用优化', { session: 'pgF1R' }, async ({ app, screen, browser }) => {
  await openCv(app, screen);
  for (const title of ['个人概述', '工作经历', '项目经验', '教育背景', '技能']) {
    await expect(screen.getByPlaceholder(`在此填写${title}内容...`)).toHaveValue('');
  }
  const reports = await browser.evaluate(async () => {
    const response = await fetch('/api/data/reports', { cache: 'no-store' });
    const body = await response.json();
    return { status: response.status, data: body.data as Array<{ id: number; report_num: number; company: string; role: string }> };
  });
  expect(reports.status).toBe(200);
  const report = reports.data.find((item) => item.report_num === 1);
  expect(report).toBeDefined();
  const select = browser.locator(`select:has(option[value="${report!.id}"])`);
  await expect(select).toHaveCount(1);
  await select.selectOption({ label: `${report!.company} — ${report!.role}` });
  await expect(screen.getByText(report!.company, { exact: true, visible: true })).toBeVisible();
  await expect(screen.getByText(report!.role, { exact: true, visible: true })).toBeVisible();
  await expect(screen.getByText('匹配度: 0%', { exact: true })).toBeVisible();
  await screen.getByRole('button', { name: '更换 JD', exact: true }).tap();
  await expect(screen.getByText('选择一个已评估的 JD 开始针对性优化', { exact: true })).toBeVisible();
});

for (const [id, reason] of [
  ['PG-CV-001/server-v1-local-residual-fault', '缺少 PG-F3 服务器 V1/本地残留 V2 fixture；服务器故障须独立 FAULT 批次，禁止 mock'],
  ['PG-CV-004/save-continue', '当前 UI 只有取消/放弃，未实现保存后继续分支'],
  ['PG-CV-005/two-tab-agent-concurrency', '缺少双 tab/Agent 并发 fixture 与 FAULT 批次，不能用路由伪造'],
  ['PG-CV-006/file-formats-repeat', '缺少 PG-F3 Markdown/TXT/DOCX/文本 PDF 真实文件 fixture'],
  ['PG-CV-007/ocr-and-invalid-files', '扫描 PDF/图片 OCR 属 LIVE；坏/加密/空/超限/伪 MIME/doc 文件 fixture 缺失'],
  ['PG-CV-008/pending-import', '缺少低完整性/未知完整性导入文件 fixture'],
  ['PG-CV-011/pdf', 'PDF 属二进制产物，缺少 PG-F3 长内容与逐页解析/渲染 fixture'],
  ['PG-CV-012/no-keywords-timeout', '无关键词与模型超时需 LIVE/FAULT 独立证据'],
  ['PG-CV-013/optimize-live', 'full/star/quantify/keywords × effort 与事实语义必须 LIVE，当前未执行'],
  ['PG-CV-014/follow-ups-live', 'effort 4-5 追问答案进入生成必须 LIVE，当前未执行'],
  ['PG-CV-015/candidate-confirm-live', '优化候选接受/拒绝/重生成依赖 LIVE 产品模型输出'],
  ['PG-CV-016/reference-import', '粘贴解析同样调用 LIVE 模型；团队范围与角色必填 fixture 不足'],
  ['PG-CV-017/reference-governance', '缺少 pending 参考简历、管理员审批与 LIVE 检索证据'],
  ['PG-CV-018/trust-artifacts', '缺少同 CV 不同版本的事实/视觉审查产物与 LIVE 证据'],
] as const) {
  test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
}
