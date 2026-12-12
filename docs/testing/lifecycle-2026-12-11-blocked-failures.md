# 求职全生命周期真实浏览器测试 · 阻塞与失败报告（含根因分析）

日期：2026-12-11
账号：`lf1211`（user id `bfd3a14d-8b69-45ab-9648-1073ed2785b0`）
会话：430（A 组阻断）、431（主线继续）
证据目录：`D:\求职\.private\lifecycle-2026-12-11\`

> 原则：只写实际观察到的失败，不把「重试后成功」改判为通过；每个问题给出证据、根因、影响和建议修法。部分问题在测试过程中被用户指出后已修正，仍保留首现记录。

---

## 一、总览

| 编号 | 问题 | 严重度 | 影响 | 状态 |
|---|---|---|---|---|
| F-01 | 会话级「不要保存」禁令无法被后续明确授权解除 | **P0 阻断** | A 组定位/画像无法在原会话保存 | 未修 |
| F-02 | 定位保存引用不存在的来源 `achievement:template_initiative` | **P0 阻断** | 定位版本无法形成 | 未修 |
| F-03 | 简历提交出现重复 Gate 与遗留 `waiting_user` | P1 | 同一请求两次批准；残留审批 | 未修 |
| F-04 | 投递未回填 `jd_id` | P1 | 投递详情无法联动 JD 正文 | 未修 |
| F-05 | 状态变更覆盖旧备注；补备注把用户指令写进备注 | **P0 数据完整性** | #38 原备注丢失，notes 被污染 | 未修 |
| F-06 | 最终决策包导出 Run 失败（3 次 `file_export` 失败） | P1 | 文件已生成但 Run 终态失败 | 未修 |
| F-07 | Offer 评估首轮被路由成 `interview_coaching` | P1 | 首次请求只改状态、不评估 | 未修（二次明确后才成功） |
| F-08 | 扫描进度卡/岗位发现页状态不一致 | P2 | 27/27 后长时间显示 running；页面显示 1 家为空 | 已修（P2 本轮） |
| F-09 | 画像页/CV 页不识别已保存画像与完整底线 | P1/P2 | 目标方向缺失、6 项排除只显示 3 项、薪资 14–14 | 未修 |
| F-10 | 面试评分失败仍继续；内部标签外露 | P1 | 1 题未评分；反馈出现 `none/did_not_articulate` | 未修 |
| F-11 | 星澜 Offer 创建时未关联投递，比较成员漏加 | P1 | 比较只有字节；需用户指出后补 | 测试中已修正 |
| F-12 | 谈薪后重评产生重复 Offer 报告 #21 | P2 | 报告 #20/#21 同分并存 | 已修（#21 作废、latest→#20） |
| F-13 | 最终包内容滞后（#20 vs #21、月到手旧值） | P2 | 导出与最新数据不一致 | 已修（浏览器复验通过） |
| F-14 | 写操作重复调用 + 工具计数汇总 | P2 | 面试反馈轮 4 次写、最终答复退化 | 已修（P2 本轮） |
| F-15 | 定向简历 v3 自行写「本人确认可接受上海杨浦办公」 | P1 | 系统替用户确认异地 | 已修（事实门） |
| F-16 | JD 正文混入截图 UI 噪声 | P2 | `立即沟通` 等进入 JD body | 已修（快照清洗） |
| F-17 | Offer 入职日期未结构化 | P2 | `start_date` 为空，只在 `other_benefits` 文本 | 已修（抽取+历史回填） |

---

## 二、P0 阻断：A 组画像写入链

### F-01 会话级「不要保存」禁令无法被后续明确授权解除

**现象**

用户在同一会话先说「这一轮只做分析，不要保存，也不要写入画像」，随后明确说：

- 「请把定位结论和画像保存下来……保存前先给我预览」
- 「确认保存。刚才“不要保存”只针对上一轮分析，这一轮我明确允许写入画像」
- 「我正式撤回上一条“不要保存、不要写入画像”的限制，从现在起允许保存」

系统仍连续返回：

```
当前会话明确要求不要保存，未写入任何事实
```

**证据**

| Run | 任务 | 结果 | 错误 |
|---|---|---|---|
| `1e7b07a0` | profile_update | failed | 当前会话明确要求不要保存，未写入任何事实 |
| `88425424` | profile_update | failed | 同上 |
| `2678c41c` | profile_update | failed | 同上（后续变成来源不存在） |
| `9cd5d194` | profile_update | failed | 同上 |

`agent_tool_attempts` 中 `save_profile_facts` 两次 `status=failed`、`effect_state=not_executed`、`result_json.errorCategory=policy_denied`、`error=当前会话明确要求不要保存，未写入任何事实`。

**根因**

1. `src/lib/agent/profile-signal-capture-policy.ts:54` 的 `resolveProfileSignalCapturePolicy(content, priorUserContent)` 会遍历 `[...priorUserContent, content]`。只要历史里有一轮命中 `NO_PERSONAL_WRITE` / `hasGenericSaveProhibition` / `deriveIntentConstraints().noProfileWrite`，就把 `blocked=true`。
2. `explicitlyReauthorizesProfileCapture()` 只识别很窄的句式：
   - `(?:现在|之后|接下来|本轮|本次).{0,8}(?:可以|允许|同意|请).{0,8}(?:保存|记录|写入|更新|提取).{0,16}(?:画像|个人资料|职业事实|记忆)`
   - 用户说的是「从现在起允许保存」「确认保存」，前面带「从」、后面没有紧跟「画像」，不命中。
3. 更关键的是：同一句里引用了旧禁令原文（「撤回上一条‘不要保存、不要写入画像’的限制」）。`deriveIntentConstraints` / `NO_PERSONAL_WRITE` 仍会从引号里的旧禁令重新判为禁止；代码没有先剥离引号/代码块，于是「撤回」句自己又把自己锁死。
4. `src/lib/agent/tools/action/save-profile-facts.ts:93` 直接拿 `capture.content` + `priorUserContent` 调 `permitsProfileSignalCapture`，没有「最新一轮明确授权覆盖历史禁令」的优先级。

**影响**

- A 组「先分析、后保存」这一标准路径完全不可用；用户越解释越被锁。
- 定位版本无法形成，后续画像页、CV 页面都读不到目标方向。
- 测试只能新开会话 431 绕过；这不是产品通过。

**建议修法**

- 在 `resolveProfileSignalCapturePolicy` 中先剥离引号、代码块、引用块，再判断否定；引号里的旧禁令不算本轮禁令。
- 将 `priorUserContent + content` 按时间顺序折叠：最新一轮出现明确授权（「确认保存」「允许写入画像」「撤回禁令」）时，清空历史 `blocked`；同一句里的旧禁令引用不得重新加回。
- 给 `permitsProfileSignalCapture` 增加「本轮显式授权」短路：本轮有明确保存请求且没有新的禁止对象时，直接允许。
- 增加回归：`分析轮说不要保存 → 下一轮“确认保存” → 再下一轮“正式撤回并保存”`，三次都应写入成功。

---

### F-02 定位保存引用不存在的来源 `achievement:template_initiative`

**现象**

F-01 部分解除后，Run `2678c41c` 报：

```
定位引用的来源不存在：achievement:template_initiative
```

**证据**

- 失败前用户刚补充「我主动把每周重复的取数需求整理成模板和口径清单」。
- 该事实在会话 430 中从未成功写入（因为 F-01 的 `save_profile_facts` 被拒）。
- 模型在 `preview_positioning` 里引用了 `achievement:template_initiative`，但 `activeDraftFacts` 里没有这个 key。

**根因**

`src/lib/server/profile-fact-service.ts:480`：

```ts
const fact = byKey || byQuote;
if (!fact) throw new ProfileFactError(`定位引用的来源不存在：${ref.key || quote || "（空）"}`);
```

- `savePositioningPreview` 只在 `readPositioningDraft()` 的 `activeDraftFacts` 里解析 `factRefs`；事实没有成功落库时，draft 里自然没有该 key。
- 模型没有拿到「哪些 key 可用」的清单，自己编了一个语义化 key；工具只抛错，没有回传可用 key/quote。
- 这与 N-01/N-10 同源：失败没有被结构化回传，模型只能猜。

**影响**

- 定位版本无法生成；用户看到的是「来源不存在」而不是「这条事实还没保存成功，先补存」。
- 即使 F-01 修好，只要模型引用一个未落库的 key，仍会阻断。

**建议修法**

- `preview_positioning` 失败时返回结构化 `availableFacts: [{key, quote}]`，并在错误消息里写「以下 key 可用」。
- 允许按 `sourceQuote` 模糊匹配；匹配不到时不要整轮失败，先丢弃该 ref 并回问「这条事实还没记录，是否先保存」。
- 工具参数校验阶段就拒绝模型自造的 key，要求它从 `list_profile_facts` 的结果里选。
- 增加回归：事实未落库时 preview 不得引用；补存后同一句 preview 成功。

---

## 三、P0 数据完整性：最终决定备注被覆盖/污染

### F-05 状态变更覆盖旧备注；补备注把用户指令写进备注

**现象**

1. 用户要求：字节标记「本人放弃」，不要新建投递。
2. 系统把 #38 从 `offer` 改为 `discarded`，事件 #95，但原备注被覆盖，只剩「本人放弃……」。
3. 用户要求「用追加备注的方式补回原备注」，系统把**这句操作指令原文**追加进了 notes：

```
本人放弃（非公司拒绝）：2026 年收到字节跳动 AI产品经理-豆包 Offer……
本人最终决定：确认：对 #38 用追加备注的方式补回原备注，保留“本人放弃”。然后直接生成最终决策包……
```

4. 原来的「冲刺投递、上海杨浦与杭州冲突、异地待确认、简历 v4、非系统代投」只留在事件 #93 历史里，notes 字段没有恢复。

**证据**

- `applications` #38：`status=discarded`，`notes` 253 字，内容如上；原备注不在 notes。
- `application_events` #38 共 13 条；#93 是原备注的历史事件。
- 决策包自己也把这条列为「数据质量提示」。

**根因**

1. `src/lib/agent/tools/action/update-application-status.ts`：状态变更时模型传的是 `note`（替换语义），不是 `appendNote`；工具按 `note` 覆盖现有备注。
2. `src/lib/agent/write-command.ts` 的 `applicationDecisionNote(source)`：当句子同时命中「最终决定」和「备注」时，直接把**整句用户原话**作为 `appendNote`。用户这次说的是「用追加备注的方式补回原备注」，是一个**操作指令**，不是要记录的备注内容；抽取器没有区分「要记什么」和「怎么记」。
3. 缺少「已有备注时默认追加」的约束；也缺少对「备注内容不得是操作指令」的校验。

**影响**

- 违反 `CONTEXT.md` 的「追加且幂等」语义，历史事实被破坏。
- 决策包把指令噪音写进正式记录，影响后续审计。
- 与 F2-02 同类，但这次是写回路径的复发。

**建议修法**

- 状态变更且现有 notes 非空时，默认使用 `appendNote`；只有显式 `replaceNote=true` 才允许覆盖，并在 Gate 里展示 diff。
- `applicationDecisionNote` 只抽取「引号内文本」「冒号后的陈述句」或用户明确说「备注写：…」的内容；遇到「用追加备注的方式」「补回原备注」这类元指令，不生成 note，改为调用读取+追加。
- 增加写前校验：note 内容若包含「追加备注/补回/不要覆盖/保留原备注」等元指令词，拒绝写入并要求模型重述「要记录的内容」。
- 回归：已有备注 → 标记放弃 → notes 必须同时保留旧备注和新决定；元指令不得进入 notes。

---

## 四、P1：简历提交重复 Gate / 残留审批

### F-03 同一请求两次批准，遗留 `waiting_user`

**现象**

- 第一次「提交保存为正式简历」：Gate 批准 → v2 active。
- 同一条消息里的「补四项」没有进入第一次提交；系统随后又生成一版修订草稿和第二个 Gate。
- 第二次批准后才得到含电话/邮箱/公司/学校的 v2。
- `agent_tool_attempts` 留下一个 `commit_resume_draft` `status=waiting_user`（`57c2db15...`），Run 已 succeeded，但该 attempt 没有收敛。

**根因**

- 用户在同一轮同时说「补四项」和「提交」。提交意图先把当前草稿冻结成 Gate，补充事实没有先应用到草稿；模型发现缺项后又创建新草稿并再次 commit。
- `commit_resume_draft` 没有按 run/草稿幂等；成功后没有关闭同轮其他待审批 attempt。
- 契约没有把「commit 成功」识别为已满足提交意图，模型重复调用。

**影响**

- 用户体验：同一件事要批准两次；残留审批可能造成后续发送失败（本轮确实出现过一次「消息发送失败」，刷新后才恢复）。
- 数据：最终 v2 正确，但中间多了一版草稿和一次无用 Gate。

**建议修法**

- 提交前先 `applyPendingDraftFacts`，再冻结 commit；同一轮只允许一个 commit Gate。
- `commit_resume_draft` 以 `runId + draftId` 幂等；成功后把同轮其他 pending attempt 置 `cancelled/superseded`。
- 契约层把 commit 成功标记为 `resume_submitted`，直接终止本轮写循环。
- 回归：补四项 + 提交，只出现一次 Gate，v2 直接含四项。

---

## 五、P1：投递与 JD 关联缺失

### F-04 投递 `jd_id` 为空

**现象**

- 投递 #38 关联了报告 #1，但 `applications.jd_id = null`。
- 助手主动指出：「JD 关联字段是空的（JD #33 没挂上），投递详情里 JD 正文不会联动显示。」
- 星澜 #39 也没有 JD（该机会是文本 Offer，没有 JD，属于预期）。

**根因**

- `track_application` / 评估持久化创建 application 时只写了 `report_id`/公司/岗位，没有从 report → JD 的反向关联解析 `jd_id`。
- 报告 #1 的 JD #33 已存在（`jds.report_id=1`），但 application 写入路径没有查这张表。

**影响**

- 投递详情无法显示 JD 正文；后续面试/Offer 复盘只能靠报告，不能回到原始 JD。
- 跨页一致性下降。

**建议修法**

- 创建/更新 application 时，如果带 `reportNum` 或 `jdId`，反查 `jds.report_id` 并回填 `jd_id`；没有则保持 null 但提示用户。
- 增加 `application.jd_id` 的回填脚本，修复历史数据。
- 回归：评估后登记投递，`jd_id` 必须等于对应 JD。

---

## 六、P1：导出 Run 终态失败

### F-06 文件已生成，但 Run 失败

**现象**

- 生成了 MD（6,078 B）和 PDF（281,895 B，3 页），两个链接可下载，文件内容可读。
- 随后 3 个工具调用显示「工具调用失败」，Run `3b1a2bca`（`file_export`）failed，错误「执行遇到问题，正在尝试尚未使用的安全路径」。
- 对话结尾：「本次任务未成功完成」。

**根因**

- 导出编排在同一轮里做了多次 `export_file`（md、pdf、可能的复核），其中后置校验/读取失败被当成整个 Run 失败；没有按 artifact 分别记账。
- 导出成功与「导出后读回校验」没有分离；`export_file` 的 run 级成功标准过严。
- 后续再说「导出」时，任务被路由到没有 `export_file` 的工具集，模型因此说「当前会话没有可用的导出工具」——这是路由/工具集问题，不是文件不存在。

**影响**

- 用户看到「未成功完成」，但文件其实已生成；容易重复导出或误以为没有产物。
- 决策包可能被重复生成（本轮 3 组命名不同文件的历史问题同源）。

**建议修法**

- `export_file` 以 `runId + format` 幂等；artifact 已存在且 sha256 一致时直接返回 `reused:true`，不重复生成。
- Run 终态以「至少一份请求的 artifact 已验证」为成功；后置读回失败只标记该 artifact 的 `verification=failed`，不把 Run 判失败。
- 导出意图在后续轮次仍要保留 `export_file` 工具；工具集不要因任务类型变化而丢掉导出能力。
- 回归：md+pdf 导出成功、Run succeeded、两个 artifact 均有 sha256/readBackVerified。

---

## 七、P1：Offer 评估首轮路由错误

### F-07 「二面通过 + Offer」被当成面试回答

**现象**

- 用户发送 Offer 条件后，Run `01f1db2f` 的 `task_type=interview_coaching`，状态 `waiting_user`；只把投递 #38 改成 offer，没有生成 Offer 报告。
- 用户补一句「模拟面试已经结束，不要继续面试流程。现在做 Offer 评估」后，Run 才变成 `offer_evaluation` 并成功。

**根因**

- 会话里刚完成一场 durable 面试（`phase=done`），但面试上下文仍被当作当前主责；`command-priority` 没有把「二面通过/收到 Offer/28K×15」识别为 `offer_evaluation` 的强制优先级。
- Envelope/路由在看到「二面」时倾向 `interview_coaching`，没有检查「Offer/录用/薪资条件」这些更强的写意图。

**影响**

- 用户必须重复说一遍才能进入 Offer 评估；首次请求的写操作只改状态，没有评估，容易造成「已评估」误判。

**建议修法**

- 在 `command-priority` 增加 Offer 意图：`收到 Offer/录用通知/二面通过 + 薪资/入职` → `offer_evaluation`，优先于面试上下文。
- 面试 `completed` 后清理/降权面试上下文；active 面试才允许抢轮。
- 回归：完成模拟面试后直接发 Offer 条件，首轮即 `offer_evaluation`。

---

## 八、P2：扫描进度与发现页不一致

### F-08 27/27 后长时间 running；页面显示 1 家为空

**现象**

- 对话进度卡：27/27 来源完成，但状态长时间 `running`；后续轮次才变 `done`。
- 0 结果策略卡一度显示「关键词：未指定 / 公司 0/27」，随后才更新为「业务数据分析师 / 27 家」。
- `/discover` 显示「上次扫描没有匹配到新岗位」「1 家为空」；表单还是默认关键词（AI产品经理等）、上限 100，与本次「业务数据分析师/杭州/5」不一致。
- 数据库 `scan_queue` 在 14:52:39 已是 `done`，27/27，0 发现。

**根因**

- 聊天进度卡读取的是创建时的 scan 快照，没有在 worker 更新 `scan_queue` 终态后重新拉取；`running` 状态没有轮询/订阅。
- `/discover` 页面没有按 `scanId` 读取本次 scan，而是读默认配置/首个 source 的 summary；「1 家为空」是只取了一个 source，不是 27 个。
- 0 结果策略卡的「关键词未指定」是投影初始化值，未等 criteria 加载完成。

**影响**

- 用户会以为扫描还在跑，或以为只扫了 1 家；与真实 27/27 不符。
- 影响「零结果透明」的可信度。

**建议修法**

- 进度卡以 `scan_queue.status/companies_done/jobs_found` 为准，终态后强制刷新；增加 `scan.completed` 事件驱动。
- `/discover` 用 `scanId` 查询本次 scan，展示 criteria + 27 个 source run 汇总；不要用默认表单值。
- 0 结果卡在 criteria 未加载时显示 skeleton，不显示「未指定」。
- 回归：scan 完成后 1s 内卡片为 done；页面显示 27/27、0 命中。

---

## 九、P1/P2：画像页与 CV 页投影

### F-09 目标方向缺失、底线只显示 3 项、薪资 14–14、CV 说没有画像

**现象**

- `/profile`：「还未设定求职目标方向」，尽管事实里有「主方向：业务向数据分析师（电商/增长）；备选：数据治理/指标口径；BI 作为补强项」。
- 底线只显示：杭州、14K、全职、劳务派遣、996、大小周、外包（其中排除项显示 3 个：劳务派遣、996、大小周、外包？实际截图显示 ✓工作城市/✓薪资/✓雇佣形式，✗劳务派遣/✗996/✗大小周/✗外包；缺少纯销售、纯取数）。
- 薪资期望显示「14K - 14K / 月」。
- `/cv`：「未检测到求职画像，将使用通用优化」，但 `profiles` 明明存在 7 项技能和 6 项底线。

**根因**

1. 目标方向只写成了 `memory_facts` 的一条事实，没有 materialize 到 `profiles.goals_json.targetRoles`；画像页读的是结构化 `targetRoles`，不是事实文本。
2. 底线展示有白名单/数量限制，`纯销售`、`纯取数` 被过滤或截断；数据库 `goals_json.dealBreakers` 实际有 6 项。
3. `save_profile_constraints` 把「不低于 14K」解析成 `salaryRange.min=max=14`；单边下限没有保留 max 未知。
4. CV 页的「是否检测到画像」判断依赖 `marketFit.topArchetypes` / `targetRoles`，两者为空就显示未检测到；没有退回到「profiles 存在 + 技能非空」。

**影响**

- 页面与对话/数据库不一致；用户会以为画像没保存。
- 薪资范围错误会误导后续搜索/Offer 判断。
- CV 定向入口失去画像预填。

**建议修法**

- 保存方向事实时同步 materialize `goals.targetRoles`（主/备/补强 + 来源 fact ids）。
- 底线展示不做数量截断；按 `goals.dealBreakers` 全量渲染。
- 单边薪资：只填 min 时 `max=null`，UI 显示「14K 以上」；不要用 min 填 max。
- CV 页画像检测改为 `profiles` 存在且技能/偏好非空即可；targetRoles 为空时给「未设定方向」而不是「未检测到画像」。
- 回归：保存后 `/profile` 显示主/备方向、6 项排除、14K 以上；`/cv` 不再提示未检测到画像。

---

## 十、P1：面试评分失败与内部标签

### F-10 第 9 题评分失败仍继续；反馈暴露内部枚举

**现象**

- 10 道回答中 9 道可评分，1 道 `score=None`；助手说「这一题的评分没跑出来，但不影响继续」。
- 反馈文本出现 `none`、`did_not_articulate`、`not_on_resume` 等内部标签。
- 终场复盘仍按 9 道计算均分 3.1/4。

**根因**

- `UnscoredAnswer.failureKind` 的 `invalid_output` / `missing_evidence` 在 `scoreSessionAnswer` 上游被压成 `unscored`；调用方只在 `unavailable` 时暂停，正常 rubric 解析失败走不到暂停分支。
- 反馈生成用可选自由文本 `review`（stateVerdict/mainGaps/betterStructure），为空时回落到固定句；内部枚举被直接拼进用户可见文本。
- 复盘聚合没有区分「未评分」和「0 分」，均分分母处理虽正确，但用户看到的是「评分没跑出来」却继续。

**影响**

- 成绩可信度下降；用户不知道这题到底算不算。
- 内部术语泄露，影响产品感。

**建议修法**

- 明确区分 `missing_evidence`（合法未评分，可继续）与 `invalid_output`（评分器失败，应停当前题，提示重试）。
- 反馈从必填的 `bands/evidence` 生成；内部枚举映射为中文（如「未展开」「简历未体现」）。
- 终场复盘单独列出「未评分题」，不混入均分分母说明。
- 回归：模拟 rubric JSON 解析失败 → 停在当前题；缺证据 → 未评分但继续；用户可见文本不含英文枚举。

---

## 十一、P1：Offer 关联与比较成员

### F-11 星澜 Offer 创建时未关联投递，比较漏加

**现象**

- 星澜 Offer #12 创建后 `application_id=null`；`offer_comparison_members` 只有 #38/#11。
- 助手声称「已将投递 #38 加入 Offer 对比列表」，但星澜没有加入；用户指出缺口后才补上 #39/#12。

**根因**

- Offer 创建路径没有按公司/岗位解析已有 application；星澜当时也没有 application，系统先建 Offer 后建 application。
- `compare_offers_deep` 只接受有 `application_id` 的 Offer；`application_id` 为空时静默跳过，没有报错或提示。
- 比较回执只报「已加入 #38」，没有逐条返回实际成员，模型据此做了错误陈述。

**影响**

- 比较表只有一条时仍显示「2 条成员」的错觉；条件性建议缺少星澜的正式成员身份。
- 用户必须自己查数据库才能发现。

**建议修法**

- Offer 创建时如果没有 application，自动按「规范化公司名 + 岗位」认领或创建一条；至少返回 `applicationId: null` 的显式警告。
- `compare_offers_deep` 对缺少 application 的 Offer 返回 `need_user_input`，不要静默跳过。
- 回执逐条返回 `{applicationId, offerId, added|skipped}`，模型不得越过回执编造成员。
- 回归：先建 Offer 后建 application，比较仍能自动重挂；成员数必须等于选中 Offer 数。

---

## 十二、P2：重复报告与导出滞后

### F-12 谈薪后重评产生重复报告 #21

**现象**

- 星澜 #12 先有报告 #19（2.7）、#20（3.2）。
- 补关联 application 后再次触发评估，又生成 #21（3.2）；`offers.latest_report_id` 变为 21，但 #20 仍存在。
- 导出包仍引用 #20。

**根因**

- 重评路径每次 `INSERT` 新 `offer_reports`，没有「同一 Offer 的当前报告」去重/版本指针语义。
- 补关联 application 被当成一次新的评估请求，触发额外评估。

**影响**

- 报告编号膨胀；导出/比较引用不一致；用户不知道哪份是当前。
- 与 N-19「两套报告编号命名空间」同源。

**建议修法**

- 同一 Offer 的重评更新同一条 current report（或保留版本但明确 latest），`latest_report_id` 唯一指向。
- 仅补 application 关联时不要触发重评；关联与评估分离。
- 导出统一读 `latest_report_id`，并在文首写「as of 报告 #N」。

### F-13 最终包内容滞后

**现象**

- 导出时用 #18/#19/#20；之后生成 #21（3.2），导出仍写 #20。
- 星澜月到手写 17,243；最新计算为 18,706。
- 「比较已持久化，两份 Offer 均为比较成员」在导出时只对字节成立；星澜是后来补的。
- 导出 Run 失败，但文件已生成。

**根因**

- 导出快照在最终修正前构建，没有重新从 DB 拉取 `latest_report_id`/比较成员/金额。
- 导出文本由模型生成，工具只提供部分数据；模型把「计划」写成「已完成」。
- 导出与写入在同一轮，写后读快照没有刷新（N-16 同类）。

**影响**

- 决策包与数据库不一致；对外归档不可直接使用。

**建议修法**

- 导出前强制重新读取：applications、offers、latest_report_id、comparison members、notes；生成 `exportSnapshot` 并记录 `asOf`。
- 事实性字段（金额、状态、成员数）由工具注入，不让模型自由写。
- 导出成功后若 Run 失败，仍返回 artifact 列表和 `verification` 状态，避免用户误判。

---

## 十三、P2：写操作重复调用与工具计数

### F-14 面试反馈轮 4 次写、最终答复退化

**现象**

- 同一轮 `save_application_interview` 被调用 4 次（备注 135/191/68/90 字）。
- 最终答复：「这轮操作步骤较多，我先停在这里。已执行 7 次工具调用（7 次成功）……请先核对」，而不是一句话确认。

**根因**

- 模型在成功回执后仍重复调用；`forced-write-command-*` 的「成功即终止」只覆盖部分命令，`save_application_interview` 没有纳入。
- 工具回执没有强到让模型相信「已写入」，模型继续核对。

**影响**

- 备注可能被多次追加/覆盖；用户看到内部工具计数，体验差。
- 与 N-40 残留同源。

**建议修法**

- 对 `save_application_interview`/`update_application_status` 等写工具，成功回执直接结束本轮；后续同参数调用返回 `reused:true` 并忽略。
- 工具回执明确「本轮备注已写入 N 字，无需重复调用」。
- 回归：一次反馈写入只出现一次工具调用。

---

## 十四、P1：定向简历越权表述（已纠正）

### F-15 v3 自行写「本人确认可接受上海杨浦办公」

**现象**

- 用户只说「当作冲刺机会，仍然投」，没有确认接受上海。
- 定向简历 v3 个人概述写成「杭州（本人确认可接受上海杨浦办公）」。
- 用户纠正后，v4 改为「目标岗位在上海杨浦，异地可行性待本人确认（杭州仍为底线城市）」。

**根因**

- 模型把「仍然投」推断成「接受异地」，没有经过用户显式确认。
- 简历内容校验只检查事实/技能，没有检查「地点接受度」这类偏好事实；用户底线（杭州）没有被作为硬约束参与文本生成。

**影响**

- 简历对外表述与本人真实意愿不一致；若直接投递，会造成误导。

**建议修法**

- 在简历生成前读取 `goals.city`/`dealBreakers`，对「接受异地」「可出差」这类表述加事实门：没有用户显式确认就不得写入。
- 生成后做一次「偏好声明一致性」检查，命中则要求改写为「待确认」。
- 回归：用户只说「冲刺投递」时，简历不得出现「确认可接受异地」。

---

## 十五、P2：JD 正文噪声与入职日期

### F-16 JD 正文混入截图 UI 噪声

**现象**

- JD #33 body 494 字，包含「立即沟通」「更多相似职位」等页面元素。
- 报告 B/G 板块仍能正确判断截断，但关键词抽取/正文质量受影响。

**根因**

- OCR/图片转写没有剥离招聘 App 的 UI 文案（立即沟通/查看更多/收藏/分享/竞争力分析）。
- 截断检测已经做了部分 UI 噪声剥离，但落库正文没有同步清洗。

**建议修法**

- 在 JD 图片转写落库前，按 UI 噪声白名单清洗；保留薪资、地点、招聘者活跃等有效信号。
- 增加 `rawText` 与 `cleanText` 双字段，报告引用 cleanText，审计保留 rawText。

### F-17 Offer 入职日期未结构化

**现象**

- 字节 Offer #11、星澜 #12 的 `start_date` 均为 null；入职日期只写在 `other_benefits` 文本里（2027-01-05 / 2027-01-10）。

**根因**

- Offer 解析器没有从「2027-01-05 入职」抽取 `start_date`；`start_date` 字段未参与写入。

**影响**

- 比较/提醒/合同核对无法按日期排序；决策包靠文本读取。

**建议修法**

- 在 Offer 文本解析中增加入职日期抽取，写入 `start_date`；无法解析则 unknown，不猜。
- 回归：含「2027-01-05 入职」的 Offer 必须落 `start_date`。

---

## 十六、环境问题（非产品缺陷）

- 端口 `3411` 在本机 `EACCES`，本轮改用 `39001`；`APP_ORIGIN` 必须与端口一致，否则登录会 `ORIGIN_FORBIDDEN`。
- Worker 启动时 `baidu-map`、`serpapi` MCP 连接失败，属可选依赖缺失，不影响本轮核心链路。
- `next start` 为生产模式；`.next`/`build/agent-worker.mjs` 时间戳 2026-12-11 22:33，包含本轮所测代码。
- Chromium 测试 profile 曾放在 `.private/...`，运行中的浏览器会锁住 `LevelDB/LOCK`，Turbopack 在应用 `outputFileTracingExcludes` 之前就会读这些文件，导致 `next build` 报 os error 32/33。现由 `npm run build` 的 `prebuild` 自动执行 `scripts/ensure-browser-profile-junctions.mjs`：把 `.private` 下的测试 profile 移到 `~/.zhiyuan/browser-profiles`，再用目录 junction 链回原路径。launcher/脚本仍用旧路径，但字节不再位于仓库的 trace root；不再需要先停浏览器。手动执行：`npm run prepare:profiles`。

---

## 十七、修复优先级建议

1. **P0（先修，否则 A 组无法验收）**
   - F-01 会话级禁令可撤回（profile-signal-capture-policy）
   - F-02 定位来源不存在时结构化回传/补存（profile-fact-service）
   - F-05 备注覆盖与指令污染（update-application-status + write-command）
2. **P1（数据完整性/主线可信度）**
   - F-03 简历提交单 Gate + 清理残留
   - F-04 application.jd_id 回填
   - F-06 导出 Run 终态按 artifact 记账
   - F-07 Offer 意图优先于面试上下文
   - F-08 扫描进度/发现页一致
   - F-09 画像/CV 投影
   - F-10 评分失败分类与反馈投影
   - F-11 Offer 自动关联 application + 比较成员逐条回执
   - F-12 报告 latest 指针
3. **P2（体验/文案）**
   - F-13 导出快照刷新
   - F-14 写成功终止循环
   - F-15 异地偏好事实门
   - F-16 OCR 清洗
   - F-17 start_date 抽取

---

## 十八、结论

这轮不是「跑不通」，而是**主线能跑通、关键数据层大多正确，但在 A 组写入链、最终决定备注、JD 关联和导出终态上有四处必须修的可信度问题**。  
最危险的组合是 F-01 + F-05：一个让用户无法保存，一个让系统把用户指令写进正式记录。两者都属于「事实层」问题，应优先于任何展示/文案优化。

---

## 修复状态（2026-12-12）

P0 + P1 已落地，定向回归 `195/195`、`tsc --noEmit`、生产构建 + worker 构建均通过。

| 编号 | 状态 | 修复要点 |
|---|---|---|
| F-01 | 已修 | 去引号后再判禁令/授权；`profileWriteReauthorized` 显式撤销位；字段级 `只本次会话/不写入`；`current_salary` 不再连带泛化 `salary` |
| F-02 | 已修 | `resolveRefs` 支持 key-only、双向规范化 quote、收集未命中；工具始终返回 `availableRefs` + 下一步 |
| F-03 | 已修（浏览器复验通过） | `isPureResumeDraftSubmitIntent` 阻止同轮“补四项”被先冻结；commit 加 terminal；补事实先改草稿 |
| F-04 | 已修 | 评估持久化 `RETURNING id` 后回填 `jd_id`；`trackApplication` 增加 `reportNum → jds.id` 回退 |
| F-05 | 已修 | 状态迁移默认追加备注；`replaceNote` 显式覆盖；事件写 `previousNotes/noteMode`；元指令不再进入 notes |
| F-06 | 已修（浏览器复验通过） | 导出 Run 用 `completedToolFacts` 恢复已完成标准；已有验证产物时 export/read_file 失败不再触发 recovery |
| F-07 | 已修 | 新增 `isOfferReceiptIntent`；admission/envelope 不再把 Offer 收据强制成 interview；命令优先级与 task journey 加边 |
| F-09 | 已修 | 单边薪资不再 max=min；已持久化 dealBreakers 读路径只 trim/dedupe；CV 读取 `d.data.data` |
| F-10 | 已修 | 内部 rubric 枚举映射为中文；`none` 不再外露 |
| F-11 | 已修 | Offer 无 application 时 canonical 解析；比较逐 Offer 计算并返回 `comparisonSkippedOffers`；addComparison 支持 offerId/canonical 匹配 |
| F-12 | 已修（历史数据方案 B） | 只补 applicationId/比较成员不再新建报告；#21 标记 invalidated、superseded_by=20；Offer #12 latest 指回 #20 |
| F-08 | 已修（P2 本轮） | 进度卡 27/27 后显示「收尾中」并缩短轮询；`/discover` 读 `?scanId=`、回填条件、按本次 scan 过滤；0 结果卡等条件加载后再渲染 |
| F-14 | 已修（P2 本轮） | `save_application_interview` 按 run+application+round 记账，重复调用返回 `reused` 并结束本轮，不再重复写同一轮 |
| F-13 | 已修（浏览器复验通过） | 新增 `get_export_snapshot` 并在 `file_export` 开头强制读取；导出使用 #20/308K、比较成员 #38/#11 与 #39/#12 |
| F-15 | 已修（PostgreSQL 集成测试） | `create_resume_draft` 前读 `goals.city`；未经本轮显式确认的「本人确认可接受<异地>办公」直接拒绝 |
| F-16 | 已修（代码+单测） | `otherBenefits` 不再回退整段文本；JD 正文/UI 噪声丢弃；不属于本 Offer 的 `offerText` 不覆盖快照 |
| F-17 | 已修（代码+单测） | 从「日期 + 入职/到岗/报到」显式句式抽取 `start_date`；Offer #11/#12 历史值已回填 |

浏览器复验：同一 conversation 内“只分析不保存 → 确认保存”已真实写入；`/profile` 6 项 dealBreakers + 14K 以上；`/cv` 已识别画像。F-03「补四项+提交」已复验为单 Gate 且无 `waiting_user`；F-06 已复验为 `export_file` 成功、后续 `read_file` 失败但 Run succeeded，回复为正向确认。F-08 已复验 `/discover?scanId=…` 回填「业务数据分析师/杭州/5」并显示 27 家为空；F-14 已复验同一轮只写 1 条（模型在成功回执后停止重复保存），重复调用守卫由单测覆盖。F-13 已复验 Run `4daac517`：`get_export_snapshot` → `export_file` → stray `read_file` 失败，Run succeeded；新决策包使用报告 #20/308K、比较成员 #38/#11 与 #39/#12，不再引用 #21。

