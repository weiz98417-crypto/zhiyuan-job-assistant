# DATA-01：旧统计与周报影响登记

日期：2026-10-31。关联 FIX-20、ISS-009/010/011/026/058。本文件登记待调查的历史影响，不表示已扫描或修复生产记录。本轮只使用本机随机 PostgreSQL fixture，没有连接线上 38084，也没有改写真实用户数据。

| 受影响产物或视图 | 错误及候选范围 | 处理约束 |
| --- | --- | --- |
| 旧个人分析漏斗 | 把当前拒绝、放弃、跳过按序号累计为到达 Offer；缺事件旧申请的历史阶段不可信 | 当前视图重算；旧导出/截图只标记需复核，不补造历史事件 |
| 旧拒因分析 | 按固定40/25/15/10/10比例分配原因 | 这些比例全部缺少来源；旧产物标记需复核，不能当作用户反馈写入记忆 |
| 同公司多岗位的旧拒因事实 | 旧事实身份只包含公司，确认第二岗位原因可能使第一岗位事实失效 | 将跨岗位替代链列入 needs_review；保留事实/episode/候选ID、引用及替代关系，不自动恢复失效事实 |
| “全部”趋势 | 实际只包含八周；超过56天的申请未覆盖 | 重新运行完整范围；原产物保留原时间与证据 |
| 旧 AI 周报 | 客户端传全部历史申请；模型可覆盖数字、比较不存在的行业平均或预测 Offer 日期 | 含8天或70天前申请的旧周报均为候选；没有原始 payload 无法证明污染程度，标记 needs_review |
| 旧团队洞察 | 不同实体数量相除，当前终态反推历史，跨年周号混乱 | 独立实体数量和阶段事件分别核对；不凭当前分布重建过去的转化 |
| 503期间页面/周报 | 数据错误可能被显示为空成果 | 失败时截图/人工复制的结果不作为零成果事实；不能补写成功记录 |

当前 `POST /api/analytics/weekly-report` 没有独立历史周报表，旧实现也没有保存响应到数据库。因此不能用 `reports`（JD评估报告）或 `offer_reports` 冒充周报清单；浏览器保存、用户复制到会话或外部导出的周报，需要按来源定位。缺少历史请求/响应内容时不能声称清单为零。

DATA-01 下一步应在指定生产只读快照上生成逐条清单。每项至少包含产物类型、稳定ID/owner别名、来源记录/引用及hash、原时间范围与模型版本、旧/候选新hash、下游引用、证据充分程度、拟修复及回滚方案。没有稳定产物ID的人工导出先记来源文件hash，状态为 `needs_review`。不得把当前应用状态批量回填成过去的阶段事件。

以下只读 SQL 可列出需要核对历史的投递候选；它不是受污染周报的数量，也不证明申请本身错误。执行时应保留只读事务、快照标识及结果hash，敏感明细进入私有证据，不提交仓库。

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT a.id AS application_id, a.user_id, a.date, a.status,
       count(e.id) FILTER (WHERE e.event_type IN ('tracked','status_changed')) AS stage_events
FROM applications a
LEFT JOIN application_events e
  ON e.application_id=a.id AND e.user_id=a.user_id
WHERE a.status IN ('offer','rejected','discarded','skip')
GROUP BY a.id, a.user_id, a.date, a.status
ORDER BY a.user_id, a.id;

-- 同公司不同岗位之间的旧失效/替代链；不是自动恢复清单。
SELECT f.id, f.user_id, f.subject, f.object_json->>'role' AS role,
       f.invalid_at, f.superseded_by, f.source_episode_id
FROM memory_facts f
JOIN memory_facts replacement ON replacement.id=f.superseded_by
  AND replacement.user_id=f.user_id
WHERE f.predicate='rejection_reason' AND replacement.predicate='rejection_reason'
  AND f.subject=replacement.subject
  AND f.object_json->>'role' IS DISTINCT FROM replacement.object_json->>'role'
ORDER BY f.user_id, f.id;
ROLLBACK;
```

真实用户产物仍需逐条确认。只有证据充分、可逆的合成测试记录才能自动处理；正式处理须通过 dry-run、精确批准、CAS检查、独立读回和回滚演练。本轮没有执行任何历史 patch，DATA-01保持开放。
