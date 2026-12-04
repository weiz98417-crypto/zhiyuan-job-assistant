import { test } from '@e2e-dev/web';
import { credentials, expect } from 'e2e';

test.setup('authenticate PG-F1-I for future analytics', { sessions: ['pgF1IFutureAnalytics'] }, async ({ app, screen, browser, session }) => {
  const user = credentials.user('pgF1I');
  await app.open('/login');
  await screen.getByPlaceholder('输入用户名').fill(user.username);
  await screen.getByPlaceholder('输入密码').fill(user.password);
  await screen.getByRole('button', { name: '登 录' }).tap();
  await expect(browser).toHaveURL('/');
  await session.save('pgF1IFutureAnalytics');
});

test('PG-AN-001/F-10 未来七日面试按服务端 asOf 计算且 UI 与 API 一致', { session: 'pgF1IFutureAnalytics' }, async ({ app, screen, browser }) => {
  await app.open('/analytics');
  await expect(screen.getByRole('table', { name: '最近7天摘要' })).toBeVisible();
  const readback = await browser.evaluate(async () => {
    const analyticsResponse = await fetch('/api/analytics?range=all', { cache: 'no-store' });
    const analyticsBody = await analyticsResponse.json();
    const applicationsResponse = await fetch('/api/data/applications', { cache: 'no-store' });
    const applicationsBody = await applicationsResponse.json();
    const snapshot = analyticsBody.data;
    const asOf = Date.parse(snapshot.asOf);
    const end = Date.parse(snapshot.asOf) + 7 * 86_400_000;
    const scheduled = applicationsBody.data.flatMap((application: { company: string; interviews?: Array<{ date?: string }> }) =>
      (application.interviews ?? []).map((interview) => ({ company: application.company, at: Date.parse(interview.date ?? '') }))
        .filter((interview) => Number.isFinite(interview.at) && interview.at >= asOf && interview.at <= end)
    );
    return {
      status: analyticsResponse.status,
      asOf: snapshot.asOf,
      periodStart: snapshot.week.period.start,
      periodEnd: snapshot.week.period.end,
      scheduledCount: snapshot.week.stats.interviewsScheduled,
      expectedCompanies: scheduled.map((item: { company: string }) => item.company).sort(),
      totalApplications: snapshot.totalApplications,
      stages: snapshot.currentDistribution.map((row: { stage: string; count: number }) => [row.stage, row.count]),
    };
  });
  expect(readback.status).toBe(200);
  expect(Date.parse(readback.periodEnd) - Date.parse(readback.periodStart)).toBe(7 * 86_400_000);
  expect(readback.totalApplications).toBe(5);
  expect(readback.scheduledCount).toBe(readback.expectedCompanies.length);
  expect(readback.scheduledCount).toBeGreaterThan(0);
  expect(readback.scheduledCount).toBeLessThan(4);
  expect(readback.expectedCompanies.every((company: string) => ['PG-F1-I Interview B', 'PG-F1-I Interview C', 'PG-F1-I Interview D'].includes(company))).toBe(true);
  expect(readback.expectedCompanies).not.toContain('PG-F1-I Interview A');
  const row = screen.getByRole('table', { name: '最近7天摘要' }).getByRole('row').filter({ hasText: '已安排面试' });
  await expect(row.getByRole('cell').first()).toHaveText(String(readback.scheduledCount));
  console.log(`FUTURE_INTERVIEW_ORACLE ${JSON.stringify(readback)}`);
});
