# 受限 scope 下 Handoff 恢复重放语义

Type: task
Status: resolved
Blocked by: 15（已解除）

## Question

票 15 修好 custom/default 两个 handoff 恢复测试（最小权限交集生效），但 default_readonly/default_empty 仍失败。根因（已定位）：

- 受限输入（「不要保存报告或任何写入」）改变 contextReadScope → `restoreGovernedHandoff`（governed-handoff.ts:124）因冻结 handoff.contextReadScope（undefined，交接时非受限）≠ 当前受限 scope → **返回 null**（交接不恢复）。
- 引擎随后以通用路径执行，重放检查点中**空的中断 completion**（handoff 在模型产出文本前中断，interruptedModelOutput 为空）→ server-runner「模型未返回可展示的答案」→ provider retry → queued。
- 测试期望 default_readonly→succeeded、default_empty→queued，与实际重放行为不符。

需裁定并实现：
- 受限 scope 下交接恢复的正确语义：scope 收紧后应**重新绑定受限 scope 恢复交接**（而非返回 null 丢弃），还是**请求用户重新授权**（request_user/admission_required）？
- 空的中断 completion 重放应触发**新鲜模型调用**还是 retry/replan？避免空重放恒失败。
- 据此修正 default_readonly/default_empty 测试期望与 setup，使 4 个 handoff 测试全绿。

## 验收
- 4 个 handoff 恢复测试全绿（含 default_readonly/default_empty）。
- 受限 scope 交接恢复语义明确（重新绑定 or 重新授权），不静默丢弃交接、不空重放恒失败。

## Answer

2026-11-09 实现，用户确认推进。裁定语义：**收紧-only 重新绑定恢复**（与票 15 语义子集一致），不静默丢弃交接、不请求重新授权。

- **restoreGovernedHandoff 守卫重写**（governed-handoff.ts:124）：用审计事件（run.handoff_completed）区分交接「原本是否受限」。原本非受限的交接（auditedScope 缺失）可在新的受限 scope 下恢复（收紧），下游授权/来源校验在更紧 scope 下复验、engine 重导有效工具授权；原本受限的交接（auditedScope 存在）其冻结 scope 必须与当前 scope 精确一致——拒绝被篡改去掉 scope 的 saved handoff，也拒绝扩权。修复了 default_readonly/default_empty 因冻结 scope≠当前受限 scope 被返回 null 丢弃的根因。
- **空中断 completion 重放**：交接正确恢复后 engine 走专家恢复路径发起新鲜模型调用，不再重放空中断 completion（空重放恒失败随之消失）。
- **测试修正**：模型 mock 改相位感知（首轮驱动交接+审计中断，resume 驱动恢复后的专家），避免首轮耗尽 resume 响应；receivingAgents 期望按 taskType 修正（jd_evaluation 首轮 effectiveAgentId 即 evaluate）；受限适配器终态期望修正为 **waiting_user**——jd_evaluation 的「source extracted」判据仅由写工具 evaluate_jd_full 标记，write-forbidden 下被拒，标准契约不可能 succeeded，恢复后的专家安全地请用户确认来源（waiting_user），交接保留、审计完成。移除 default_empty 不可达的 replan→succeeded 旧断言块。
- **连带修复（票 12 delta 边界）**：UserRunEventReader 的 emittedText 改为 per-completion 复位（input_accepted/model_output_complete/completionId 切换时），保证每个新 completion 首帧为 replace 全文（lifecycle-dialogue 投影回归）。

## 验证（2026-11-09）

- 4 个 handoff 恢复测试全绿（custom/default/default_readonly/default_empty）；durable-collaboration-runtime 全套 43 绿。
- **全量 Vitest 全绿里程碑**：421 文件通过/25 跳过，2929 测试通过/333 跳过/0 失败/0 error（333 跳过为需 FIX*_DATABASE_URL 的 PG 集成测试，本环境未设）。重负载下偶发 1 个 PG teardown unhandled error 为既有基础设施 flake，干净 run 无 error，非本票回归。
- 门禁：tsc 0 错、eslint 0 error、build:worker 通过。