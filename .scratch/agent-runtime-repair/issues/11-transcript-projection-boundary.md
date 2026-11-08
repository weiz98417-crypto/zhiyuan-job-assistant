# 前端投影边界：Transcript 与 Admin/Status 分离

Type: grilling
Status: open
Blocked by: 10

## Question

决定“什么内容可以进入用户 transcript”，关闭 P1-01/P1-13 的用户可见面和 A4–A6 的后续边界：

- run 状态、snapshot、event cursor、恢复动作、暂停/取消回执、review 结果是否一律只进状态条/管理后台，不进入 assistant 消息。
- 内部失败（工具连续失败、达到迭代上限、模型截断、协议不完整、定位 grounding 失败）在 transcript、status、admin 三处的展示规则。
- 引入 audience 标记（user_transcript / admin_evidence / hidden）还是继续用字符串/工具名过滤；如何兼容旧消息。
- 失败 run 的用户安全提示：完全静默、状态条提示，还是一条通用 assistant 文案；如何避免“先闪现再清空”。
- 验收：转写里不出现 run id/快照/游标/内部诊断；真实最终答案和用户需要的卡片保留；旧消息重放不复活失败气泡。

## Answer

<!-- 决议 + audience schema + 兼容策略 -->
