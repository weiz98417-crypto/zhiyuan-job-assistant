# 票 11 研究：Transcript 投影边界现状

日期：2026-11-09。研究代理盘点 + 主代理抽查核实（safeMessage/defer_switch/receipt/正则均逐行确认）。

## 1. 投影层

- surface-projection.ts：SurfaceAudience 7 值（user_transcript/admin_evidence 等，:7-14）仅挂 AgentSurfaceEvent；工具投影=工具名白名单+payload 类型白名单+字段白名单+敏感正则；projectAgentMessages(:273-308) 对 assistant 做 safeAssistantText 并丢 run-terminal:/agent_run_status/内部失败文案。
- assistant-text-projection.ts：字符级扫描剥 INTERNAL_TAGS/DSML/tool-call JSON；凭据正则→"已隐藏内部内容"；无 audience。
- run-recovery-message.ts：isInternalFailureNotice ≈20 条**前缀正则**(:4-6)；ensureTerminalRunFeedback 只删不注入；buildRunRecoveryMessage/upsert **生产死代码**（仅测试引用）。
- item-projection.ts：Assembler 累积原始文本再投影；surfaceEvents() 算 audience **全仓零调用**；Projector 内部文案删 item、tool_error 丢弃、卡片需 artifact 校验。
- run-event-projection.ts：lifecycle 白名单（run.response_failed→{}）；text 内部文案置空；未知类型只留 type。

## 2. 消息类型与状态文本来源

- AgentMessage（types/index.ts:872-884）**无 audience 字段**；ConversationItem 只有 displayState。
- appendAssistantStatusMessage 已纯 toast（use-agent-conversation.tsx:812-814）；暂停/取消/撤销回执不入 transcript。
- **例外**：defer_switch 把 admission.safeMessage 写本地 assistant 气泡（:1540-1555）；worker 把 contract safeMessage 作为 assistantText 落库（engine:1180-1184）。

## 3. 持久化与重放

- worker 唯一写者：finalizeStoredCompletion→saveConversation；写前删失败 assistant、全体 assistant 过 projectAssistantText，**不过 isInternalFailureNotice** → 部分内部文案落库。
- 重放：/api/sessions 读出口投影；mergeServerTranscript 自身不过滤，靠上游投影挡；旧内部文案不会复活（只要投影挡住）。

## 4. 内部失败展示

- 工具连败/上限：yield error→recoverable→publishText("",true)+interrupted；恢复决策进 recovery_decided/checkpoint；终态只留 userSafeSummary；transient 无气泡，状态条"恢复中"。
- 截断/协议：AssistantOutputError→rejected→run.response_failed 带诊断；**前端忽略该事件**（hook:666 只处理 ui_event）。
- 终态失败：ensureTerminalRunFeedback 只删旧泡 → transcript **静默**，状态条消失。
- 闪现再清空：流式先发 partial，终验失败 publishText("",true)→SSE replace→客户端 splice 已渲染消息（hook:700）。

## 5. 泄漏点清单（核实）

1. runReceipt 暴露 snapshotVersion/eventCursor/fencingToken/executionEpoch/ownerId/heartbeatAt/leaseExpiresAt/wakeAt（run-receipt.ts:22-45）。注意 eventCursor 是票 10 重连续接必需。
2. contract safeMessage 部分命中读侧正则（"本轮未能生成有效的定位回答"），部分不命中（"还没有完成持久化校验"等，task-contract.ts:520/522）→ 可进 transcript。safeMessage 实为混合体：含合理用户引导（"请补充JD正文"）+ 内部术语。
3. defer_switch 本地气泡入 transcript（hook:1540-1555）。
4. interview_score.review 用户可见（业务确认对象）；定位审阅含 reviewId/evidenceId 追加进答案（业务对象）；admin review 不入 transcript。
5. 工具条状态名"自愈中/需工程处理/已回滚"（AgentRunToolbar.tsx:23-28）——状态条允许，transcript 不允许。
6. 前缀正则枚举脆弱：新文案变体即穿透；merge 层无兜底。

## 票 11 决策点

1. 强制架构：写时纪律 + 读时投影兜底 vs audience 字段落库。
2. safeMessage 分类：needs_input（业务引导，可落库）vs internal_failure（只进证据）。
3. 内部文案登记：结构化标记（生成源注册）vs 继续前缀正则。
4. 用户 payload 元数据：剥诊断字段（fencing/epoch/owner/lease/snapshot），留功能 ID（runId/gateId/eventCursor）。
5. 失败终态用户回执：静默 vs transient toast（run.response_failed 接线）。
6. defer_switch 本地气泡逐出 transcript→toast。
7. 流式先发后清：保留增量 + 清空时 toast 解释 vs 验证后才发布。