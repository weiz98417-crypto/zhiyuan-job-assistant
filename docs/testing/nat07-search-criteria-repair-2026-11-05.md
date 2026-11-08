# NAT-07 岗位发现条件修复记录

状态：代码回归通过，等待主代理重启隔离 Worker 后真实界面复验；未将此问题判为真实搜索通过。

## 首败与根因

独立会话 17 的首轮输入要求杭州优先、宁波备选，两个精确岗位，税前人民币月薪不低于 18,000 元，正式全职，排除外包/劳务派遣/固定 996/销售 KPI，最多 10 个，并明确禁止投递和保存画像。确认卡实际只显示杭州、泛化岗位、无正式全职，且把操作禁令混入排除关键词。自然纠正后仍保留旧坏排除并出现重复词。

根因在条件模型和执行链：城市词表/解析没有优先级和宁波；岗位正则只抽取“产品、数据运营”；薪资没有税前维度；没有正式全职字段；宽泛排除提取将“不要替我投递、不要保存画像”当岗位排除；纠正时无条件并入旧 `titleNegative`。执行 Worker 只使用岗位和城市过滤，薪资、雇佣形式及排除条件是否已核实没有来源标记。

## 修复

- `JobDiscoveryCriteria` 增加城市优先级列表、雇佣条件、薪资税前/税后维度和独立操作禁令；确认卡显示全部字段。
- 精确职位从“岗位为/职位为/精确职位”原句提取；城市支持杭州/宁波等多城市并保留 preferred/fallback；人民币“元”自动识别为 CNY；“税前”保留为 `pre_tax`。
- 排除词拆分“和/以及/及”、去重并过滤投递/画像/保存等操作语义；纠正语句明确说“不是岗位排除”时不沿用旧卡的坏排除。
- UI 投影白名单加入新增字段，工具参数描述要求模型原样传递完整条件。
- 新增 `lib/scan/discovery-criteria.mjs`。Worker 在入库前使用确认快照和 `criteriaHash` 过滤标题、地点、薪资下限及明确雇佣条件；无法从岗位详情验证的条件保持 `verification_status=lead`，并在 `source_metadata.criteria_unverified` 标记 `salary`/`employment`，不把未知当作满足。

## 回归证据

新增 `src/__tests__/lifecycle-search-criteria.regression.test.ts`，先红后绿覆盖：模型缩窄参数仍恢复完整原文条件；纠正替换旧坏排除；确认快照 hash round-trip；实际候选按杭州优先/宁波备选、薪资下限、排除项筛选，并给未核实候选保留 lead/来源标记。

精确命令：

```powershell
& .\node_modules\.bin\vitest.cmd run src/__tests__/lifecycle-search-criteria.regression.test.ts src/__tests__/fix12-job-discovery.test.ts src/__tests__/scan-portals-tool.test.ts src/__tests__/job-discovery-agent-evals.test.ts src/__tests__/job-discovery-recall-v4-evals.test.ts src/__tests__/job-discovery-card-render.test.tsx src/__tests__/job-discovery-card-status.test.ts src/__tests__/scan-domestic-filter.test.ts
```

结果：8 个文件、73 项通过。`tsc --noEmit` 通过。相关条件确认卡 UI 回归另有 9 项通过；没有触发真实扫描或写入业务数据。

## 未完成项

主代理需重启隔离 Worker，并在新会话中验证：确认卡逐项展示和 hash、确认后实际 `scan_queue.criteria_json`/Worker 参数与卡片一致、双城优先顺序、正式全职和薪资/排除条件在真实候选上的证据状态，以及操作禁令不产生投递或画像写入。外部平台授权、无结果与来源失败仍属于 planned/blocked，不能由本地条件回归替代。
