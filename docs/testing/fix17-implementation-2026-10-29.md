# FIX-17 会话元数据、撤回与草稿实施记录（2026-10-29）

状态：本轮代码、本地真实浏览器闭环及最终全量已完成：2637 项中 2398 通过、0 失败、239 跳过。原线上失败复验、正式构建和发布仍开放；不能据此宣称全部修复任务或全量线上验收完成。基点为 `9f0fe60`，前一切片见 [10 月 28 日记录](fix17-implementation-2026-10-28.md)。

## 行为变化

- 置顶、取消置顶及删除/恢复先取得服务端成功回执，再更新浏览器投影。HTTP 拒绝或断网会显示错误并保留原状态。按账号、登录代际及会话串行发送元数据操作。
- 服务端在 PostgreSQL 事务与同一行锁内核对 owner、可见性和面试 checkpoint，再修改元数据。隐藏行不接受普通写入；已开始面试仍由引擎维护状态，标题/置顶可独立修改。没有恢复 SQLite 路径。
- 删除保留原会话及正文，返回删除版本和撤回截止时间。恢复必须携带原回执，并由数据库时钟核对五秒窗口；重复删除不延长窗口，过期、重复恢复和旧回执均拒绝。删除版本保留 PostgreSQL 微秒精度。
- 文本、附件字节及输入提示按 owner/session 存入浏览器 IndexedDB，SPA 离页和刷新后分别恢复。IndexedDB 是浏览器草稿存储，与服务端 PostgreSQL 的职责不同。加载完成前输入禁用；读写失败显示明确错误。
- 会话实例按 owner/代际/session 隔离。旧发送失败或 FileReader 迟到结果不能覆盖返回同一会话后输入的新草稿；删除 A 等待列表期间切到 B，旧响应不能强制切走 B。
- 列表刷新只应用最新请求的结果，旧调用者也等待最新快照，避免置顶的迟到响应把已删除会话带回列表。hook 卸载会失效实例和会话代际，旧删除响应不能修改重新打开页面的 URL；新建和交接的全局 URL 操作也拒绝已卸载实例。
- 本轮真实 Chrome 额外复现输入永久禁用：历史写入携带 Next 内部标记，地址栏已更新而 `useSearchParams` 仍指向旧 ID。URL helper 现在只转交自定义状态，由 Next 历史适配器恢复其内部字段，确保框架同步。参考 bundled Next 文档的 Native History API 及当前实现的内部标记分支。

Worker 仍是正文唯一写者；浏览器没有通过批量 PATCH messages 完成删除、恢复或草稿同步。

## 验证层级与证据

所有账号、会话和故障注入均来自本地合成 fixture；独立随机 PostgreSQL 数据库位于专用端口 45441，未访问生产库或 38084。认证边界、浏览器和真实模型证据分别记录。

| 层级 | 覆盖与结果 | 私有证据 |
| --- | --- | --- |
| 真实 HTTP handler + PostgreSQL | 置顶独立 GET、同 ID/正文撤回、重复删除、旧/缺失/过期回执、并发恢复、排队隐藏写入、非法元数据与 checkpoint 边界 | `src/__tests__/fix17-session-mutations.postgres.test.ts`；最终结果见全量 |
| 实际 composer + IndexedDB / 浏览器服务 | A/B 草稿与附件、SPA 卸载、清空文本、跨账号、旧发送失败/附件迟到、请求失败、失败撤回重试、URL 同步；后续增量包含旧列表和卸载竞态 | `.private/fix17/final-boundaries.json`：4 文件、40 项通过；`unmount-race-green.json`：3 文件、38 项通过，重叠用例不累加 |
| 真实 Chrome + Next dev + PostgreSQL | 置顶/取消独立 GET、刷新、清空浏览器状态后重新登录、断网失败反馈及状态保留、A/B 文本/附件、设置页往返、输入解锁、刷新、五秒撤回及原正文独立读回 | 最终 `.private/fix17/browser-reviewed.log`：1/1 通过；批次 `20261029072039870_b86c4243`，8 个候选源码 hash 与工作区一致 |
| 静态检查 | TypeScript 通过；定向 ESLint 0 errors、68 warnings，保留既有 hook 依赖和 unused 警告；补丁空白检查通过 | `.private/fix17/typecheck-release-candidate.log`、`eslint-all-reviewed.log` |
| 最终全量 | **2637 项：2398 通过、0 失败、239 跳过，JSON success=true**；跳过不计为通过 | `.private/fix17/full-suite-release-candidate.json` |

浏览器成功批次中保留 trace、源码快照、初始资料和独立 `browser-evidence.json`；凭据不进入公共文档或提交。该批次未启动 Worker/模型，因为本项不验证生成能力。隔离环境的 profile analyze 无模型配置和外部字体错误单列，未当作本项成功断言或生产新故障。

## 失败到修复的记录

- 删除无服务端回执：`mutations-red.json`；SPA 草稿丢失：`draft-red.json`。
- 删除晚列表抢回选择：`races-red.json`；旧实例发送失败覆盖新草稿：`draft-race-red.json`；修复后 `races-green.json` 通过。
- 首次客户端测试缺少 Dexie 的 fake IndexedDB 配置，属于 harness 错误；`client-red.json` 不当作产品反例。
- 第一次浏览器的“置顶”匹配两条会话，属于 locator 错误，已限定 session ID；保留 `browser-first.log`。
- 第二次浏览器在 B 输入框禁用持续 45 秒真实失败，保留 `browser-second.log`。诊断只在私有快照追加状态日志，`browser-diagnostic*.log` 单独记录，不把带诊断的快照当发布候选。
- URL 状态反例先失败于 `history-red.json`，修复后组件/服务回归通过；最终 Chrome 使用新建且没有诊断改动的源码快照，完成相同切换路径。
- 首轮全量 2635 项：2395 通过、1 失败、239 跳过。失败来自账号清理回归把表数固定为 12；新增草稿表后已改为实际写入并清空当前 owner 草稿，同时独立读回另一 owner 草稿仍存在。`owner-clear-green.json` 4/4 通过，没有通过放宽业务清除断言消除失败。
- 第二轮全量 `full-suite-reviewed-20261029.json` 出现 FIX-08 三项领取/恢复 Run 失败（空 lease 或领取到前一 Run）。同一阶段正在追加会话竞态修复，该轮不作为最终候选验收；这些非会话路径的偶发失败仍保留，未归咎于未经证明的环境原因。后续 `full-suite-final-20261029.json` 2636 项中 2397 通过、0 失败、239 跳过，但仍早于最后的卸载竞态修正，需要以下最终报告确认。
- 独立审查补出的旧列表复活与离页后改写新页面 URL 均有实际失败到修复链：`list-race-red.json` / `list-race-green.json`、`unmount-race-red.json` / `unmount-race-green.json`。没有只靠代码推导宣布已修复。

## 两轴审查

### Standards

初审发现旧实例晚写草稿和删除晚列表改变当前会话两项竞态，均补回归后修复。最终独立审查未发现新增硬标准违例；保留一项非阻断性能建议：逐键保存会重复复制 base64 附件，大附件连续输入可能增加恢复延迟。尚无实测失败，后续性能验收需核对上限场景，不当成已验证无风险。

### Spec

初次增量代理多次收到空任务正文，未实际执行；重新发起独立审查后，发现旧列表复活和卸载后改写新页面 URL 两项 P2，均补真实反例后修复。最终独立 Spec 增量复核通过，0 项新增阻断；审查只读代码与测试，没有替代主流程的实际执行。

## 尚未关闭

- 原线上会话和 38084 正式构建后的复验；本轮没有推送或部署。
- 239 项既有专用数据库/真实模型隔离分支本轮仍跳过，不能推成通过。
- FIX-16 已记录 Next.js 16.4.0 安全漏洞门禁阻断生产构建。本轮没有升级依赖或绕过门禁，正式发布前必须处理并重建。
- FIX-18 起的报告、实体、统计、记忆、账号、交互、协作及 QA/DATA/REL 任务仍按主表推进。
- FIX-08 中间全量出现的 Run 领取偶发失败保留给 Runtime / QA 复核，单次后续通过不能证明其根因已消除。草稿大附件连续输入的性能建议同样保留，不能当成已实测关闭。
