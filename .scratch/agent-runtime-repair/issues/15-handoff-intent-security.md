# Handoff 工具白名单与意图约束安全边界

Type: grilling
Status: open
Blocked by: 02

## Question

决定专家交接和跨轮意图约束的权限边界，关闭 P1-07/P1-08：

- `governed-handoff` 的 allowedTools 必须同时满足 agent.toolNames、Run allowlist、contract.routing.allowedTools、contextReadScope；当前为何会多出 `read_file/get_profile/fetch_jd_content` 等工具。
- handoff 恢复时只允许收紧、不允许扩权的校验如何补强；失败时是拒绝交接还是请求新 Run Admission。
- `intent-constraints` 的裸“不”误判如何修；跨轮 `inheritedForbidden` 的解除条件如何明确（用户明确授权 vs 新任务 vs 新 Conversation）。
- 哪些工具属于“读私人资料”，在 handoff/子 Run/受限上下文中必须重新授权。
- 验收：交接后工具集与合同一致；模糊否定不误禁写；现有 4 个 handoff 测试恢复通过。

## Answer

<!-- 决议 + 白名单交集规则 + 意图约束状态机 -->
