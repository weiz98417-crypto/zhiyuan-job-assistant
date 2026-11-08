# 死代码、旧 Loop 兼容层与 Lint 清理

Type: task
Status: open
Blocked by: 02

## Question

在全量修复进入收尾前，清理不再需要的旧浏览器 loop 残留和维护噪声：

- 评估并删除/保留：`/api/agent/think`、`/api/agent/chat`、`/api/chat/stream`、`/api/agent/orchestration`、`/api/agent/context` 的路由代码；`orchestrator/client.ts`、`runtime-adapter.ts`、`agent/context.ts`、`/api/agent/feedback`。
- 确认旧 `<<TOOL>>` prompt、`buildToolListForLLM` 等不再被任何生产路径引用；清理注释中的 client-runner 误导。
- 修复 `use-agent-conversation.tsx:943` 的 `react-hooks/refs` error 和本阶段新增的 unused/deps warning；不要用全局禁用规则掩盖。
- 更新架构/历史文档中仍声称“浏览器拥有 loop”的段落，标注 superseded。
- 验收：无新增 dead import；lint error 0；文档不再指导使用已删除路径。

## Answer

<!-- 完成时填写：删除清单、保留的兼容层及理由、lint 结果 -->
