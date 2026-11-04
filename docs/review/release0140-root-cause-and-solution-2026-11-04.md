# 0.14.0 全流程失败：根因与解决方案

日期：2026-11-04  
范围：线上 `0.14.0`、合成账号 `ff_mw1rvb7r`、同一求职会话 `679`。  
本文件只记录研究结论和解决方案，不包含产品代码修复。

审阅状态：待 grill 的假设与方案，不是已确认的实施设计。该会话使用预置材料，不能代表从零开始的全生命周期。现有代码已包含 intent envelope、任务合同、材料绑定、回读校验、durable interview 和父子 Run；下文提出的契约名称用于讨论职责，必须先审计现有机制失效点并优先收敛复用，不应直接平行新增一套体系。

## 结论

这不是若干按钮或提示文案的局部缺陷。系统现在缺少一条贯穿“用户输入 → 任务合同 → 工具参数 → 持久化 → 回读 → UI 投影”的权威事实链。模型可以在不同阶段重新解释同一条件，工具可以成功返回一个局部结果而任务仍未完成，UI 又会把另一份流或历史会话内容展示出来。

因此，继续给单个正则、单个 Agent 或单个卡片加特判，仍会产生同类回归。正确方向是先建立结构化任务事实和执行收据，再让 Agent、数据库和 UI 都消费这两份权威数据。

## 已确认的事实

| 领域 | 证据 | 结论 |
|---|---|---|
| 岗位搜索 | 最终 `scan_queue` 为 `done`，18 个公司/来源、`jobs_found=0`，另有来源失败/超时；条件中 `salary.min=max=22000`，`title_negative` 含“把条件写入画像” | 条件损坏已确认；零结果是否由这些条件导致尚未证明，需要独立核对来源可用性与召回 |
| 投递 | 应用 `71` 仍是 `evaluated`，没有该记录的有效状态变更 | 明确的 `applicationId` 没有转成强制的状态变更操作，模型未调用正确工具时任务仍继续 |
| 职业定位 | 当前输出把“无 Python 经验”变成“Python 正在学习”；没有当前轮两位专家的完整 started/finished/consumed 链 | 来源事实和推断没有由结构化证据约束，协作要求仍主要依赖模型自觉 |
| JD | JD44 杭州 AI 产品经理请求读到了 JD45 上海数据分析师；`reports=0` | “最近 JD”回退路径可以覆盖用户明确指定的材料，报告任务缺少不可变材料绑定 |
| Offer | Offer17 修复后的原始记录为 `annual_bonus_unit=months`，但该轮模型只调用对比工具，未生成新的评估报告，回复仍说无法读取 | Offer 原始事实、计算结果、报告收据和回答没有使用同一结果对象 |
| 简历/参考 | `resume_edit` 因忠实度校验拒绝，`resume_edit_proposals=0`；`reference_resumes=0` | 失败被安全拦截是对的，但没有返回可继续处理的结构化缺口；任务因此落入泛化等待状态 |
| 面试 | 没有持久化 `interview_state_json`；回答没有绑定题目、反馈和追问 | 面试仍可被普通对话路径接管，持久化面试引擎不是唯一入口 |
| 流式/渲染 | 执行器存在累积正文到完成阶段统一发布的路径；公开 API 也会把增量投影为累计 `replace` | 流式需原始事件和 DOM 时间链联合复验；旧刷新测试在加载中取样，渲染故障尚未确认 |

## 根因分层

### 1. 意图解析同时承担了语义理解和安全策略

`extractJobDiscoveryConditions` 负责提取岗位条件，`detectNegatedWriteIntent` 又使用宽泛的“不 + 写入动作”正则。于是“不要把条件写入画像”被当作岗位排除词，“不接受996更新到画像”又可能把整句识别为禁止画像写入。薪资解析没有把“以上/至少”建模为下限运算，默认分支把单值同时填入上下限。正式全职没有独立字段，只能丢失或混入自然语言。

解决方式不是继续增加正则，而是建立版本化的 `UserTurnIntent`：

- `goal`：岗位发现、画像更新、面试回答等主目标；
- `constraints`：薪资比较符、单位、周期、城市、雇佣形式、排除项；
- `writePolicy`：禁止写入画像与岗位排除条件分开；
- `references`：明确的 `jdId`、`offerId`、`applicationId`；
- `provenance`：每个字段对应原句、turnId、解析器版本和置信度。

模型只补充未确定字段，不能改写已确认字段。工具执行前必须校验参数与 `intentHash` 一致；不一致就回到澄清，不得执行。

### 2. 材料引用是“最近一份”而不是不可变绑定

`get_recent_jd_context` 在没有可靠 ID 时会读取列表第一项；任务上下文也允许历史材料进入模型。这样“JD44”一旦没有被工具调用显式传递，模型就能退回 JD45。Offer、简历和面试也存在同样风险。

解决方式是 `MaterialBinding`：`kind + ownerId + entityId + version + contentHash + sourceTurnId`。任务在 admission 阶段完成绑定并冻结快照；后续工具只能读取这个绑定。用户明确给出 ID 时不允许使用“最近一份”；没有 ID 且有多个候选时必须澄清。模型回答里的公司、岗位和数字必须通过绑定校验。

### 3. 任务程序有完成判据，但关键任务仍由模型决定是否调用工具

当前 `career_positioning_guidance`、`interview_coaching` 等仍是 conversational program；投递更新、画像变更和材料保存虽然有工具，却没有针对“用户给了明确 ID/动作”的强制 command path。结果是模型输出一段话后进入 `waiting_user`，没有真实实体变化。

解决方式是把求职任务拆成确定性状态机：

`admit → bind → plan → approval(if needed) → execute → read_back → reconcile → respond`。

每个任务的成功必须由机器判据组成。例如投递要求 `status transition event + application read-back`，面试要求 `interview checkpoint + source binding + question/answer linkage`，Offer/JD 要求 `report id + source hash + report read-back`。模型只能生成解释和下一步，不能决定任务已经完成。

多 Agent 任务也要由程序生成 delegation plan：父 Run 必须等待必需子 Run；子 Run 必须有 `parentRunId`、只读范围、started/finished 事件和 findings artifact；父 Run 必须写入 consumed 事件并引用 source IDs。缺一个就只能返回“未完成”。

### 4. 写入结果、回答文本和卡片没有共享 Operation Receipt

目前每个工具各自拼接 `llmSummary`、`uiPayload` 和数据库写入结果。Offer 评估尤其明显：数据库存在报告，但当前回答却称未保存；对比工具返回了卡片，却没有完成单 Offer 报告。简历和参考简历失败时也只得到泛化等待文案。

解决方式是所有副作用统一返回 `OperationReceipt`：

`operationId, taskRunId, entityType, entityId, beforeHash, afterHash, sourceBinding, eventId, readBack, status, missingRequirements`。

回答、卡片、事件和测试全部从 receipt 投影。`status=succeeded` 只能在 receipt 完整且回读通过时产生；部分成功必须显示具体缺口，不能写“已保存”或“未保存”这种与数据库相反的自由文本。所有写入继续使用幂等键和 CAS，但由同一个应用服务完成事务和收据生成。

### 5. 面试没有成为独立的持久化子系统

代码已有 durable interview engine，但普通 Agent 仍可以在启动失败或上下文不完整时退回通用聊天。面试状态、会话题目、回答、反馈和追问没有成为本轮的唯一事实。

解决方式是面试任务一旦进入 `interview_coaching` 就必须绑定 JD/CV 快照并创建或恢复 `InterviewSession`。所有动作只能通过面试引擎：`start → answer → feedback → followup → next → finish`。每一步使用 checkpoint CAS，记录 `engineSessionId/questionId/answerId/checkpointVersion/sourceBinding`。切换 JD 必须显式确认并新建绑定；普通文本不能绕过引擎伪造反馈。

### 6. 流式和渲染有三套状态，最终文本覆盖了增量事实

服务端执行时累计 `assistantText`，完成阶段再写入一次 `replace` 事件的路径已确认。`UserRunEventReader` 也会将文本投影为累计 `replace`，因此不能仅凭该字段判断上游是否增量输出。前端同时维护 `streamText`、`messages` 和服务器转录，恢复时序需要联合审计；旧测试未等待 hydration 完成，尚不足以证实持续恢复缺陷。

解决方式是统一事件账本：

- 模型供应商使用真实 streaming；每个增量写入带 `runId/turnId/itemId/sequence/textMode=delta/contentHash`；
- 终态写入 `finalTextHash`，服务端校验增量重建文本与最终转录一致；
- API 支持按 cursor 重放事件，刷新先取得 session snapshot 和 last cursor，再补齐事件到稳定终态；
- 前端只用一个 reducer 从事件投影消息、卡片、阶段和 composer 状态；终态再以权威转录校正；
- 没有真实增量时明确标记“非流式”，不能把最终 replace 当作流式通过。

## 推荐实施顺序

### Phase 1：事实和边界

先落地 `UserTurnIntent`、`MaterialBinding`、`OperationReceipt` 三个共享契约，以及迁移/回读工具。优先修正岗位搜索条件、JD/Offer/CV 精确绑定、禁止画像写入的语义作用域。此阶段不追求美化回答，先保证参数和来源不会漂移。

### Phase 2：确定性任务执行

把投递状态、画像更新、JD/Offer 报告、参考简历、简历提案和导出全部接入统一应用服务与任务状态机。为每个动作定义唯一 command、审批范围、幂等键和 receipt。模型没有调用 command 时，由 admission 根据明确用户动作生成 command；command 失败必须给出机器可读缺口。

### Phase 3：协作和面试

建立必需/辅助 delegation plan，强制父子 Run 生命周期和 findings 消费。把面试切换到唯一 durable engine，补齐绑定、checkpoint、回答、反馈、追问和结束状态。

### Phase 4：事件流和 UI 恢复

改造事件账本和 provider streaming，再改前端单 reducer、cursor 恢复和固定 composer。最后再做桌面/窄屏滚动、卡片和 Markdown 渲染验收。

## 讨论时需要确认的产品决策

1. 岗位搜索的正式全职是否建模为 `employmentForm=full_time`，还是允许用户选择 `full_time/contract/intern/unknown`？
2. 明确 ID 与自然语言冲突时，是否始终以 ID 为准并阻断模型改选？建议是。
3. 对“内容安全校验失败”的简历提案，是要求用户补充证据后重新生成，还是允许生成只重排原文的保守提案？建议两者分成不同 command。
4. 真实模型不支持增量时，产品是否接受显示“处理中”而不宣称流式？建议不伪造流式，等 provider streaming 链路可验证后再开放验收。

## 重新验收门槛

必须使用新的合成账号和新会话，完成一条连续流程，并同时满足：

- 所有结构化条件的原值、运算符、单位和排除项与用户原句一致；
- 每个实体变更均有 receipt、数据库回读和状态事件；禁止写入项零变化；
- 每个 JD/Offer/简历/面试输出带正确 sourceBinding，不能串源；
- 必需子 Agent 有完整生命周期和父 Agent 消费证据；
- 增量事件可重建最终文本，刷新和窄屏滚动后 UI 与权威转录一致；
- 任一判据缺失时 Run 必须失败或明确等待具体缺口，不能返回泛化成功或泛化“稍后重试”。
