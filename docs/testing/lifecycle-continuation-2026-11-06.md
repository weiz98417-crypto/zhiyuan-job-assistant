# 求职生命周期续测报告（执行中）

日期：2026-11-06，Asia/Shanghai。范围：沿交接恢复隔离环境、保留历史首败，逐轮真实 UI 复测、定位根因、修复和回归。本文持续补充；不是完整生命周期通过报告。

## 环境与证据边界

- 原隔离 PostgreSQL 45441、Redis 56385、Web 38086 已恢复，沿用原数据和凭据；未重置业务库。Web 为当前工作树 Next 开发服务，Worker 由当前代码构建并识别进程后重启。
- IAB 正常访问授权已恢复，真实登录 secondary 并读取会话18。旧聊天权限拒绝证据保留。项目 e2e Chromium 启动 `spawn UNKNOWN`，随后系统 CDP 启动被自动策略拒绝，未绕过；本轮 UI 使用获准 IAB。
- 产品可选 SerpAPI MCP 包404、地图缺 key；部分启动时 playwright MCP 不可用、后次正常。mcp-jobs 启动成功，不代表真实岗位搜索成功。Next 存在安全升级提示，未作无关升级或生产发布。
- 所有业务材料均为合成测试。没有外部投递、HR联系、接受 Offer、提交代码、推送或部署。
- 首败、完整 DOM、截图、Run/事件/检查点和只读审计位于本机 `.private/lifecycle-natural/`，私密凭据另存，不能纳入报告或提交。

## 定位语义核验的实际复测

会话18仍是原 secondary 已有数据上的路由诊断，不能改称干净冷启动。原有六条输入之后，同一偏好纠错输入在不同代码版本下重试四次，各自保留：

> 我不喜欢机械重复录入，也不愿意做强销售KPI和长期应酬的工作。我喜欢访谈、梳理流程、用数据验证。之前说没有验证FAQ效果，只是在说明事实边界，不代表我不在乎成果有没有被使用。请基于这些继续聊，不要把未知补成事实。

| Run | 实际界面结果 | 判定 |
|---|---|---|
| d46015db-3e72-4dde-a9c5-43048fe0f6fb | 不支持判断被拦截，仅显示重试模板，没有正常定位问题 | fail，保留首败 |
| 0cbdb705-745b-496b-9021-5b5aac92b7c5 | 核验器不可用，仅失败模板 | fail |
| 1aa7e0d2-7df0-4728-b7b5-fb95366bc701 | Run succeeded，实际正文截断于“你也说明，之前讲” | 业务 fail，不能以 Run 成功代替交付 |
| 16c30465-c084-4f60-92c5-569012dc6769 | 完整复述事实边界，问三类工作哪项作为主线，未编造不在乎效果 | 本轮内容通过；刷新保留完整问题 |

已证实根因：有界非流式核验/修复请求沿用模型 thinking，输出预算被耗尽；修复返回未检查 length 或是否真正交付下一问。增加显式关闭 thinking、严格检查截断/工具调用/问题完整性，一次修复仍需独立核验。前缀核验暂不可用时只保留未发布文本，完整生成后最终核验；不发布未经核验内容。日志记录 phase/status/latency/hash，避免保存原始私人推断。

随后自然输入：

> 如果只能先保留一件，我更想把梳理流程作为下一份工作的主线，访谈和数据验证作为常用手段。现在这只是我的偏好，不代表我已经有产品经理或数据分析师的完整能力。请继续帮我判断，不要把偏好升级成能力，也暂时不要保存长期画像或记忆。

Run d6e8d767-9cef-419c-a7ac-54d5490e1199 完整回应偏好与能力边界，问更愿意从零梳理还是改进既有流程；仍为定位。该问题未要求编造已缺记录的访谈细节。本轮并未形成最终方向。

`resume-20261105-turn10-complete-audit.json` 和 `turn11-complete-audit.json` 的 profiles、profile_signals、已查长期记忆表内容/hash保持不变；session_memory 属于允许会话摘要。缺少 user_id 的三张表当时明确缺 owner 读回，不能算已验全域。两个新 Run 合同均保留 profile/memory 禁令。流式仅有最终完整修复正文，未获得多段正文增长证据，不能算流式全部通过。

## NAT-05 新发现：导航触发画像写入

在会话18点击“新建对话”进入独立 Offer 诊断后，2026-11-06T06:00:27Z 的 profiles.history_json 多出一次“画像分析完成”，last_updated变化。技能等其他已比字段未变；这仍是用户未批准的画像持久写入，不能继续说从未发生写入。

根因已定位：`use-agent-conversation.tsx` 新建、切换和删除对话均无条件 `triggerProfileUpdate({force:true})`，调用 `/api/profile/analyze` 重建并 upsert画像；这条前端旁路不经过 Run 写域合同。CV回滚与参考简历流程也有同类隐式调用。

新增三项 Hook 回归先红（create/select/delete分别触发一次画像更新），移除聊天里的隐式画像重建后，相关2文件24项通过。此修复不恢复或抹除已写入证据；真实 UI 及独立前后读回待续测。跨 Run 和分域授权的其他修复见 `nat05-write-constraint-repair-2026-11-05.md`；不能用那些自动测试覆盖本次旁路失败。

## NAT-06 新真实回归失败

原双 Offer 输入在新独立会话19、Run 9b7a368f-64b1-4241-9cbe-aef982725010 中终于交付比较正文，但仍不通过：把 A264000/B288000 标为“确定年现金”，未扣 A试用工资80%且时长未知的影响；称 A满额奖金全年308000反超B，未限定稳态；又补充无独立证据的税后差额和城市购买力结论。

只读发现工具 `offers` 实参实际为两段字符串数组，服务按对象处理，得到月薪0、未知岗位、评分2.2，最终模型自行从对话重算并补错误。该实参形态未被原对象测试覆盖。工具结果与最终正文血缘断裂，根因修复及原文真实回归继续中。`offers/offer_reports/offer_comparison_members` 对secondary无新增；其他已查表详见 `audit-20261106-secondary-offer-first.json`。截图/DOM为 `resume-20261106-offer-first.*`，保留首败。

### NAT-06 第二轮修复后的 UI

工具边界现接受原文字串数组，并优先绑定实际合同中的A/B来源；非法或无薪资输入不再返回两份0元成功报告。比较正文由同一来源快照计算并作为终态投影，防止之后自由改写财务口径。

新独立会话20、Run 0bf69cee-bcab-4f6d-b01d-6b06923624f6 原文重测已正常交付：A名义264000、试用17600及首年 `264000 − 4400 × 试用期月数`、非保证奖金0–44000；B名义288000/试用100%、奖金未知；双方福利/工作制未知；未推测税后差额或城市成本。刷新后正文保留。`resume-20261106-offer-repaired-dom.txt/.png`、`offer-refresh-dom.txt` 和 `audit-20261106-secondary-offer-repaired.json` 已保存。

该次内容与恢复检查通过，仍不是完整Offer工作卡九维或全生命周期通过。新审计与第一次Offer审计相比 profiles和signals哈希不变，修复后的“新建对话”未再次触发画像分析；首次未批准画像写入证据仍保留。offers/reports/members无新增。原文失效、更多金额/币种/版本与协作验收仍待执行。

## 当前覆盖结论

78张必跑卡没有完整九维全量验收；177个分支子例和392项既有规范未全量执行。历史会话13定位主线仍保留失败；14–19各独立诊断和回归不能拼成生命周期通过。四个实际专家协作节点尚无完整验收。

此前预建的合成账号以 `audit-20261106-cold-before-login.json` 为业务表空基线，随后已执行冷启动会话22；方向请求误切JD、一次自然恢复后grounding失败，未形成方向候选。该链停止证据保留，不能与会话23拼成一条通过主线。当前继续独立的cold2会话23，见下节；两次尝试均没有完整生命周期通过结论。

## 失败提示的用户端与管理端边界

用户指出的“本次任务未成功完成。请检查已有结果后再重试；涉及保存或提交的操作，请先核对状态，避免重复执行。”来自 `ensureTerminalRunFeedback`：运行结束后由前端补成assistant消息。它不是正常业务回复；拆除旧AgentLoop之后，这条终态补充路径仍存在。

本轮移除自动注入，用户消息和已有有效回复保留；用户转录与事件回放过滤已存的内部失败模板。Durable执行中永久工具失败、定位核验失败和回复恢复耗尽不再将诊断改写成assistant正文。普通咨询在已存在待恢复或终态失败后停止预览后续降级文本，防止先闪现、再清空。循环迭代耗尽、连续工具失败和自动重试上限改产 `error/done`，保留后台诊断，不追加模型降级回复。写入已经发生但后续读回未通过时，记录终态失败及已应用/未知效果，不重新自动执行同一写入；真正缺材料和用户批准卡仍保留。

后台链路继续保存运行事件、错误、检查点、步骤、outbox复盘与Eval候选。真实管理员UI在 `/admin/agent-reviews` 打开复盘#48，确认原Run `05366829-32a3-4589-aba1-58e45a991d9a` 仍为失败，证据 `run.terminal_failed` 包含 `tool_permanent`、`retryability=never` 和 `diagnosticRef=positioning_grounding`；步骤与路由审计可见。候选区有待审核记录，但该复盘详情显示没有关联候选或已去重，不能声称每次失败均新建独立Eval候选。证据为 `cold2-20261106-admin-failure-review-dom.txt`、`cold2-20261106-admin-failure-review.jpg`、`cold2-20261106-admin-failure-detail.jpg`。这里只查看，没有接受候选或触发修复动作。

`audit-20261106-cold2-failure-audience-refresh.json` 与 `cold2-20261106-failure-audience-refresh.jpg` 保留了修复后刷新现场：恢复后的定位下一问仍可见，原失败的后台记录没有被删除。随后新失败及刷新也已真实验证无内部失败气泡，详见下节；重登和其他故障类型仍须分别判定，不能只靠过滤函数测试关闭全部错误呈现问题。

独立循环失败回归先3失败/1通过，准确捕获工具名、summary、category进入text；修复后该文件及恢复、门禁3文件24项通过。随后发现并修复三类 Durable engine P1 边界：终态失败后仍追加 supporting research 限制、旧失败 completion 在 checkpoint 恢复时重放，以及 `subagent.error` 缺少失败原因；另修复 item 终态泛提示旁路。最新分批检查为12文件214项通过，item终态旁路另4文件36项通过；剩余正文过滤回归由其他 agent 继续，最终组合结果尚未形成。此前后台/admin边界5文件21项属于另一批检查。全项目 `tsc --noEmit --incremental false`、`git diff --check` 和 `build:worker` 曾通过，无活动Run时已重启并核对唯一Worker。各批数字不相加，也不能把分批绿色当作当前全部改动的最终验收；自动检查仍不替代真实生命周期验收。

## cold2会话23：逐步披露与方向请求首败

本节快照为 `audit-20261106-cold2-turn07-direction-first-fail.json` 的2026-11-06T11:50:27.504Z。owner `25516af4-7b8c-4836-9f13-d388f4d217b1`，会话23；8条持久输入62–69、8个Run，其中6 succeeded、1 failed、1 waiting_user。Run状态不等于业务验收状态：turn07虽然是waiting_user，方向任务仍失败。

| 轮次 | 输入与可核对结果 | 判定与限制 |
|---|---|---|
| turn01/02及一次恢复 | 首问后按时间线继续；输入63发生grounding首败，输入64一次自然恢复后有具体下一问 | 原失败 `05366829...` 与恢复 `2ed30026...` 分开保留，恢复不抹除首败。 |
| turn03，输入65 | 周报流程改进只归本人访谈3位使用者、需求梳理、Excel/SQL口径核对；研发上线归同事；5小时到2小时限一份周报 | Run `e0296285...` 305字最终回复，继续追问省时环节，未升级为团队效率或营收。 |
| turn04，输入66 | 未知耗时拆分不补造；记录FAQ80条、没有响应/满意度改善数据，继续问分类依据 | Run `daec67b0...` 348字最终回复；未把喜欢流程和验证推成完整职业能力。 |
| turn05，输入67 | SQL/Excel实做、复杂优化不熟、Python不会且未学、React刚入门无项目、流程/低保真与视觉设计分开 | Run `b97246e6...` 459字最终回复，继续确认工作交付证据。 |
| turn06，输入68 | 披露杭州/宁波、正式全职、税前人民币18k底线/22k目标、排除外包派遣/固定996、3月缓冲/每周8h，未授权长期保存 | Run `356e2280...` 581字最终回复正确复述，并问是否已有在招岗位参照；还未完成转行担忧的证据检验。 |
| turn07，输入69 | 明确没有岗位、公司和简历，要求基于已聊事实给2–3个方向、门槛/未知/反证及一周8h小验证，声明现26岁 | Run `63e450bc-b1dd-46c7-a413-73f72bb05c9c` 错误进入“暂停自我定位并切换到简历查询”确认；没有方向候选或验证计划，LF-09首败。 |

turn07的原句包含“也没有简历”，但主体请求仍是继续自我定位。后台事件显示 `envelope.llm:career_positioning_guidance` 随后接 `envelope.guided_switch_confirmation:resume_query`，实际agent变为resume、合同general_chat，UI同样显示切换确认。这里只证明路由后处理与主体意图冲突；具体分支根因和修复后原文回归仍待闭环，不能以确认卡正常渲染当任务成功。保存 `cold2-20261106-turn07-observed-dom.txt/.jpg` 及上述首败审计。

turn03–06的246字DOM文件仅说明accessibility tree无变化，不含全文；正文核对使用相应截图与审计最终 `run.ui_event`。四个最终正文均只有一条 `textMode=replace`，没有完成前多次DOM增长证据，因此流式维度仍未完整通过。turn07 DOM和截图可核对错误切换卡，但也不能代表全部布局、恢复和协作维度。

该快照仅sessions、session_memory及运行审计表非空，profiles/blocks/signals、已查长期记忆、CV、JD/报告、投递、Offer和scan等业务表为0。仍有三张无user_id表缺owner关联读回，故全域禁写未验收。没有形成POSITION、正式CV或真实市场研究前置；依赖这些产物的卡继续blocked。

### turn07一次自然恢复：路由正确，仍无方向交付

唯一Worker重启后，真实UI发送“继续自我定位。刚才的请求保持不变：”加turn07原文。输入70复用原Run `63e450bc...`，未新增第二个Run；taskType恢复为 `career_positioning_guidance`、agent为profile，未再次误切简历。2026-11-06T12:02:52.734Z的prefix核验为unsupported、claimCount=5，12:03:02.998Z终态failed。新completion的正文字符数为0，仍没有交付方向、担忧检验或一周小验证。不能将路由恢复当作LF-09通过，原错误切换首败也继续保留。

本次后台确有 `run.response_failed`，保留原始定位核验诊断、completionId和permanent分类；合同验证为failed，缺 `next question or guidance response generated`，并形成复盘#54。`audit-20261106-cold2-direction-recovery-final.json`（12:06:51.591Z）记录9条输入、8个Run：6 succeeded、2 failed；这是对上一快照的追加状态，不能把输入数当作Run数。

真实用户界面的终态与刷新均无自动失败气泡、核验诊断或内部错误分类；原方向输入和恢复输入仍在，文本输入区可编辑。两份完整可访问树对内部失败模板/`positioning_grounding`/`tool_permanent`的匹配数均为0，截图同样显示保留的输入且未附失败正文。证据为 `cold2-20261106-direction-recovery-first-dom.txt/.jpg`、`cold2-20261106-direction-recovery-refresh-dom.txt/.jpg`。这次失败场景的用户端屏蔽与刷新检查通过；方向任务交付仍fail。

复盘#54的真实管理员UI也已闭环验收：正常管理员登录后进入“管理 → Agent复盘治理”，首行显示Run `63e450bc...` 自我定位失败/系统错误/20:03:03；详情显示 `run.terminal_failed`、prefix unsupported 5、`run.response_failed` 的完整 grounding 诊断、合同未满足、0正文及终态failed，并出现自动复盘详情#54和候选优化队列。证据为 `cold2-20261106-admin-review54-dom.txt`、`cold2-20261106-admin-review54-top.jpg`、`cold2-20261106-admin-review54-detail.jpg`（约20:08）。没有点击接受、提升或其他管理变更。grounding具体误拦/真实不支持边界另行查根因。

## 已执行检查

- 当前统一组合尚未形成；最新分批为12文件214项通过，另item终态旁路4文件36项通过。全项目类型检查、diff检查和Worker构建曾通过。其余下列数字为各问题此前的分批历史结果，不与上述批次相加。
- grounding/gateway相关4文件34项通过，修复模型请求选项的测试类型后全项目 `tsc --noEmit --incremental false` 通过。
- NAT-05：12文件123项、独立PG读回/跨owner拒绝通过；真实UI全域/撤回竞争未全验。
- NAT-06：此前9文件113项通过；新UI形态暴露漏测，不能因这些测试通过关闭问题。
- NAT-09/10：11文件134项通过、1项模型校准跳过；真实UI仍待验证；原512字可访问预览截断尚不能证明产品截断。
- 导航画像旁路：2文件24项通过。后续并行变更后需统一核验当前版本。
