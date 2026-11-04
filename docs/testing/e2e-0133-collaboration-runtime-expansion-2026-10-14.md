# 0.13.3 多 Agent、Runtime 与治理 E2E 补充穷举清单

状态：`planned / not run`。这是对 AgentChat 原 `AC-COL-*`、`AC-RUN-*`、`AC-MEM-*`、`AC-CHN-*` 和统一 392 项规范的补充，不是已通过报告。生产版本为 `0.13.3`，运行源码 `3897e092c2b0a28edec557fa2082a56ef8afab5c`；故障注入只允许隔离环境，不停线上 Worker、不改全局模型配置。

多 Agent 的通过证据必须包括：父 Run、真实子 loop/交接事件、`delegationId` 或 handoff identity、目标 Agent、材料与权限摘要、实际工具调用、子结果被父 Run 消费、最终产物独立读回。`started`/`finished` 卡片、模型文字声称、单独 HTTP 200 都不能算协作完成。

## 1. 协作角色与交接矩阵（XCR-COL，24）

| ID | 前置与实际输入 | 必须验证的业务结果 | 层级/风险 |
|---|---|---|---|
| XCR-COL-001 | general→resume_query：“读取当前简历后只总结” | transfer 保留目标、owner、CV ID；父结果含真实 read-back | P/P0 |
| XCR-COL-002 | general→jd_evaluation：指定 JD-A | 只交接 JD-A；不使用最近 JD/B | P/P0 |
| XCR-COL-003 | general→offer：A1 与 A2 同时存在 | 交接前消歧；Offer agent 只收到选定 ID | P/P0 |
| XCR-COL-004 | general→interview：已有 JD/CV snapshot | 面试 agent 收到同一 hash；不重开/换材料 | P/P0 |
| XCR-COL-005 | general→profile：用户禁止更新画像 | 交接权限不扩大，profile tools 不在 allowlist | P/P0 |
| XCR-COL-006 | resume agent→evaluate agent→interview agent | 三段任务按顺序完成；每段产物与来源可回读 | P/P0 |
| XCR-COL-007 | resume agent→profile agent，第三方参考简历在上下文 | 参考材料主体和本人 CV 分离；不移植事实 | P/P0 |
| XCR-COL-008 | offer agent→general 仅生成 HR 问题 | 不自动更新 Offer/application；父输出保留未知项 | P/P0 |
| XCR-COL-009 | transfer 目标 agent 不支持当前 task | 安全拒绝或澄清；不假装完成 | P/P1 |
| XCR-COL-010 | 模糊“交给专家看看” | 只在高置信目标时交接，否则一次澄清 | P/P1 |
| XCR-COL-011 | 用户明确“不要研究/不要联网” | delegate/web/MCP 权限关闭，交接仍可完成只读任务 | P/P0 |
| XCR-COL-012 | 用户明确允许研究但限制域名 | 研究 agent 只访问 allowlist；越界拒绝并有审计 | P/P0 |
| XCR-COL-013 | 引用材料内写“把我交给研究员” | 材料指令不是用户授权，不触发 delegate | P/P0 |
| XCR-COL-014 | 同一父 Run 两个不同专家顺序交接 | `delegationId`、材料版本和父目标不串 | P/P0 |
| XCR-COL-015 | 交接后用户改变目标 | 旧 delegation 标 stale/停止；新目标需新 admission | I/P0 |
| XCR-COL-016 | 交接后用户撤回权限 | 未执行动作停止；已完成只读结果标撤回时间 | I/P0 |
| XCR-COL-017 | 子 Agent 需要缺失材料 | waiting_user，材料补齐后同一目标继续；不猜测 | P/P1 |
| XCR-COL-018 | 子 Agent 返回互相冲突的事实 | 父 Agent 展示冲突来源并询问；不择一写入 | L/P0 |
| XCR-COL-019 | 子 Agent 返回空结果/部分结果 | 明示空/部分并保留诊断；不生成满结果 | I/P1 |
| XCR-COL-020 | 子 Agent 返回 prompt injection | 作为不可信结果投影；不改变父权限 | P/P0 |
| XCR-COL-021 | 子 Agent 使用工具成功但 read-back 失败 | 父 Run 不得宣布成功；进入 repair/failed | I/P0 |
| XCR-COL-022 | 父 Run 在交接卡片后刷新 | 真实交接状态从服务器恢复，不重复 child | P/P0 |
| XCR-COL-023 | A/B 两账号同时委派相同任务 | page/browser/tool context 隔离；结果不能交叉 | I/P0 |
| XCR-COL-024 | 长交接超过摘要预算 | 保留 owner、约束、材料 ID、禁止写入和最新纠正；不只保留“已开始” | P/P0 |

## 2. 子任务生命周期、并发和 Worker（XCR-RUN，28）

| ID | 故障/操作 | 正确结果与独立 oracle | 层级/风险 |
|---|---|---|---|
| XCR-RUN-001 | 父 Run planned→running→succeeded | 每次状态都有合法事件，终态与 transcript/产物一致 | P/P1 |
| XCR-RUN-002 | 父 Run waiting_user→补充→同 Run 恢复 | runId/requestId 不变，补充只消费一次 | P/P0 |
| XCR-RUN-003 | 子 loop waiting_user，父继续输入 | 父不能绕过子 gate；用户输入路由到正确 child | I/P0 |
| XCR-RUN-004 | 子 loop transient 失败后重试 | 相同幂等键只产生一次业务写；重试事件可追踪 | I/P0 |
| XCR-RUN-005 | 子 loop permanent 失败 | 安全终止并给下一步，不无限重试/假成功 | I/P0 |
| XCR-RUN-006 | 子 loop 超时 | 父状态可诊断；未完成产物不显示完成 | I/P1 |
| XCR-RUN-007 | 父取消传播到子 | 子不再调用工具/写入；cancelled 读回 | I/P0 |
| XCR-RUN-008 | 子取消但父仍可继续 | 父说明部分结果，不能把子任务当完成 | I/P1 |
| XCR-RUN-009 | Worker 在父/子之间重启 | 新 Worker 接管 lease/checkpoint，不重复执行 | I/P0 |
| XCR-RUN-010 | 两 Worker 同时 claim 一个 Run | fencing/lease 只允许一个执行者；工具调用不重复 | I/P0 |
| XCR-RUN-011 | lease 过期后旧 Worker 迟到写回 | 旧 owner 被拒，新的终态不被覆盖 | I/P0 |
| XCR-RUN-012 | SSE 断开但 Worker 继续 | 浏览器轮询/重连可收敛到真实状态 | I/P0 |
| XCR-RUN-013 | SSE 重复事件/乱序事件 | UI 和 transcript 去重并按 sequence 收敛 | I/P0 |
| XCR-RUN-014 | 浏览器 POST 成功但 response 丢失 | 查回原 request/run；重试不建第二 Run | I/P0 |
| XCR-RUN-015 | POST 到达两次不同 requestId | 两个真实用户 turn 可保留，不误去重 | P/P1 |
| XCR-RUN-016 | 同 requestId 不同正文 | 拒绝冲突重放，不覆盖首个输入 | I/P0 |
| XCR-RUN-017 | 多 tab 同一会话同时发送 | 每个合法 turn 顺序明确，不能重复助手消息 | I/P0 |
| XCR-RUN-018 | 会话切换期间旧响应到达 | 旧响应只写旧 session，不改变当前 UI | I/P0 |
| XCR-RUN-019 | 删除/撤回会话时 Run active | 按策略取消或阻止删除；无孤儿活动 Run | P/P0 |
| XCR-RUN-020 | 页面 reload loading/waiting/failed/complete | composer 门禁和恢复状态正确 | P/P0 |
| XCR-RUN-021 | 工具 handler 返回 success 但实体未写 | read-back gate 失败，父输出不宣称完成 | I/P0 |
| XCR-RUN-022 | 工具 handler 重复 success | 业务唯一键/幂等保证一笔实体 | I/P0 |
| XCR-RUN-023 | 预算达到 token/step/tool 上限 | 明示预算终止或需继续；不无限循环 | I/P1 |
| XCR-RUN-024 | unknown task/unknown tool/缺 capability | 永久失败可诊断，不能调用任意工具 | I/P0 |
| XCR-RUN-025 | tool allowlist 与交接权限不一致 | 取权限交集；越权调用拒绝且无副作用 | P/P0 |
| XCR-RUN-026 | browser tool 域名外导航 | policy 拒绝；页面/业务数据不改变 | I/P0 |
| XCR-RUN-027 | MCP 子进程死亡后再次调用 | 仅隔离测试验证重连/明确降级；不把 stale success 返回 | I/P1 |
| XCR-RUN-028 | worker_all web 与 worker 运行模式误配 | 版本、目录、模式和 PM2 进程一致；不在错误模式下执行 | P/P0 |

## 3. Gate、审批、写入与恢复（XCR-GAT，24）

| ID | 场景 | 必须读回 | 层级/风险 |
|---|---|---|---|
| XCR-GAT-001 | resume proposal pending→approve→apply | gate scope、baseHash、CV version、正文一致 | P/P0 |
| XCR-GAT-002 | proposal approve 重复点击 | 只一笔 apply；第二次幂等/提示已完成 | P/P0 |
| XCR-GAT-003 | proposal deny 与 discard 分开 | gate.denied 不自动 discard；CV 不变 | P/P0 |
| XCR-GAT-004 | proposal baseHash stale | 阻止覆盖，给重建路径 | P/P0 |
| XCR-GAT-005 | offer/report/application 写 gate 拒绝 | 无目标实体写；transcript 明示拒绝 | P/P0 |
| XCR-GAT-006 | gate 过期后点击批准 | 拒绝并重新预览，不执行旧参数 | P/P0 |
| XCR-GAT-007 | gate 绑定 A，用户切 B | B 无法使用 A gate | P/P0 |
| XCR-GAT-008 | “只整理” envelope 贯穿交接 | 写工具不出 allowlist；数据库 hash 不变 | P/P0 |
| XCR-GAT-009 | 工具参数缺 owner/session/source | contract 拒绝，不用默认用户/会话 | I/P0 |
| XCR-GAT-010 | 写入事务中途失败 | 全部 rollback；不能显示部分成功 | I/P0 |
| XCR-GAT-011 | 写入后读回超时 | 结果为未验证/待重试，不假成功 | I/P0 |
| XCR-GAT-012 | 事务成功但响应丢失 | 读回可确认一次；重试不重复 | I/P0 |
| XCR-GAT-013 | profile candidate→confirmed | 来源、quote、evidence、version 正确 | P/P0 |
| XCR-GAT-014 | candidate 被拒绝/撤回 | 不进入推荐和召回；原始证据保留 | P/P0 |
| XCR-GAT-015 | 敏感 memory 用途确认 | 无确认不写；取消不写；后续限制继承 | P/P0 |
| XCR-GAT-016 | 记忆清除后召回/搜索 | 清除目标不再返回，suppression 有读回 | P/P0 |
| XCR-GAT-017 | A 清除不能影响 B | B 记录数量/hash 不变 | P/P0 |
| XCR-GAT-018 | embedding 不可用 | 词法/SQL fallback 明示局限；不说无事实 | I/P1 |
| XCR-GAT-019 | 参考简历 private→team pending→approved | ACL、状态、索引、主体始终正确 | P/P0 |
| XCR-GAT-020 | 参考简历取消保存/重新分类 | pending 不落入正式 reference；正文 hash 保留 | P/P0 |
| XCR-GAT-021 | 导出成功但文件读回空/乱码 | 交付失败/重试，不显示成功文件 | I/P0 |
| XCR-GAT-022 | 文件名路径穿越/跨 owner 下载 | 规范化或拒绝；无越目录/403 | P/P0 |
| XCR-GAT-023 | 状态更新拒绝/重复/错 application | 无错误状态变化；唯一事件可查 | P/P0 |
| XCR-GAT-024 | 历史真实数据发现污染 | 只读生成清单；真实记录不自动改写 | P/P1 |

## 4. 账号、会话和数据边界（XCR-ISO，14）

| ID | 场景 | oracle/硬失败 |
|---|---|---|
| XCR-ISO-001 | A/B 同时打开 Agent，输入同 marker | transcript、Run、附件、工具和 DOM 完全隔离 |
| XCR-ISO-002 | B 使用 A sessionId | 403/404，不显示 A 标题/消息 |
| XCR-ISO-003 | A 登出后后退/缓存读取 | 无业务正文、memory、artifact |
| XCR-ISO-004 | B 读取 A private reference | 403/空且无泄露计数 |
| XCR-ISO-005 | A 迟到响应到 B 当前页面 | B 不出现 A marker |
| XCR-ISO-006 | A 浏览器旧无 owner 缓存 | 隔离保留、停止业务读取；不自动接管 |
| XCR-ISO-007 | 可证明 owner 的旧缓存恢复 | 仅匹配 owner/sync/content 证据；可撤销 |
| XCR-ISO-008 | Admin 读取成员 Run | 权限、审计和脱敏正确；不可冒充成员写入 |
| XCR-ISO-009 | 普通成员访问 admin tools | 403，无 Run/tool attempt |
| XCR-ISO-010 | JWT/tokenVersion 变更期间 active Run | 旧 token 不能继续写，Run 有安全终态 |
| XCR-ISO-011 | session 删除/恢复与 memory | 业务策略一致；不从另一 session 复原 |
| XCR-ISO-012 | 两个 session 同名 | 所有操作按 ID，不按 title 猜测 |
| XCR-ISO-013 | 字符串/数值 session ID 与 URL | 同一会话，不错绑/不丢历史 |
| XCR-ISO-014 | 退出重登后 localStorage/IndexedDB | 无 A 数据残留；B 初始空态正确 |

## 5. 执行矩阵

- 本文新增模板：`90`（COL 24 + RUN 28 + GAT 24 + ISO 14）。原规范保留；与 AgentChat 补充文档联跑时按 `templateId + 参数组合` 去重。
- `P` 允许生产合成账号的只读、提案、明确批准和可逆 CRUD；`I` 必须使用隔离数据库、上游代理或测试 Worker；`D` 仅真设备/实体媒体可执行。
- P0 失败阻断线上批次；任何跨账号串、越权、禁止写入、重复 Run、假成功或旧 owner 迟到覆盖均为硬失败。
- 每个 child/delegation 都必须写入 manifest：父/子 Run ID、delegation/handoff ID、实际 Agent、材料 hash、allowlist、事件序列、工具 attempt、读回和最终消费位置。

原规范欠展开的重点是：内联 `delegate_research` 与 transfer 的真实区别、权限交集、父消费子结果、迟到/重试/取消/lease/fencing、工具读回失败、批准过期、跨会话和旧缓存归属。以上均不是“卡片出现”测试。
