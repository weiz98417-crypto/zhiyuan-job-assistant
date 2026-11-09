# Handoff 工具白名单与意图约束安全边界

Type: grilling
Status: resolved
Blocked by: 02

## Question

决定专家交接和跨轮意图约束的权限边界，关闭 P1-07/P1-08：

- `governed-handoff` 的 allowedTools 必须同时满足 agent.toolNames、Run allowlist、contract.routing.allowedTools、contextReadScope；当前为何会多出 `read_file/get_profile/fetch_jd_content` 等工具。
- handoff 恢复时只允许收紧、不允许扩权的校验如何补强；失败时是拒绝交接还是请求新 Run Admission。
- `intent-constraints` 的裸“不”误判如何修；跨轮 `inheritedForbidden` 的解除条件如何明确（用户明确授权 vs 新任务 vs 新 Conversation）。
- 哪些工具属于“读私人资料”，在 handoff/子 Run/受限上下文中必须重新授权。
- 验收：交接后工具集与合同一致；模糊否定不误禁写；现有 4 个 handoff 测试恢复通过。

## Answer

决议（grilling 两轮，用户全部同意；锚定当前代码事实）。证据：[research/handoff-whitelist-current-state.md](../research/handoff-whitelist-current-state.md)。

### Q1=A 白名单权威来源（最小权限）
handoff 白名单 = **调用者显式冻结 allowlist ∩ agent.toolNames ∩ contract 治理 ∩ contextReadScope**（严格交集，交接不扩权）。根因：server-runner:721 用合同 routing.allowedTools（engine 重建的 general_chat 只读宽清单）覆盖调用者窄 allowlist → 隐性扩权。修复权威来源为调用者显式授权。`update_report_metadata` 属 high_risk_write，general_chat 只读治理下非法（仅 jd_evaluation/offer_evaluation）——测试期望它与治理矛盾。

### Q2 恢复只收紧校验
governed-handoff:145 stableJson 全等比较因 engine 注入 conversationConstraints/contextReadScope/重导 allowedTools 改变形状而失败。改为**语义子集校验**：比较 target/taskType/allowedTools⊆冻结集/intentConstraints 更严，排除 engine 派生注入字段；扩权失配→**拒绝交接返回 admission_required**（不崩溃）。

### Q3 裸「不」误判
intent-constraints:112 删除裸 `不` 分支，仅保留明确否定词（不要/禁止/不允许/不得/请勿/不用/无需/别/不再），排除「不一定/不确定/不是/不但」等非否定语境。模糊否定不误禁写。

### Q4 inheritedForbidden 解除（确认现状）
解除仅限用户明确授权（现在/本轮/我明确+可以/允许+写域）；约束按 Conversation 继承（同会话跨轮持续直到明确授权，新会话清零）。新任务同会话不自动解除（防绕过）。

### Q5 私人资料工具（确认现状）
get_profile/read_file/get_report_detail/get_recent_jd_context/analyze_jd_risks 读私人资料（受限 scope 逐来源授权）；fetch_jd_content/decode_black_market_terms 属 PUBLIC_TOOLS 不需私人授权。handoff/子 Run 经交集+逐来源校验只收紧不扩权。

### Q6 测试修正
custom/default 期望 [get_recent_jd_context] 按 A 通过；default_readonly/default_empty 的写工具场景**改用 jd_evaluation 任务类型**（update_report_metadata 合法），期望改为调用者 allowlist ∩ 治理合法交集；general_chat 场景期望只读交集。

### Q7 实现边界
server-runner:721 `toolWhitelist || executionContext.allowlist` → **交集**（contract.routing.allowedTools ∩ executionContext.allowlist，取最窄），调用者授权不被宽清单放大。

### Q8 验收 + 门禁
验收：交接工具集与合同一致不扩权；模糊否定不误禁写；恢复只收紧（扩权→admission_required）；4 handoff 测试修正后通过。测试：修正 4 handoff + 裸「不」回归 + 恢复扩权拒绝回归。边界：server-runner.ts/governed-handoff.ts/intent-constraints.ts/durable-collaboration-runtime.test.ts。门禁：tsc + 定向测试 + 无新增 lint。

### 实现注记（2026-11-09）
- 已落地：server-runner allowlist 交集（合同治理 ∩ 调用者授权，保留 transfer_to_agent/delegate_research 元工具，调用者空清单不收紧）；governed-handoff 恢复语义子集校验（target/task/intentConstraints，排除 engine 注入字段）；intent-constraints 删裸「不」（两处正则）；observationFromError 补 handoff 审计→tool_transient、模型输出空→provider（修票08 unknown→fail 误杀可恢复错误）。
- 测试：custom/default handoff 恢复测试**通过**（最小权限交集生效）；写工具场景改 jd_evaluation（update_report_metadata 合法）+ tools 推导空回退 initialTools。
- **剩余 2/4**（default_readonly/default_empty）卡在受限-scope 引擎重放语义（交接恢复返回 null + 空 completion 重放），超出核心安全范围 → **移交票 19** 单独跟踪。全量无新增确定性回归。
