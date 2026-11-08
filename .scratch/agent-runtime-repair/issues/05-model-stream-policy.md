# 模型流策略：超时、增量输出与截断回答

Type: grilling
Status: open
Blocked by: 02, 03

## Question

决定 Agent 模型调用的流式契约，关闭 P0-01/P0-02/P0-03：

- 连接超时、空闲超时、总时长上限分别如何设置；`AbortSignal.timeout` 是否只覆盖连接，正文读取如何避免 60s 绝对截断。
- 是否改为真正的增量流：`parseToolCallStream` 边读边向引擎/前端发 text delta，而不是整条读完再返回；如何保持现有 `textMode: replace` 投影和工具调用重组。
- `finish_reason=length` 时保留已生成内容还是整段丢弃；如何标记截断并避免触发整轮恢复。
- 超时/中断时是否 `reader.cancel()`，以及如何避免把半截工具调用当完整调用执行。
- 验收：长回答不再被 60s 截断；模型卡顿时按 idle timeout 快速失败；部分回答有明确截断状态。

## Answer

<!-- 决议 + 选择理由 + 对 server-runner/model-gateway 的改动边界 -->
