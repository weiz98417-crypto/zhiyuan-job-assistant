# 上下文压缩与 Token 预算策略

Type: grilling
Status: open
Blocked by: 05

## Question

决定长会话的上下文裁剪策略，关闭 P1-03：

- token 估算是否改用 provider usage 或分词器；中文、英文、图片分别如何计入；图片 token 预算如何留出。
- 48k 字符（引擎）与 64k“tokens”（loop）两层阈值是否统一；是否按模型真实 context window 配置。
- 压缩粒度：按完整 Conversation Turn / assistant-tool 成对保留，还是当前按字符尾部截断；如何保留最新用户请求和任务契约。
- `ctx.slice(-15)` 是否删除；工具结果如何摘要而不丢关键证据。
- 验收：长会话不丢最新任务与工具对；不会因误估算过早压缩；图片/长工具结果有明确预算。

## Answer

<!-- 决议 + token 预算表 + 压缩算法边界 -->
