# 模型链与 Provider 降级策略

Type: grilling
Status: open
Blocked by: 02, 04

## Question

决定 ModelGateway 的链式调用与 `switch_provider` 语义，关闭 P0-04：

- 是否引入第二 provider；如果引入，顺序、成本上限、哪些任务允许降级（只读问答 / 写操作 / 面试）。
- `streamChat` / `complete` 必须真正读取 `request.chain` 和 `preferredModel`；链为空、链过滤后无候选时如何报错，不能静默回退到默认 provider。
- `switch_provider` 恢复动作是切换 provider、切换模型，还是删除该动作并只保留 retry。
- 失败分类：429/503/网络/超时/工具协议错误分别是否触发降级；降级是否改变 token/质量策略。
- 验收：provider 失败后能按链切换；单 provider 配置下 `switch_provider` 不再空转；日志能看出实际使用的模型。

## Answer

<!-- 决议 + 链定义 + 对 model-gateway/recovery-supervisor 的改动边界 -->
