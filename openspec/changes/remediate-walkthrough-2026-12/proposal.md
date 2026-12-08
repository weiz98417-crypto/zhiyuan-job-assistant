# Proposal: remediate-walkthrough-2026-12

## Problem Statement

2026-12-06 的全功能走查在本地生产构建上跑出 136 个 agent run，结论是：**单点功能大多能用，但“用户最常做的四类任务”全部走不通**（JD 评估、Offer 对比、保存画像、登记投递），并且存在一个会让全体用户 Agent 停摆的 P0。事故报告与证据见 `docs/testing/walkthrough-full-product-2026-12-06.md`。

这些失败不是零散的按钮缺陷，而是六条共享链路上的结构性缺口：

1. **契约不落地**：`clarify_or_gate` 只是阶段名字符串、没有执行器；`requiresClarification` 在 envelope 路径恒 false；明确的写指令（登记投递、保存画像）被判成 `read_only` 闲聊。
2. **校验器与事实源脱节**：JD 事实校验的输入里没有 JD 原文，把“JD 要求硕士/Python”当成“本人声称具备”，导致真实缺口无法表达、任务被反复拒绝。
3. **失败不可观测**：`.catch(() => "")` 吞掉 PDF 抽取异常、解析失败丢弃原始返回、错误归类只认英文关键字、原始工具结果对用户隐藏。
4. **状态机不闭环**：导入成功判失败、`guidedSession` 写进去出不来、暂停不中止在途执行、取消不终态化、Worker 领取循环被单个任务带走。
5. **检索/绑定靠“最近一份”与整句回退**：Offer 对比读不到已存在记录、岗位关键词回退整句、画像为空也照出确认卡。
6. **前端投影重复**：乐观消息与服务端转录合并失败、同 id 消息重复、气泡累积、无断流与跨标签状态。

## Solution

按“修复单元”推进，先止血后治本，每个单元都有可机器判定的验收：

- **P0 止血**：Worker 领取循环按任务隔离异常；暂停真正 abort 在途执行；入口致命错误 `process.exit(1)`。
- **文档第一公里**：修构建让文字层可用，去掉静默吞异常；按已定决策以 PaddleOCR 取代 MinerU；放宽对话上传类型。
- **写入通道**：admission 把“明确写动作”转成确定性 command，写权限由 command 决定并与审批 gate 配合。
- **工具语义拆分**：`mine_profile` 的“引导问答”与“写入”分成两种风险等级，引导态可退出。
- **校验器接线**：事实校验以 JD 原文为独立输入并排除 JD 子句；失败必须带缺口与下一步，且可诊断。
- **条件解析**：职称白名单、薪资运算符、控制句与排除词分离、雇佣形式字段全链路打通。
- **投影与错误态**：单一 reducer + 稳定 id 去重；失败/断流/无权都有明确状态。

## User Stories

1. As a 求职用户，I want 上传 PDF 简历就能被读到，so that 我不用再手工粘贴一遍。
2. As a 求职用户，I want 粘贴一份 JD 就能拿到评估报告，so that 我能判断值不值得投。
3. As a 求职用户，I want 说“帮我登记这条投递”就真的写进去，so that 我不用去另一个页面重复录入。
4. As a 求职用户，I want 说“记住我的底线”就真的存进画像，so that 后续推荐能按我的约束来。
5. As a 求职用户，I want 搜岗位时“22K 以上”“只看全职”被原样理解，so that 我不会拿到错的条件。
6. As a 求职用户，I want 任何失败都告诉我缺什么、怎么继续，so that 我不会反复重试同一个死路。
7. As a 运维者，I want 单个任务出错不会让 Worker 静默僵死，so that 一个用户的异常不会影响所有人。
8. As a 开发者，I want 引导问答与写入是两种工具语义，so that 多轮引导不会被“高危写入未读回”判死。
9. As a 开发者，I want JD/简历校验能区分“JD 要求”与“本人主张”，so that 真实缺口可以被如实表达。

## Implementation Decisions

- Worker：`runForever` 内部对每个任务 `catch`；`runOnce` 的 catch 分支遇到 `Stale Agent Run owner` 静默返回，不再写事件；暂停路径把 abort signal 传给引擎；入口失败 `process.exit(1)`。
- 文档：`next.config.ts` 将 pdfjs 相关包移出打包（或显式产出 worker 资产）；`extract-resume-document` 不再 `.catch(() => "")`，改为记录并映射真实错误码；MinerU 适配器替换为 PaddleOCR（复用错误码与超时封装）。
- 写入通道：新增 `command` 判定层（明确动作 → `track_application` / `update_application_status` / `mine_profile` 等），合同 `writeScope` 由 command 决定；模型改写参数由 gate 冻结。
- 工具语义：`mine_profile` 拆为 `guide_profile`（只读/提问）与 `save_profile`（写入 + 读回）；引导态持久化到 `agent_state_json.guidedSession` 并提供清除命令。
- 校验：`findJDEvaluationContradictions(report, cvText, jdText)`；JD 子句在比对前剔除；缺口表达允许“材料未记载 + 需核实”；失败对象带 `finishReason`、`contentLength`、`contentHead`（截断脱敏）。
- 条件解析：职称词表外置；薪资支持“以上/至少/不低于 → 仅下限”；`detectNegatedWriteIntent` 结果参与条件提取；新增 `employmentForm` 字段并在扫描过滤中使用。
- 前端：以稳定 `itemId` 合并、失败时以服务端转录为准；终态（succeeded/failed/cancelled）统一文案与按钮状态。

### 已定产品决策（2026-12-06）

- **JD 入库与评估解耦**：支持“只存不评”；`/evaluate` 提供粘贴/OCR/链接入库，评估是可选的下一步。
- **Offer 对比成员落库**：`offer_comparison_members` 唯一约束 `(user_id, offer_id)`、重复加入幂等；对比表固定六维（确定现金、浮动项、公积金、工作制、地点、风险/待核实），未知显示“未知”。
- **扫描结果三态**：`matched` / `empty` / `failed` 分别计数展示；完成即进入完成态；兜底扫描超时默认 120s 可配并单独说明；用户手动补充的岗位标注“手动补充”，不冒充搜索结果。
- **否定优先**：“不要保存 / 仅本次会话使用”在会话内持续生效直到用户明确改口；显式“请记住”可覆盖但需确认。
- **会话切换不触发画像分析**：画像更新只由显式请求或首条实质消息后 ≤1 次/24h 幂等触发；`history_json` 幂等，空账号不建行。

## Testing Decisions

- 每条修复配一条“首败可复现”的回归：先用当前证据构造失败用例，再断言修复后通过。
- 机器判据优先：金额、状态、行数、版本号、hash、事件存在性由独立断言校验，不交给模型裁判。
- E2E 使用真实 Chromium + 真实 PostgreSQL；禁止 seed 业务数据拼通过。
- 验收以“用户可见结果 + 独立读回”为准，不以工具返回 success 或接口 200 为准。

## Out of Scope

- 语音（本轮明确不测）。
- 真实招聘平台的反爬对抗与来源选择器重写（只记录现象与需决策项）。
- 修改线上部署或数据；本规格只覆盖代码修复与本地验收。

## Further Notes

- 子 issue：#4–#15（父 issue #3）。
- 已知 8 条历史失败中，参考简历保存与面试持久化已修复；本规格不重做，只保留回归。
- **归档前置已处理**：主 spec 中误留的 delta 头（`## ADDED Requirements` 等）已机械归一为 `## Requirements`，`## REMOVED Requirements` 段落已删除（81 个文件）；本 change 涉及的 8 个能力已补 `## Purpose` 并通过 `openspec validate <cap> --type spec`。仓库其余能力仍缺 `## Purpose`（`openspec validate --specs` 仍会失败），属独立清理项，不阻塞本 change。
