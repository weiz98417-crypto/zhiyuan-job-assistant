# 数据库连接池与事件读取性能

Type: grilling
Status: open
Blocked by: 10

## Question

决定事件与运行状态的数据库访问边界，关闭 P1-11/P1-12：

- `POSTGRES_MAX_CONNECTIONS=5` 是否按进程拆分（web / worker / observer）；是否增加 `statement_timeout` / `query_timeout` 和慢查询日志。
- `listAllRunEvents` 每次启动/恢复全量分页是否改为按 cursor/checkpoint 增量读取；事件保留策略与归档。
- `UserRunEventReader` 的 80k rawText 是否每次重发全文；是否改为 delta 或前端按 item 累积。
- `waiting_user`/SSE 轮询与普通 API 是否共享连接池；是否需要为事件通道保留连接或使用 LISTEN。
- 验收：长 run/多恢复时事件读取不再线性增长；池满时请求有明确超时与降级；SSE 不吃掉普通 API 的连接。

## Answer

<!-- 决议 + 池/超时参数 + 事件读取方案 -->
