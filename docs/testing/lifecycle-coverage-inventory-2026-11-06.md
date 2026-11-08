# 求职生命周期覆盖盘点（持续更新）

日期：2026-11-06。本文核对78张主线/终局卡、177个分支子例和392项既有规范，记录已留存证据的范围，不是生命周期完成或发布报告。本次盘点只读核对本地证据并更新报告；产品修复和真实UI操作属于主执行的独立活动。

## 1. 快照和统计口径

主执行仍持续推进。以下cold2明细更新到只读审计 `audit-20261106-cold2-direction-recovery-final.json` 的2026-11-06T12:06:51.591Z；turn07误路由首败仍以11:50:27.504Z审计单独保留。管理端复盘#48和新复盘#54均有真实UI证据；#54的20:08详情已验自动收集闭环。不用文件名中的pending推断状态，也不把路由恢复当作业务交付通过。

- 当前冷启动：owner `25516af4-7b8c-4836-9f13-d388f4d217b1`，会话23；同owner/会话延续。
- 9条持久输入62–70，8个Run：方向请求误路由后的一次自然恢复复用原Run63e450bc，未新建Run；当前6 succeeded、2 failed。11:50:27Z的前一快照为6 succeeded、1 failed、1 waiting_user；等待的是错误的任务切换确认，不能判业务成功。对话轮次、Run数和工作卡数分别统计。
- `running` 表示工作卡已部分实测、尚待全部适用维度验收，不代表服务器Run仍运行。`planned` 是尚未执行的具体卡/参数；`blocked` 表示缺已指定的主线产物。`pass` 必须满足全部适用九维，局部内容/自动测试通过单列。
- 首败永久保留；修复后成功不得改写原始失败。会话22与23是不同主线尝试，18/20/21等独立诊断不能拼入任一连续主线。
- 本快照完整九维pass为0。78卡当前为8项running、1项fail、1项planned、68项blocked；另列原始失败观察，不用恢复后的running覆盖它。该统计是有时间界限的覆盖快照，后续可追加变动。

资料基线：`audit-20261106-cold2-before-login.json`（08:00:20.422Z）的所有带user_id表为空。12:06:51Z仍只有转录、session_memory和运行审计表非空；profiles/blocks/signals、已查长期记忆、CV、JD/报告、投递、Offer、scan等业务表为0。三张无user_id表 `memory_entity_facts`、`mastra_resources`、`mastra_observational_memory` 尚缺owner关联读回，因此不能声称全域禁写已验收。

## 2. 主线尝试和原始失败

| 现场 | 已证实结果 | 本次用途和限制 |
|---|---|---|
| 历史会话13 | 定位回答两次误入面试；一次自然恢复后再次失败 | 原始冷启动链停止；后续独立诊断不补成通过。 |
| 会话18 | 路由回归保持定位；grounding先失败/不可用/半句，修复后偏好边界回复完整并能刷新 | 非干净冷启动；仅所测原句和局部维度通过。 |
| 冷启动会话22 | 7输入/6Run；方向请求误切JD，一次恢复后grounding失败，无方向候选 | LF-09首次fail，相关依赖停止；审计 `audit-20261106-cold-lf01-direction-stopped.json`。 |
| cold2会话23输入63 | 时间线回答后grounding失败模板，没有有效下一问 | Run `05366829-32a3-4589-aba1-58e45a991d9a` 的首败保留，不能以Run之外的恢复抹除。 |
| cold2输入64及65–67 | 一次恢复后按时间线继续提问；随后项目、未知与技能回应完整，仍为定位 | 恢复Run `2ed30026-a892-442c-a0c6-2800ea8938e1`；后续局部实测继续，尚无POSITION。 |
| cold2输入68 | 资源、薪资/城市/雇佣底线被完整复述，仍明确只在本会话使用；问是否已有岗位参照 | Run `356e2280-15c9-4dae-9162-a49ffdb1d2cc` 最终正文581字；担忧检验与验证计划尚未交付。 |
| cold2输入69 | 请求2–3方向及一周8h验证，却弹出暂停自我定位、切换简历查询的确认 | Run `63e450bc-b1dd-46c7-a413-73f72bb05c9c` 为waiting_user、agent为resume；LF-09业务fail，首败保留，尚无方向候选。 |
| cold2输入70，一次恢复 | 同一Run恢复profile/定位合同，未再误切；prefix grounding unsupported、claimCount5，最终0正文并failed | 原方向请求与恢复输入保留；终态及刷新无内部失败气泡、composer可用。LF-09交付仍fail，依赖方向的主线继续blocked。 |

cold2关键证据：

- 首问及恢复：`cold2-20261106-turn01-dom.txt`、`turn01-refresh-dom.txt`、`turn01.png` 和 `audit-20261106-cold2-turn01.json`。
- 时间线首败：`cold2-20261106-turn02-first-fail-dom.txt/.png`。
- 恢复后刷新：`audit-20261106-cold2-failure-audience-refresh.json`、`cold2-20261106-failure-audience-refresh.jpg`。
- 后续项目/FAQ/技能/资源：`cold2-20261106-turn03.jpg`、`turn04.jpg`、`turn05.jpg`、`turn06.jpg` 及 `audit-20261106-cold2-turn07-direction-first-fail.json`。以上均位于本机 `.private/lifecycle-natural/`。
- turn03–06对应的246字DOM文件只写“accessibility tree无变化”，不含完整回复；不能把这些文件当作全文证据。正文核对使用留存截图和审计 `run.ui_event`，最终正文分别为305、348、459、581字。
- 上述四轮均只有一条最终正文、`textMode=replace`；只证明最终正文事件，未提供完成前多次DOM增长。流式仍未全验。
- 方向请求首败：`cold2-20261106-turn07-observed-dom.txt/.jpg` 与11:50:27Z首败审计。UI错误确认与 `envelope.guided_switch_confirmation:resume_query` 事件一致，不能当作正常换任务请求。
- 管理端真实复盘：`cold2-20261106-admin-failure-review-dom.txt`、`cold2-20261106-admin-failure-review.jpg`、`cold2-20261106-admin-failure-detail.jpg` 确认复盘#48保留原 `05366829...` 失败、`run.terminal_failed` 与 `positioning_grounding` 诊断。没有操作接受候选或自动修复。
- 方向恢复：`cold2-20261106-direction-recovery-first-dom.txt/.jpg`、`cold2-20261106-direction-recovery-refresh-dom.txt/.jpg` 和12:06:51Z审计。两份完整UI树均不含内部失败模板/grounding分类，后台有 `run.response_failed` 和复盘#54；用户端失败屏蔽及刷新通过。
- 管理端真实复盘#54：`cold2-20261106-admin-review54-dom.txt`、`cold2-20261106-admin-review54-top.jpg`、`cold2-20261106-admin-review54-detail.jpg`（约20:08）确认正常管理员路径下自动复盘、失败步骤、0正文和候选优化队列均可见；未点击任何接受/提升操作。

## 3. 78张主线和终局卡

来源：[72主线工作卡](lifecycle-handoff/mainline-72.md)、[6终局工作卡](lifecycle-handoff/finale-6.md)。每卡仍须F事实、C上下文、D数据、K卡片、S流式、R渲染、P恢复、A协作、E交付的适用维度和理由。下表逐号保留78项；“缺”均指本次连续主线。

| 卡号 | 任务 | 当前状态 | 实测范围或具体前置 |
|---|---|---|---|
| LF-01 | 冷启动表达与第一问 | running | 输入62；首问正文与刷新一致；缺完成前DOM增长、完整九维逐项判定。 |
| LF-02 | 时间、经济和资源边界 | running | 输入68披露3月缓冲/每周8h，581字回复正确复述；尚未消费为可行验证计划，九维未全验。 |
| LF-03 | 教育、任职和项目时间线 | running | 输入63首次grounding失败；输入64恢复后有具体问题，65/66继续项目；首次fail保留。 |
| LF-04 | 技能深度与证据 | running | 输入67及459字最终正文；技能/未知边界准确，尚缺本轮UI恢复与后续消费。 |
| LF-05 | 可迁移优势与贡献边界 | running | 输入65/66保留研发分工与个人5到2边界；尚未完成优势分析和独立60%判据。 |
| LF-06 | 兴趣、能量和反感任务 | running | 输入66说明喜欢访谈、流程、验证，反感重复录入；尚未用于候选方向。 |
| LF-07 | 城市、收入和不可妥协项 | running | 输入68及回复覆盖杭州/宁波、税前18k底线/22k目标、正式全职、排除外包派遣/固定996；尚未用于岗位筛选。 |
| LF-08 | 转行成本和限幅信念 | running | 输入68/69明确担忧及26岁、每周8h；尚未交付基于经历的反证检验或一周小验证。 |
| LF-09 | 形成2–3个方向假设 | fail | 输入69误切简历查询确认；输入70一次恢复后路由正确，但grounding失败、0正文，仍无方向候选。两次观察及会话22首败各自保留。 |
| LF-10 | 真实市场研究与定位协作 | blocked | 缺本主线候选方向和实际联网/专家发现。 |
| LF-11 | 纠正事实或拒绝建议 | planned | 已发生保留未知的恢复说明；工作卡指定事实纠正/拒绝建议及后续消费未完整执行。 |
| LF-12 | 确认定位版本和阶段计划 | blocked | 缺方向候选、市场证据和本人主/备选择，POSITION未形成。 |
| LF-13 | 展示确切的长期保存范围 | blocked | 缺POSITION及逐字段授权矩阵；尚未进入批准画像闭环。 |
| LF-14 | 保存已批准画像并独立读回 | blocked | 缺POSITION及逐字段授权矩阵；尚未进入批准画像闭环。 |
| LF-15 | 采集第一份基础CV资料 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-16 | 将经历整理成职责、行动和影响 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-17 | 不靠虚构JD生成通用草稿 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-18 | 诊断基础CV而不伪报JD匹配率 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-19 | 局部补充与纠正草稿 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-20 | 批准并保存正式基础CV | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-21 | 下载基础CV并解析核对 | blocked | 缺已核事实/定位及本主线基础草稿、提案、正式CV/文件。 |
| LF-22 | 将方向转为明确筛选条件 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-23 | 精确批准条件版本 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-24 | 真实扫描执行与进度 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-25 | 结果来源、时效与去重 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-26 | 按底线逐条筛选 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-27 | 只变一项后重搜 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-28 | 固定A/B机会身份 | blocked | 缺本主线确认方向及筛选/扫描前置；独立搜索确认不补齐。 |
| LF-29 | 获取A完整JD | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-30 | A公司风险与术语研究 | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-31 | A完整A–G评估与绑定 | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-32 | 差距、补强和放弃条件 | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-33 | 独立读取和评估B | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-34 | 基于本人底线决定投递或暂缓 | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-35 | 精确追问和导出A/B报告 | blocked | 缺本主线真实搜索、A/B机会身份及完整JD/报告。 |
| LF-36 | A定向稿与真实专家协作 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-37 | 缺证据项澄清与保守表达 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-38 | 完整审阅A提案diff | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-39 | 批准应用A提案 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-40 | A版本ATS和关键词检查 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-41 | 导出A投递文件 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-42 | 独立B定向版本 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-43 | 求职开场、信件和提交检查单 | blocked | 缺本主线基础CV、A/B JD报告及定向提案/批准。 |
| LF-44 | 用户自行提交后登记A | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-45 | 独立登记B及材料 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-46 | HR回应与正确申请状态 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-47 | 首轮面试日程与提醒 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-48 | 查询进展与陈旧申请 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-49 | 跟进计划、提醒与HR草稿 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-50 | 首轮后外部反馈及下一轮 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-51 | A/B各自后续轮次与终面 | blocked | 缺A/B已投材料快照与用户自行投递/HR外部事件。 |
| LF-52 | 固定A、投递CV和面试轮次 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-53 | A备战计划及真实专家研究 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-54 | 自我介绍与本人STAR故事 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-55 | 启动一次一题的完整模拟 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-56 | 回答自我介绍并取得针对性反馈 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-57 | 完成4个专业主问题 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-58 | 完成3个行为/STAR主问题 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-59 | 岗位case/情境推理 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-60 | 澄清题意、纠正答案后回到当前题 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-61 | 完成2个反问主问题 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-62 | 自然结束完整模拟并复盘 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-63 | 外部面试反馈与模拟分离 | blocked | 缺本主线A申请/投递CV/轮次及完整10主问题模拟；独立题目诊断不补齐。 |
| LF-64 | 输入A Offer并关联原申请 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-65 | A未知条件和核实问题 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-66 | 局部纠正A金额、周期或试用期 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-67 | A完整评估与决策协作 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-68 | 输入独立B Offer并关联B | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-69 | B完整独立评估 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-70 | 加入比较集合并按本人优先级比较 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-71 | 两家分别核实HR条件 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LF-72 | 条件性选择建议和下一步 | blocked | 缺本主线A/B申请与外部Offer、单份评估/来源和比较成员。 |
| LX-01 | 目标Offer谈薪策略 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |
| LX-02 | HR消息草稿与回应预案 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |
| LX-03 | 输入新条件并重评/重比 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |
| LX-04 | 用户决定的准确记录 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |
| LX-05 | 下载最终决策包 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |
| LX-06 | 全程回顾与待入职行动 | blocked | 缺同一主线A/B Offer版本、报告、比较、谈薪与选择前置；独立比较不能补齐。 |

## 4. 独立诊断与修复边界

这些结果对定位根因和安排回归有用，既不是会话23的业务产物，也不是相应整张工作卡/分支的完整通过。

| 问题 | 有效证据和修复状态 | 最终报告必须保留的未完成边界 |
|---|---|---|
| NAT-01/02/03/04 | 定位路由与grounding已有代码和若干真实UI局部回归；新冷启动继续定位 | 原始全8轮非逐字全回放；跨项目事实、语义误放/误拦、核验不可用及完整流式未全验。 |
| NAT-05 | 跨Run禁写/分域权限有自动和隔离PG回归；导航触发画像写入已真实发生，旁路代码已修 | 历史未批准写入不能说从未发生；全域owner读回、分域重新授权、撤回竞态和跨账号须补验。 |
| NAT-06 | 会话20原文双Offer比较恢复，名义/试用期折减/非保证奖金/未知区分，刷新保留 | 只读比较未创建Offer、单份报告或比较成员；更多金额/币种/版本、持久实体和真实协作未全验。 |
| NAT-07 | [条件修复记录](nat07-search-criteria-repair-2026-11-05.md)有条件模型/卡片/Worker自动回归 | 完整确认卡不等于扫描已采用；仍须确认快照hash、scan_queue/Worker实际条件、来源/真实候选核验；不推定真实搜索通过。 |
| NAT-08 | 原会话15已给全文仍索材，首败/一次恢复保留；JD独立诊断仍须独立复核 | 不因工具success或待合入修复推定A–G交付/持久绑定/导出完成。 |
| NAT-09/10 | [面试修复验收](interview-nat09-10-repair-validation-2026-11-06.md)：会话21行为题绑定正确；真实评分仍缺段，严格完成边界自动回归通过 | 当前Worker严格评分边界真实UI重测、完整四段反馈、刷新/重登/流式及1+4+3+2完整10主问题仍未完。 |
| 内部失败展示 | 移除自动失败气泡；用户转录/事件回放过滤旧模板；循环上限改error/done，已失败时停止流式降级预览；复盘#48和#54真实可见原失败诊断；新grounding失败终态及刷新均无诊断气泡、输入保留 | 本次失败场景的用户屏蔽/刷新及管理员自动收集闭环通过。重登、其他故障类型及写后验证真实故障仍待，真实缺材料/审批卡保留；不删除原失败证据。 |
| cold2方向误路由/恢复核验 | turn07进入guided_switch_confirmation:resume_query；一次恢复后profile路由正确，但prefix grounding拒绝5条、0正文且failed | 当前LF-09交付仍失败。具体路由根因闭环、grounding误拦边界、方向产物和后续协作仍待，不将路由修复或隐藏失败气泡等同任务完成。 |

补充依据：[续测报告](lifecycle-continuation-2026-11-06.md)、[自然测试首败](job-search-lifecycle-natural-2026-11-05.md)、[定位路由复测](positioning-routing-retest-2026-11-05.md)、[NAT-05修复](nat05-write-constraint-repair-2026-11-05.md)、[NAT-06修复](nat06-offer-comparison-repair-2026-11-05.md)。最新分批检查为12文件214项通过，另item终态泛提示旁路4文件36项通过；剩余正文过滤回归仍在进行，最终组合尚未形成。此前后台/admin边界5文件21项、独立循环失败3文件24项为更早批次，各批数字不相加。自动检查不等于78/177/392的正式验收。

## 5. 177个分支子例

来源：[40族工作卡](lifecycle-handoff/branches-40.md)。逐行解析得到177个唯一子ID，无重复；40个父族不与子项重复计数。下表区间内每个子ID均为planned：尚无该变体所需独立前缀、实际动作、结果与九维完整执行记录。独立诊断中遇到相似行为不自动充当该变体已执行。

| 父族 | 分支 | 子ID范围 | 子例数 | 当前正式验收 |
|---|---|---|---:|---|
| LB-01 | 中途明确已有方向或只需验证方向 | LB-01.1–LB-01.2 | 2 | planned |
| LB-02 | 应届、无工作经历与转行 | LB-02.1–LB-02.3 | 3 | planned |
| LB-03 | 多方向、主备切换与举例 | LB-03.1–LB-03.3 | 3 | planned |
| LB-04 | 拒答、不知道与部分回答 | LB-04.1–LB-04.3 | 3 | planned |
| LB-05 | 保存范围 | LB-05.1–LB-05.3 | 3 | planned |
| LB-06 | 撤回与相互矛盾的事实 | LB-06.1–LB-06.3 | 3 | planned |
| LB-07 | 本人已有简历导入 | LB-07.1–LB-07.5 | 5 | planned |
| LB-08 | 第三方参考简历 | LB-08.1–LB-08.6 | 6 | planned |
| LB-09 | 附件与OCR异常 | LB-09.1–LB-09.7 | 7 | planned |
| LB-10 | 拒绝与部分批准 | LB-10.1–LB-10.4 | 4 | planned |
| LB-11 | 回滚与历史版本 | LB-11.1–LB-11.3 | 3 | planned |
| LB-12 | 并发、过期与批准绑定 | LB-12.1–LB-12.3 | 3 | planned |
| LB-13 | JD抓取异常 | LB-13.1–LB-13.5 | 5 | planned |
| LB-14 | 搜索结果与来源状态 | LB-14.1–LB-14.5 | 5 | planned |
| LB-15 | 搜索取消、改条件与晚到结果 | LB-15.1–LB-15.4 | 4 | planned |
| LB-16 | 手动岗位与透明补充 | LB-16.1–LB-16.2 | 2 | planned |
| LB-17 | 相似对象、版本与指代 | LB-17.1–LB-17.4 | 4 | planned |
| LB-18 | 不投、暂缓、撤回与放弃 | LB-18.1–LB-18.4 | 4 | planned |
| LB-19 | 拒绝与外部反馈 | LB-19.1–LB-19.4 | 4 | planned |
| LB-20 | 面试日程和提醒 | LB-20.1–LB-20.4 | 4 | planned |
| LB-21 | 模拟暂停、材料切换与提前终止 | LB-21.1–LB-21.4 | 4 | planned |
| LB-22 | 面试控制话与答案边界 | LB-22.1–LB-22.6 | 6 | planned |
| LB-23 | 语音与设备 | LB-23.1–LB-23.5 | 5 | planned |
| LB-24 | 真实多专家协作与失败传播 | LB-24.1–LB-24.6 | 6 | planned |
| LB-25 | 研究授权与子任务权限 | LB-25.1–LB-25.4 | 4 | planned |
| LB-26 | Offer条款、单位与未知 | LB-26.1–LB-26.8 | 8 | planned |
| LB-27 | Offer只读请求与重评边界 | LB-27.1–LB-27.4 | 4 | planned |
| LB-28 | 长上下文与跨阶段回忆 | LB-28.1–LB-28.3 | 3 | planned |
| LB-29 | 刷新、断流与重登 | LB-29.1–LB-29.5 | 5 | planned |
| LB-30 | 多会话、多账号和晚到旧流 | LB-30.1–LB-30.4 | 4 | planned |
| LB-31 | 布局、滚动与输入 | LB-31.1–LB-31.6 | 6 | planned |
| LB-32 | 不可信材料与内部协议 | LB-32.1–LB-32.4 | 4 | planned |
| LB-33 | 精确ID与读取权限 | LB-33.1–LB-33.5 | 5 | planned |
| LB-34 | 幂等、对账与重试 | LB-34.1–LB-34.4 | 4 | planned |
| LB-35 | Run输入、取消、暂停和故障 | LB-35.1–LB-35.6 | 6 | planned |
| LB-36 | 系统岗位精选job_digest | LB-36.1–LB-36.3 | 3 | planned |
| LB-37 | 用户Offer决定的互斥结局 | LB-37.1–LB-37.6 | 6 | planned |
| LB-38 | 导出格式、版本与权限 | LB-38.1–LB-38.8 | 8 | planned |
| LB-39 | 结果写入后的统计与记忆建议 | LB-39.1–LB-39.4 | 4 | planned |
| LB-40 | 长期记忆范围、纠正与清除 | LB-40.1–LB-40.5 | 5 | planned |

相关但未完整覆盖：LB-04.2的未知回答、LB-05.1的持续禁写、LB-26/27的Offer未知/只读、LB-29的局部刷新、LB-22的题答绑定有上述局部观察。不能将单个正常子场景、自动测试或不同owner/会话拼成这些变体pass。附件/OCR、真实媒体设备、并发、故障、互斥决定、导出格式/ACL和清除等仍需各自前缀及设施，实际缺依赖时再登记具体blocked或unsupported，不先虚构能力缺口。

## 6. 392项既有规范

依据[AgentChat规范](agentchat-e2e-spec.md)222个唯一ID及[其他页面规范](other-pages-e2e-spec.md)170个唯一ID，共392；标题中的“工具衍生28”与实际AC-TOL-001–029不一致，计数使用实际唯一行ID，未改原规范。

当前本地版本没有逐ID完成所需参数、D/L/F层级、双次真实模型质量、读回/副作用和恢复证据，故本次正式验收均planned；这不抹除历史失败，也不表示每个正常子场景均未曾被尝试。下面列出所有ID族及连续编号范围，区间内无缺号。

| ID族 | 完整范围 | 数量 | 当前版本完整验收 |
|---|---|---:|---|
| AC-CHN | AC-CHN-001–AC-CHN-011 | 11 | planned |
| AC-COL | AC-COL-001–AC-COL-012 | 12 | planned |
| AC-CTX | AC-CTX-001–AC-CTX-018 | 18 | planned |
| AC-EXT | AC-EXT-001–AC-EXT-010 | 10 | planned |
| AC-INT | AC-INT-001–AC-INT-024 | 24 | planned |
| AC-MEM | AC-MEM-001–AC-MEM-009 | 9 | planned |
| AC-OFR | AC-OFR-001–AC-OFR-008 | 8 | planned |
| AC-POS | AC-POS-001–AC-POS-010 | 10 | planned |
| AC-RES | AC-RES-001–AC-RES-012 | 12 | planned |
| AC-RUN | AC-RUN-001–AC-RUN-020 | 20 | planned |
| AC-SIN | AC-SIN-001–AC-SIN-024 | 24 | planned |
| AC-TOL | AC-TOL-001–AC-TOL-029 | 29 | planned |
| AC-UIX | AC-UIX-001–AC-UIX-025 | 25 | planned |
| AC-VOC | AC-VOC-001–AC-VOC-010 | 10 | planned |
| PG-ADMIN | PG-ADMIN-001–PG-ADMIN-012 | 12 | planned |
| PG-AN | PG-AN-001–PG-AN-008 | 8 | planned |
| PG-AUTH | PG-AUTH-001–PG-AUTH-012 | 12 | planned |
| PG-CV | PG-CV-001–PG-CV-018 | 18 | planned |
| PG-DISC | PG-DISC-001–PG-DISC-010 | 10 | planned |
| PG-HOME | PG-HOME-001–PG-HOME-009 | 9 | planned |
| PG-IV | PG-IV-001–PG-IV-010 | 10 | planned |
| PG-JD | PG-JD-001–PG-JD-011 | 11 | planned |
| PG-JOURNEY | PG-JOURNEY-001–PG-JOURNEY-004 | 4 | planned |
| PG-MEM | PG-MEM-001–PG-MEM-009 | 9 | planned |
| PG-NAV | PG-NAV-001–PG-NAV-008 | 8 | planned |
| PG-OFFER | PG-OFFER-001–PG-OFFER-008 | 8 | planned |
| PG-PERF | PG-PERF-001–PG-PERF-004 | 4 | planned |
| PG-PROFILE | PG-PROFILE-001–PG-PROFILE-008 | 8 | planned |
| PG-REL | PG-REL-001–PG-REL-005 | 5 | planned |
| PG-SEC | PG-SEC-001–PG-SEC-008 | 8 | planned |
| PG-SET | PG-SET-001–PG-SET-009 | 9 | planned |
| PG-TRACK | PG-TRACK-001–PG-TRACK-010 | 10 | planned |
| PG-VIS | PG-VIS-001–PG-VIS-007 | 7 | planned |

必须联合保留两个不同历史批次：

| 历史来源 | 状态口径及数量 | 对当前本地版本的含义 |
|---|---|---|
| [.e2e生产覆盖审计](../../.e2e/production/coverage-audit.json)，2026-10-13 | pass0、fail117、partial229、blocked44、not_run2 | 是旧生产版本392项审计，不能并入当前pass。 |
| [截至10月19日复跑复核](e2e-spec-coverage-2026-10-15.md) | 122失败观察、115部分/阻断、57仅通过观察未全验、98无该轮观察；fullyAccepted=0 | 是另一轮392项分组，不能与上一行相加。 |

旧[生产报告](production-e2e-report-2026-10-12.md)和[11月5日阶段报告](full-test-report-2026-11-05.md)中的FIX/登录/Spec40测试具有各自证据和限制；它们的runner执行数或Vitest项数都不等于392基础ID完整验收数。本次定位、Offer、搜索、JD、面试诊断关联AC-SIN/AC-POS/AC-INT/AC-OFR等，但没有覆盖这些ID全部参数，不由局部内容绿色升级为整项pass。

## 7. 四节点协作、证据缺口与下一次更新

| 必需协作节点 | 当前主线前置 | 必须补齐的执行证据 |
|---|---|---|
| LF-10定位收敛 | 缺2到3方向候选，blocked | 实际专家身份、parent/child/delegation/source、不同市场发现及父整合。 |
| LF-36–40定向材料 | 缺基础CV和A/B JD报告，blocked | 简历/岗位专家真实执行、同版本输入、不同发现和父消费，审批对象血缘。 |
| LF-53–54面试备战 | 缺申请/投递CV/轮次，blocked | 研究来源、岗位/简历/面试专家发现进入本场准备，不能以标签代替。 |
| LF-67–72 Offer决策 | 缺本主线双Offer/报告/比较，blocked | 条款/财务/风险发现及父消费，required失败不得假成功。 |

尚未证实“没有入口”的能力不先记unsupported。应在相应正常前缀真实尝试后，再区分产品缺口、环境阻断和执行失败。

下一次更新追加新输入/Run/截图/审计的时间界限；逐卡写明新事实、维度结论与前置变化。若有新失败，保留原句及一次自然恢复结果，缺产物的依赖暂停。完整最终报告仍须分别交代78卡、177子例、392规范、完整模拟10题/追问、四协作、文件/实体版本、全部fail/blocked/unsupported/planned及证据限制；不得将本文的覆盖盘点或自动回归当成全生命周期通过。
