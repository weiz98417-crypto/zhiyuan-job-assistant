import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { test } from "@e2e-dev/web";
import { credentials, expect } from "e2e";
const fixture = JSON.parse(fs.readFileSync(".private/fix20/browser-fixture.json", "utf8"));

test("FIX20 real analytics cohorts, historical events, weekly metrics and storage retry", async ({ app, screen, browser }) => {
  const database = new pg.Client({ connectionString: fixture.connectionString });
  await database.connect();
  let renamed = false;
  const evidence: Record<string, unknown> = { batch: fixture.batch, sourceHashes: fixture.sourceHashes, productionTouched: false, realModelTested: false };
  try {
    await app.open("/login");
    await screen.getByPlaceholder("输入用户名").fill(credentials.user("analyticsOwner").username);
    await screen.getByPlaceholder("输入密码").fill(credentials.user("analyticsOwner").password);
    await screen.getByRole("button", "登 录").tap();
    await expect(browser).toHaveURL("/");
    await browser.goto("/analytics");
    const distribution = screen.getByRole("table", "当前阶段分布");
    await expect(distribution).toBeVisible();
    await expect(distribution.getByRole("cell")).toHaveText(["1","13%","1","13%","1","13%","1","13%","1","13%","1","13%","1","13%","1","13%"]);
    const history = screen.getByRole("table", "有事件证据的历史到达");
    await expect(history.getByRole("cell")).toHaveText(["0","0%","1","11%","0","0%","0","0%","1","11%","0","0%","0","0%","0","0%"]);
    const summary = screen.getByRole("table", "最近7天摘要");
    await expect(summary.getByRole("cell")).toHaveText(["8","0","1","0","0","0","0","0","1","0","1","0"]);
    await expect(screen.getByText(/其中 1 条没有明确来源的拒因/)).toBeVisible();
    await screen.getByRole("button", "全部", { exact: true }).tap();
    await expect(distribution.getByRole("cell")).toHaveText(["1","11%","1","11%","1","11%","1","11%","2","22%","1","11%","1","11%","1","11%"]);
    await expect(screen.getByRole("table", "时间范围趋势").getByRole("row")).toHaveCount(12);
    expect(Number((await database.query("SELECT count(*) FROM applications WHERE user_id=$1", [fixture.user.id])).rows[0].count)).toBe(9);
    evidence.facts = { eightWeekCohort: 8, allCohort: 9, observedOffers: 1, currentOffers: 2, unknownRejections: 1, weeklySchedules: 1 };

    await database.query("ALTER TABLE application_events RENAME TO fix20_unavailable_events"); renamed = true;
    await browser.reload();
    await expect(screen.getByRole("alert").filter({ hasText: "统计数据加载失败" })).toBeVisible();
    await expect(distribution).toHaveCount(0);
    await expect(screen.getByRole("button", "生成 AI 周报")).toHaveCount(0);
    await expect(screen.getByText("还没有数据", { exact: true })).toHaveCount(0);
    await database.query("ALTER TABLE fix20_unavailable_events RENAME TO application_events"); renamed = false;
    await screen.getByRole("button", "重试加载").tap();
    await expect(distribution).toBeVisible();
    await expect(distribution.getByRole("cell").nth(8)).toHaveText("1");
    await screen.getByRole("button", "全部", { exact: true }).tap();
    await expect(distribution.getByRole("cell").nth(8)).toHaveText("2");
    await screen.getByRole("button", "生成 AI 周报").tap();
    await expect(screen.getByRole("alert").filter({ hasText: "未生成成功周报" })).toBeVisible();
    await expect(screen.getByRole("region", "AI 周报结果")).toHaveCount(0);
    evidence.failureRecovery = { database503NotEmpty: true, retryRestoredFacts: true, missingModelNotSuccess: true };
    await browser.goto("/admin/insights");
    await expect(screen.getByRole("heading", "团队洞察")).toBeVisible();
    await expect(screen.getByRole("heading", "当前阶段分布")).toBeVisible();
    await expect(screen.getByText(/上一阶段转化/)).toHaveCount(0);
    evidence.team = { currentDistributionVisible: true, falseConversionAbsent: true };
    fs.writeFileSync(path.join(fixture.directory, "browser-readback.json"), JSON.stringify({ ...evidence, accepted: true }, null, 2));
  } finally {
    if (renamed) await database.query("ALTER TABLE fix20_unavailable_events RENAME TO application_events");
    await database.end();
  }
});
