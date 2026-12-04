import { test } from '@e2e-dev/web';
import type { Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { App, Screen } from 'e2e';

// Sessions pgF0/pgF1R come from pg-f1-fixture.e2e.ts via credentials.user().
// No candidate/fact is seeded by PG-F0/PG-F1-R. Only real empty reads and the
// discovery toggle are executable; all writes go through the visible UI and all
// independent evidence uses authenticated GET requests.
type MemoryCandidate = {
  id: number;
  canonicalText: string;
  sourceType: string;
  sourceId: string;
  sensitivity: 'none' | 'job_sensitive';
};
type MemoryFact = {
  id: number;
  canonicalText: string;
  partition: string;
  sourceType: string | null;
  sourceId: string | null;
};
type MemorySnapshot = {
  candidates: MemoryCandidate[];
  facts: MemoryFact[];
  discovery: { enabled: boolean; noticeAcknowledged: boolean };
};

async function readMemory(browser: Browser): Promise<MemorySnapshot> {
  const result = JSON.parse(await browser.evaluate(async () => {
    const response = await fetch('/api/memory/candidates', { cache: 'no-store' });
    const body = await response.json();
    return JSON.stringify({
      status: response.status,
      success: body.success,
      data: body.data as MemorySnapshot | undefined,
    });
  })) as { status: number; success: boolean; data?: MemorySnapshot };
  expect(result.status).toBe(200);
  expect(result.success).toBe(true);
  expect(result.data).toBeDefined();
  return result.data!;
}

async function openMemory(app: App, screen: Screen) {
  await app.open('/memory');
  await expect(screen.getByRole('heading', { name: '我的记忆' })).toBeVisible();
  await expect(screen.getByRole('heading', { name: /待确认候选/ })).toBeVisible();
  await expect(screen.getByRole('heading', { name: /已生效事实/ })).toBeVisible();
}

test.beforeEach(async ({ app }) => {
  await app.open('/memory');
});

test('PG-MEM-001/empty PG-F0 空集合、来源分区与加载状态独立读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const before = await readMemory(browser);
  expect(before.candidates).toEqual([]);
  expect(before.facts).toEqual([]);
  await openMemory(app, screen);
  await expect(screen.getByRole('heading', { name: '待确认候选（0）', exact: true })).toBeVisible();
  await expect(screen.getByRole('heading', { name: '已生效事实（0）', exact: true })).toBeVisible();
  await expect(screen.getByText('暂无待确认候选。', { exact: true })).toBeVisible();
  await expect(screen.getByText('暂无可显示的私人事实。', { exact: true })).toBeVisible();
  await expect(screen.getByText('正在读取记忆…', { exact: true })).toBeHidden();
  await expect(screen.getByRole('main').getByRole('alert')).toHaveCount(0);
  await browser.reload();
  await expect(screen.getByRole('heading', { name: '待确认候选（0）', exact: true })).toBeVisible();
  expect(await readMemory(browser)).toEqual(before);
});

test('PG-MEM-004/discovery-toggle 自动发现关闭/开启、刷新及独立读回', { session: 'pgF0' }, async ({ app, screen, browser }) => {
  const original = (await readMemory(browser)).discovery.enabled;
  await openMemory(app, screen);
  const toggle = screen.getByRole('button', { name: original ? '关闭自动发现' : '开启自动发现', exact: true });
  await toggle.tap();
  const changed = !original;
  try {
    await expect(screen.getByRole('button', { name: changed ? '关闭自动发现' : '开启自动发现', exact: true })).toBeVisible();
    await expect(screen.getByRole('status').filter({ hasText: changed ? '已开启自动发现' : '已关闭自动发现' })).toBeVisible();
    await expect.poll(async () => (await readMemory(browser)).discovery.enabled).toBe(changed);
    await browser.reload();
    await expect(screen.getByRole('button', { name: changed ? '关闭自动发现' : '开启自动发现', exact: true })).toBeVisible();
    expect((await readMemory(browser)).discovery.enabled).toBe(changed);
  } finally {
    // Restore the fixture value through the same real UI, including on assertion failure.
    if ((await readMemory(browser)).discovery.enabled !== original) {
      await openMemory(app, screen);
      await screen.getByRole('button', { name: changed ? '关闭自动发现' : '开启自动发现', exact: true }).tap();
      await expect.poll(async () => (await readMemory(browser)).discovery.enabled).toBe(original);
    }
  }
});

for (const [id, reason] of [
  ['PG-MEM-001/load-failure', '加载失败须独立 FAULT 批次，禁止 mock'],
  ['PG-MEM-002/confirm-reject-idempotency', '缺少普通候选 fixture，无法经 UI 确认/拒绝或验证幂等'],
  ['PG-MEM-003/sensitive-consent', '缺少薪资/签证/健康敏感候选 fixture 与同意/取消输入'],
  ['PG-MEM-004/live-new-session', '关闭后闲聊与“请记住”的新会话行为必须 LIVE，当前未执行'],
  ['PG-MEM-005/lifecycle', '缺少过期/重复/冲突/已拒绝候选 fixture'],
  ['PG-MEM-006/correction', '缺少可纠正 fact fixture；空/相同/取消/有效 replacement 均无法构造'],
  ['PG-MEM-007/erasure', '缺少 fact 与派生索引 fixture；取消/确认清除会改变持久状态'],
  ['PG-MEM-008/post-erasure-retrieval', '清除后新会话、缓存与 embedding 重建须 LIVE/FAULT 独立证据'],
  ['PG-MEM-009/support-access', '当前无 UI，属认证 API 集成且缺少 grant/审计 fixture，不计浏览器 UI 完成'],
] as const) {
  test(`${id} blocked`, { skip: `blocked: ${reason}` }, async () => {});
}
