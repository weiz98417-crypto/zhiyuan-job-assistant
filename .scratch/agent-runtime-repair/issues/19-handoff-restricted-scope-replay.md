# 受限 scope 下 Handoff 恢复重放语义

Type: task
Status: open
Blocked by: 15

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

<!-- 决议 + 受限 scope 恢复语义 + 测试修正 -->