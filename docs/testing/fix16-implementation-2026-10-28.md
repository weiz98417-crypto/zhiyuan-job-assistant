# FIX-16 实现与验证记录（2026-10-28）

状态：代码、受控协议回归和隔离浏览器链路已实现；发布和真实线上验收仍开放。不得据此宣布全部修复任务完成或关闭原生产 Session575。

## 实现范围

- `assistant-text-projection.ts` 统一扫描正文中的 think/reasoning、XML/两种 DSML 及工具 JSON；跨字符分片使用原文累计后重新投影。JSON 字段顺序及嵌套的 native function 结构不影响识别，代码围栏、缩进代码、跨行 code span、引用和普通业务 JSON 保留。
- `dsml-tool-calls.ts` 从完整协议块解析调用。XML 参数及 JSON wrapper 均可执行；截断、错嵌套、有效块混入坏块、非对象参数整批拒绝，避免先执行部分动作。
- 历史消息、实际 React 渲染、ConversationItem、恢复的 safeView、消息快照、子 Agent 展示字段和 durable UI event 共用安全投影。恢复的旧 `after_model` 若只有协议或凭据，不得沿用历史 success。
- SSE 重连从事件前缀恢复协议状态，向客户端发送安全累计文本和 `textMode=replace`，避免从协议中段续传泄露或重复拼接。每个 SSE 连接保留 reader/cursor，此后只读增量；独立 HTTP polling 请求仍需重建前缀。非 UI 事件仅公开必要生命周期字段，内部审计 payload 不透传。
- `/api/agent/chat`、`/api/agent/think`、`/api/chat/stream` 补齐最终出口。旧入口先累计完整模型文本再投影；被过滤为空、敏感或无效的输出进入错误路径。`think` 的合法原生工具调用可与隐藏推理并存；凭据仍拒绝。带 mode 的旧聊天请求直接调用对应 handler，不在委派失败后退回另一条未过滤路径。
- Worker 先投影再计算答案完成条件，不用“操作完成”替代空输出。凭据素材仅使用无效 dummy 字符串；本轮没有使用真实密钥作输出测试。

## 证据层级

| 层级 | 观察与证据 | 限制 |
| --- | --- | --- |
| 确定性输出与 Runtime 回归 | `agent-surface-projection`、`agent-runtime-protocol-regressions`、`server-agent-loop-gate`、`durable-orchestrator-engine`、`agent-assistant-shell`、session/readback/identity 等测试 | 包括逐字符流、分页重连、空 replace、坏协议、代码和历史；不是模型语义质量评分 |
| HTTP handler | `fix16-answer-routes.test.ts` 实际调用三个 POST，模型网络边界提供受控碎片及 JSON fallback；`agent-stream-fix` 保留取消回归 | 不替代浏览器和 Worker 证据 |
| 实际 PG 工具 | `fix16-answer-projection.postgres.test.ts` 在 45441 随机独立库执行真实 governed `read_file`，读到已保存简历，校验执行归属回执、PG attempt 和下一轮模型请求 | 模型响应受控，工具/仓库/PG 不替换；不连接生产库 |
| 隔离浏览器 + Web + Worker + PG | `tests/fix16-answer/answer-projection.e2e.ts`；最终批次 `.private/fix16/20261028143507068_cf343812/`，1/1 通过 | 系统 Chrome，独立候选副本和数据库，受控 provider；不是 38084 或真实模型质量验收 |

浏览器实际完成登录、脏历史正文/代码渲染、刷新、三路 HTTP 流输出、创建会话与 Run、真实 Worker 执行 DSML read_file、正确工具卡及答案读回、页面刷新。`answer-evidence.json` 和 e2e `report.json` 保留批次、源码 hash、Run/Session 和实际回包。首次浏览器尝试的最后一个选择器匹配两个 assistant 节点而失败，修正为按答案内容核对唯一节点后复跑；首败 trace 保留在前一批次，没有改成跳过。

## 验证结果

- TypeScript 最终检查通过：`.private/fix16/typecheck-final.log`。
- 定向 ESLint：0 errors，3 个既有 unused warning；补丁空白检查通过。
- Worker 最终生产构建通过：`.private/fix16/build-worker-final.log`。
- Web 构建完成编译、类型检查及 146 个页面生成，最终因 Next.js 16.4.0 的已知安全漏洞门禁退出；复试仍退出，不能记为生产构建通过。证据：`.private/fix16/build-production.log`。需在 REL-01 前处理依赖安全升级及完整构建，保留原有 middleware 和动态文件追踪 warning。
- 全量首轮：2600 项，2358 passed、3 failed、239 skipped。失败是未配置系统 Chrome 的真实 PDF 分支、混合协议修正前读取的测试版本，以及空答案错误文案断言；已分别配置专用浏览器、修正协议和保持明确 error 语义。
- 第二轮全量：2602 项，2362 passed、1 failed、239 skipped；唯一失败为生产 incident 清单仍引用旧测试标题 `empty response`，已改为实际空答案反例的完整标题，没有放宽断言。
- 最终全量：2602 项，2363 passed、0 failed、239 skipped，报告 `success=true`；证据为 `.private/fix16/full-suite-reviewed.json`，定向最终 13 文件 189 项也全部通过。239 个专用数据库/真实模型分支沿用原隔离门禁，不能计为通过。

## 两轴审查

### Standards

独立审查先后发现 JSON 首键依赖、JSON wrapper 残留校验冲突、SSE 反复全历史读取、嵌套原生工具 JSON 漏出，以及隐藏推理阻断合法原生工具调用；均补反例后修正。最终 Standards 复核 0 项新增阻断，未修改文件。

### Spec

独立审查发现三个 HTTP 出口遗漏、合法 CommonMark 代码误删、JSON 字段顺序/嵌套结构遗漏、混合坏协议部分执行等；均处理并复跑。最终 Spec 复核无新增阻断，定向 4 文件 62 项通过；全量仍由主流程独立核对。

## 剩余边界

本轮不将“脚本未执行”的受控渲染观察升级为已证实 XSS，也不承诺防御全部未知协议变体。旧入口完整缓冲会增加其首次可见正文延迟；当前 Agent 的主要执行者仍是 durable Worker。真实模型至少两次独立运行、原线上失败会话复测、其他任务/设备/数据处置，以及安全升级后的发布构建继续列为开放项。本轮实现及验证记录整理为本地提交，未推送或部署；下一项为 FIX-17。
