# NAT-05 跨 Run 禁写约束修复

2026-11-05；本地工作树修复，未提交、推送或部署。真实界面验收由生命周期主执行记录单独登记，本报告不将自动测试计为冷启动主线通过。

## 首败、根因与影响

会话 13/18 已有首败证据表明：首轮禁止画像/长期记忆保存时 `routing.intentConstraints.writePolicy=forbidden`，后续新 Run 变为 `allowed`。既有审计未发现已查询业务表的真实越权新增，因此问题是权限合同丢失，不能写成已证实越权落盘。

确定根因：HTTP admission 仅接收非终态 active Run；新的 Run 没有读取已完成 Run 的用户约束。Worker 原来仅合并本 Run 的 target 和 pending input，不从同 owner、同会话的持久输入重新建立权限。画像采集另有跨轮策略，但它用单个 blocked 布尔值处理画像和记忆，后来授权画像会同时放开长期记忆。

最小 admission 回归先红：两个用例分别观察到普通续轮 `allowed/noProfileWrite=false`，以及“现在允许保存画像，但长期记忆仍不要保存”被全文否定目标推断误判为仍禁画像。采集策略的新增逐域回归也先红：实际放开四个域，预期仅 `profile_signal/profile`。

## 修复

- 新增 `runtime/conversation-intent-constraints.ts`，从服务端 owner/conversation 范围内的持久 turn 输入按序恢复约束；HTTP 新 Run 和续轮 admission 均使用它，不接受客户端权限声明。历史输入查询本身涵盖已完成 Run，并不限于最近一段模型上下文。
- Worker 在执行前使用 `listContextInputs` 的持久输入恢复权限，再叠加已有合同约束；普通续轮、Worker 重建和模型重新分类不放宽禁令。隐藏输入不作为公开会话授权来源。
- 禁令持续到明确授权；授权仅解除指定域。全局禁写后的画像授权保留其他域禁令，画像授权不会开放长期记忆。引用/代码块/明确材料前缀里的授权措辞不作为新授权。
- `profile-signal-capture-policy.ts` 分别管理画像/信号与记忆候选/索引域；`agent-memory-source.ts` 的会话和信号来源准入现在检查记忆域，而非用画像采集许可代替记忆许可。
- 否定句已有记忆/报告等独立目标时不再反推为画像禁令；无目标“不要保存”等命令保留全局禁写。`writeScope=[]` 的只读操作不因通用写入审批约束获得空审批 gate。

## 验证

以下命令在当前本地工作树执行，12 文件 123 项通过：

```powershell
npx vitest run src/__tests__/lifecycle-intent-persistence.postgres.test.ts src/__tests__/profile-signal-capture-policy.test.ts src/__tests__/agent-intent-persistence.regression.test.ts src/__tests__/fix11-write-approval.test.ts src/__tests__/agent-intent-write-boundary.regression.test.ts src/__tests__/durable-agent-run-routes.test.ts src/__tests__/agent-run-admission.test.ts src/__tests__/intent-envelope.test.ts src/__tests__/agent-positioning-worker-confirmation.test.ts src/__tests__/career-positioning-natural-worker-save.test.ts src/__tests__/lifecycle-profile-tool-governance.postgres.test.ts src/__tests__/profile-signal-capture-context.test.ts
```

独立 PG 用例使用 `createPostgresFixture` 在专用 45441 实例创建独立临时数据库，保留生命周期原库不变；经原始 SQL 读回已完成 Run 后新合同的禁写字段，以及画像单独授权后剩余 `memory_candidate` 禁令。记忆 source 读取被拒；错误 owner 同样被拒。检查 `profiles/profile_signals/memory_admission_candidates/memory_facts/memory_episodes/memory_items/memory_chunks/memory_fact_chunks/memory_evidence` 本用例 owner 的行数均为零。该测试没有调用外部模型或索引 provider，不能据此宣称所有异步记忆写路径已实测。

最后单独扩展上述 PG 所查表及跨 owner 断言后，该 PG 文件 1/1 再次通过。TypeScript 检查当时仅报其他并行改动 `interview-feedback-projection.regression.test.tsx` 的可选 `scoreArtifacts` 访问；NAT-05 文件未见类型错误，最终全项目结果应由主执行者在合并并行改动后重跑。

## 状态与剩余验收

状态：本地修复及上述回归 pass，真实 UI 验收 planned。须重建并重启 Worker 后再测新业务输入；旧 Worker 不包含本报告修复。

真实 UI 需核验多独立 Run 的用户原文和服务器合同、刷新/重登后的禁令、画像单独授权/记忆单独授权/撤回、另一账号隔离，以及独立业务表读回。正常聊天转录和运行审计允许保存，不等同于长期画像/记忆。尚未验证后台并发候选/事实/索引任务的所有延迟/撤回竞争，本次不扩大既有结论。
