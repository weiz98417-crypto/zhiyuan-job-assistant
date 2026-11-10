# 死代码、旧 Loop 兼容层与 Lint 清理

Type: task
Status: resolved
Blocked by: 02（已解除）

## Question

在全量修复进入收尾前，清理不再需要的旧浏览器 loop 残留和维护噪声：

- 评估并删除/保留：`/api/agent/think`、`/api/agent/chat`、`/api/chat/stream`、`/api/agent/orchestration`、`/api/agent/context` 的路由代码；`orchestrator/client.ts`、`runtime-adapter.ts`、`agent/context.ts`、`/api/agent/feedback`。
- 确认旧 `<<TOOL>>` prompt、`buildToolListForLLM` 等不再被任何生产路径引用；清理注释中的 client-runner 误导。
- 修复 `use-agent-conversation.tsx:943` 的 `react-hooks/refs` error 和本阶段新增的 unused/deps warning；不要用全局禁用规则掩盖。
- 更新架构/历史文档中仍声称“浏览器拥有 loop”的段落，标注 superseded。
- 验收：无新增 dead import；lint error 0；文档不再指导使用已删除路径。

## Answer

2026-11-09 完成。用户裁定 legacy 路由**保留 410 桩**。

**删除清单**
- `src/lib/agent/runtime-adapter.ts`（CurrentOrchestratorRuntimeAdapter，54 行）+ `src/__tests__/agent-runtime-adapter.test.ts`：生产零引用（仅其测试 import 该模块路径），死代码。

**保留的兼容层及理由**
- legacy 路由 think/chat/chat-stream/orchestration/context + `legacy-loop-guard.ts` + `context.ts`/`buildToolListForLLM`：ADR-0023 有意保留的门控 410 诊断桩（`AGENT_LEGACY_LOOP_ENABLED` 生产默认关，返回「请用 /api/agent/runs」），有 legacy-loop-disabled/fix16-answer-routes/agent-context-server 测试守护；`buildToolListForLLM` 经 legacy context 路由的 assembleContext 存活。用户确认保留。
- `orchestrator/client.ts`：导出 `ClientAgentDefinition` 仍被 use-agent-conversation 的 activeAgent state 使用（活类型），保留。
- `<<TOOL>>`：生产 prompt 已无残留（agent-loop-remnant-guards 测试守护）；assistant-text-projection 中的 <<TOOL>> 是活的输出剥离安全投影，保留。

**Lint 修复（不用全局禁用）**
- `use-agent-conversation.tsx` 的 react-hooks/refs render 期 ref 读取 error：新增 `createdHandoffSessionId` state 镜像（随 ref 写入同步），conversationReady 改读 state；保留 ref API（page.tsx 命令式消费不变）。
- `agent-input-delivery-boundary.regression.test.tsx` 的 compiler「reassign/modify outer value」error（基线已有）：BoundaryChat 改本地 value + useEffect 捕获到 holder（compiler 允许 effect 改外层值），断言读 holder.current。
- 结果：全仓 **0 lint error**（346 警告均为基线已有，本阶段未新增）。

**文档**
- docs/evolution/06-前端架构设计.md、11-Agent聊天页-完整功能拆解.md 顶部加 Superseded 横幅（指向 ADR-0023/0026 + doc 28，声明浏览器不再拥有 loop）；18-服务端Agent-Loop.md 已有横幅。

**验证**：受影响 hook/legacy/context/orchestration 套件 55 测试绿；input-delivery-boundary 2 绿；tsc 0 错；build:worker + Next build 通过；全仓 eslint 0 error。
