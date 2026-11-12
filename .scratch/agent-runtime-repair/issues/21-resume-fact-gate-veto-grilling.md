# 简历事实门 veto 口径归位（F16 / F28 / F29）

Type: grilling
Status: open
Blocked by: 埋点重跑结果（占位白名单成员、advisory 应用守卫机制两项待收口）

## Question

简历 AI 优化在 Agent 与 /cv 两条入口 100% 失败，`resume_edit_proposals` 始终 0 行。
根因：`llm-scorers.ts:123` `vetoFor()` 只要判官 `fabricated`/`unsupported` 数组非空即否决，无严重度阈值，生产中直接淘汰产物。

需定：产物契约、判定口径、否决后处置、用户可见性、修复范围、实施顺序。

证据与实测台账：[.scratch/e2e-lifecycle/findings.md](../../e2e-lifecycle/findings.md)、[REPORT.md](../../e2e-lifecycle/REPORT.md)

## 关键事实（子代理核实，2026-11-11）

1. **ADR-0041:18 软门原文**：「a low score demotes the proposal to **advisory-only rather than blocking**」；Spec 24:25 同。**通篇无「任一编造项即否决」**。
2. **零容忍 veto 是 eval 层刻意设计**：Spec 15:28、ADR-0042:11（"fabricated-array non-empty → fail regardless of total"）；Spec 15:29 明确「仅在 eval 样本集运行，**不评线上真实流量**」；Spec 15:48「不临时放宽 veto 约定，须回评审」。
3. **把 eval veto 接成生产硬淘汰，在 ADR-0041/Spec 24/31 中无显式决议**，属 Spec 24:25「复用 Spec 15 适配器（不重写）」的实现层延伸。→ 生产改回「veto→降级」是**口径归位**，不算推翻 ADR。
4. **代码已有 advisory 降级路径**：低分无 veto → 「仅供参考：」标题持久化（`resume-optimization-service.ts:225-233 / :272 / :287-294`）。
5. **软门无重试**：`:213-238` 每方案只判一次；失败文案「重试后仍失败」是从硬门抄来的**假文案**（硬门才重试 1 次，`:173-207`）。
6. **F28 门禁不可审计**：判官原始 JSON 任何地方都没落库。`llm-scorers.ts:152-161` 只留 score/reason/vetoCode，数组在 `vetoFor()` 内即丢弃；`resume-optimization-service.ts:216-234` 连 `quality.evidence` 也扔了。DB 穷尽排查（error_json / verifier_json / agent_observations / 全库事件类型）均无。
7. **F29**：抛错(:253)早于 `createArtifact`(:304) → `resume_drafts` 也 0 行，`provenanceRetried` 随 draft 丢失，`fact_gate_repair` 指标无数据源；该标志落 artifact 级(:288) 与 Spec 30 WP5:62 要求的 per-variant 不一致。
8. **SCORER_PLANS**（`llm-scorers.ts:61-65`）：resume_edit **与 resume_query** 同 blocking:true；jd_evaluation blocking:false（永不 veto，故本轮通过）；offer_evaluation / interview_coaching / career_positioning_guidance **无 plan → 直接放行**。`BLOCKING_SCORE_THRESHOLD=0.8`、`ADVISORY=0.75`；`releaseAllowed = 无veto && score达标`(:241-242)。全仓无 severity/weight 可复用。
9. **/cv 入口不产生 agent_run**：走 `src/app/api/cv/optimize-section/route.ts` 直调服务。本库 2 个 resume_edit run 均为 `projects` 节。
10. **「编造判定重复两串」不是 bug**：`:252` 按方案 join `；`，2 个方案各 veto 一次即 2 串。

## Answer（已达成共识部分，2026-11-11 grilling，用户逐轮「按推荐/全部同意」）

| Q | 决策 |
| --- | --- |
| Q1 | **(b) 改写 + 显式占位增补**：措辞结构自由改；新增事实必须 `[XX]` 占位 + 待用户确认。前端 /cv 面板已承诺此契约（「允许 AI 推断量化数据（用 [XX] 占位，由我确认）」），后端却按纯改写执行——**前后端契约不一致是真正根因** |
| Q2 | **(b) 保留被拒草稿 + 展示判官具体条目**，默认不应用。不静默丢弃（否则用户无法判断是编造还是误杀） |
| Q3 | **(a) 只改简历族**，不波及 JD/offer/面试（三者本轮实测通过，无证据需放松） |
| Q4 | **(b) 占位由确定性硬门认定**（封闭白名单正则），判官只判「是否新增事实」，两者与运算后才否决。与既有「硬门确定性 + 软门 LLM」分层一致，可测试可回归 |
| Q5 | **(b) 勾选「允许推断量化」只放宽量化数字占位**；经历/技能/职责/公司/时间的新增仍一律否决。数字有溯源硬门兜底，经历类没有，风险不对称 |
| Q6 | 原定 (b) 逐条剔除 → **经 Q14 重算改为标注不剔除** |
| Q7 | **(b) /cv 页内联展示详情**，Agent 聊天列只给结论 + 跳转链接。符合前台/后台边界；F20 已实证长内容塞卡片不可读 |
| Q8 | **(a) /cv 页内直接编辑占位**。追问是 /cv 已有独立勾选项「先追问再优化」，不该变默认；占位填实是高频微操作，走聊天往返成本过高 |
| Q9 | **取消**（Q14 改为不删内容 → 无需复判）。取向：不再给判官第二次否决机会 |
| Q10 | **(b) Agent 入口产出提案卡，走既有批准/应用链路**。`create/apply/discard/rollback_resume_edit_proposal` 四工具均已注册，链路建好但从未被触达；卡片只给摘要+剔除/标注条数+链接 |
| Q11 | **(B) 恢复 ADR-0041 原文语义：veto → advisory 降级，不再淘汰。判官检测一行不改**，复用已有降级路径。硬门（数字溯源）维持零容忍。理由：口径归位非推翻 ADR、改动面最小、**完全不放松检测**（化解「悄悄削弱安全线」顾虑）、与 Q2 同构 |
| Q12 | **(a) 先加埋点重跑拿真实判定，再验证修复**。F28 意味着现在无法证明修复没放松安全线；埋点也是 Q2 展示条目的必要前提，非额外成本 |
| Q13 | **(b) resume_edit 与 resume_query 一起改**（同族同 plan，只改一个会口径分裂；query 只读，降级风险更低） |
| Q14 | **(a) 标注不剔除**：保留方案全文 + 高亮/列出判官指出的条目。判官检测不改则判定必含误杀（F8 同类），剔除等于让误杀删掉用户合法内容；且剔除后用户无法判断「编造 vs 误杀」 |
| Q15 | **(b) advisory 允许应用，但需显式二次确认**，确认界面必须列出可疑条目。禁止应用=换个方式全灭；无条件应用=给编造开一键入口。**硬门失败的仍禁止应用** |
| Q16 | **(b) 落生产侧 per-variant `factuality` 字段 + 后台证据**，不塞 eval 层表（Spec 15:29 eval/生产分离）。顺带修 F29 落点不一致。前台只投影条目摘要+reason，不投影判官完整内部输出 |
| Q17 | **(a) 补一份 ADR** 记录「生产软门 veto 处置归位为 advisory 降级」，引用 ADR-0041:18，明确 **eval 层 veto 不变**。偏离成因正是「复用适配器」被顺手延伸且无决议留痕 |
| Q18 | **(a) 只删假文案，软门不加重试**；硬门重试 1 次不变。B 路径下 veto 不淘汰，同判官同输入重试无收益，只增延迟与成本 |

## 埋点重跑结果（2026-11-11，Q12 第一步已执行）

埋点已落地（纯观测，未改判定行为）：`llm-scorers.ts` 新增 `QualityFlaggedItem` + `extractFlagged()`，捕获 `fabricated/unsupported/missingFacts/contradictions` 四类数组；`scoreAgentOutput` 汇总并打 `[quality-scorer-flagged]` 日志（**在淘汰前**，故失败路径也能留证）；`resume-optimization-service.ts` 把 `flagged` 写进 per-variant `factuality`（Q16=(b)）。tsc 无新增错误。

重跑 /cv 技能节优化 → **仍失败**，`resume_drafts`/`resume_edit_proposals` 仍 0 行（F29 再次实证：抛错早于 createArtifact）。但**首次拿到真实判定**：

### 判官判得对——不是误杀，模型真的在编造

两个方案共 15 条判定，全部有具体依据。**核心模式：把 JD 要求的技能写成候选人已有能力。**

hallucination/fabricated（有 item，可定位）：
- 「熟悉 RAG 检索增强生成链路（知识抽取→审核→更新→检索→生成）」→ RAG 只在 JD（source-7）里，候选人材料只有 FAQ 整理/知识更新/质检
- 「了解向量检索与 Prompt Engineering 基础方法」→ 两者均只在 JD 关键词里
- 「能定义评测集与 badcase 闭环机制」→ 源材料只说「与算法团队协作优化意图识别 bad case」，「评测集」未出现，「闭环机制」属额外延伸（**协助→主导升级**）
- 「知识库运营指标体系（含"采纳率"等 [XX] 项核心指标）」→ 「采纳率」与指标数量无依据，源材料只有命中率与人工转接率
- 「可阅读英文产品文档与技术文档」→ 源材料只写「可阅读英文产品文档」，**凭空扩大范围**
- 「指标定义能力」→ 源材料只体现数据归因/SQL/A/B 实验

faithfulness/unsupported（**item 全为空，只有 reason**）：
- 「SOURCE 仅显示岗位 JD 关键词包含 RAG/检索增强生成，未说明候选人具备 RAG 链路经验」
- 「SOURCE 仅在一个项目中给出命中率和人工转接率，未提及采纳率、指标体系建设能力或具体指标数量，**且 [XX] 为占位符**」
- 「材料仅支持『数据归因』（运营决策数据归因率提升至 90%），未提及指标定义/指标体系搭建经历」

### 对已定共识的影响

1. **Q1 的推荐前提部分错误**：我推荐 (b) 时称「前后端契约不一致是真正根因」，暗示判官在误杀改写。实测**判官判定正确**，真正根因是 **生成端在编造** + **生产处置把正确判定变成全灭**。Q1=(b) 的契约本身仍成立，但它不是「判官太严」的解药。
2. **Q11=(B) 更加正确且必要**：路径 A（只否决未标注新增事实）**救不了本案例**——这些编造大多没有占位标注，A 下仍会被否决、能力照样不可用。B 把它们降级为 advisory + 标注展示，用户能看到「模型声称你熟悉 RAG，但你简历里没有」并自行决定，这才是正确处置。
3. **Q14=(a) 标注不剔除获强证据支持**：这些条目正是用户需要看到的知情内容，剔除会掩盖问题。
4. **Q5=(b) 获印证**：模型**已在用 `[XX]`**，但占位只遮数值、没遮新增事实名（「采纳率」）。→ 占位不能用来合法化新增事实/技能/指标名。
5. **新缺陷 F30（P1，生成端）**：模型把 JD 关键词当成候选人能力写进简历，违反 Q1=(b) 契约。属生成端 prompt 缺陷，与判官口径无关。
6. **实施约束**：faithfulness 的 `item` 全空 → Q14 的「标注具体条目」在该评分器侧**无法定位原文句子**，只有 hallucination 侧可定位。

## 待收口 → **frontier 已清空**（2026-11-11，埋点重跑后收口）

| Q | 决策 |
| --- | --- |
| Q30 | **(b) 同时修生成端 prompt（F30）**：禁止把 JD 要求写成候选人已有能力、新增事实必须占位。**与 B 的降级处置互补而非替代**——修 prompt 不保证模型 100% 遵守，降级仍是必要兜底。(a) 只改处置等于把判官工作转嫁用户（每次人工剔十几条编造，名义可用实际没法用） |
| Q31 | **(a) faithfulness 只展示 reason，不改判官 prompt**。reason 已足够具体；(b) 违反 Q11=(B)「判官检测一行不改」且判官可能为填 item 而编造原文片段；(c) 模糊匹配不可靠，匹配错比不匹配更糟。**展示形态**：hallucination 给「原文片段 + reason」，faithfulness 只给 reason |
| Q32 | **占位白名单 = `[XX]` + `[待补充]` + `[待确认]`** 三个封闭成员，且**占位只对「数值」生效**——「采纳率等 [XX] 项指标」里的「采纳率」是新增事实名，占位不能合法化它。与 Q5=(b) 一致，也解释判官为何见 `[XX]` 仍判编造：**判官是对的，不为它放松** |
| Q33 | **(a) 整份应用 + 二次确认列出全部可疑条目**。理由：① Q14=(a) 已定标注不剔除，(b)/(c) 都是剔除变体，冲突；② faithfulness 定位不到原文（Q31），(b) 会造成「一半能排除一半不能」的不一致体验；③ (c) 15 次点击摩擦会让人放弃，等于换方式全灭；④ 与 Q15=(b)「把权威交给知情用户」一致，**硬门失败仍禁止应用** |

## 实施顺序（共识）

1. ~~埋点：判官原始 `parsed` + `quality.evidence` 落 per-variant `factuality`（Q12/Q16）~~ **已完成**（纯观测，未改判定行为；tsc 无新增错误；重跑已取真实判定）
2. ~~重跑取真实判定 → 收口占位白名单与应用守卫~~ **已完成**（Q32/Q33）
3. **生产 veto → advisory 降级**（Q11），resume_edit + resume_query（Q13）；复用已有「仅供参考」路径
4. **删假文案「重试后仍失败」**（Q18），软门不加重试，硬门重试 1 次不变
5. **F29**：硬门全灭仍 throw 时改为先落草稿再报错，证据不丢
6. **占位确定性硬门**（Q4/Q32：三成员封闭白名单、只对数值生效）+ **生成端 prompt 契约对齐**（Q1/Q5/Q30）
7. **标注式呈现**（Q14/Q31：hallucination 给片段+reason、faithfulness 只给 reason）+ /cv 详情（Q7）+ 聊天列结论链接与提案卡（Q10）
8. **advisory 应用守卫**（Q15/Q33：整份应用 + 二次确认列全部可疑条目 + 硬门失败禁止应用）
9. **补 ADR**（Q17：生产软门 veto 处置归位为 advisory 降级，引用 ADR-0041:18，明确 eval 层 veto 不变）

## 实施进展（2026-11-11）

### 步骤 3–5 已完成并实测验证

- **veto→advisory 降级**：两个生产调用点都改了——`resume-optimization-service.ts` 与 **`resume-generation-service.ts`**（后者有相同淘汰模式，也传 `taskType:"resume_edit"`）。**纠正 Q13 的落点认知**：`resume_query` 虽有 blocking plan 但**无生产调用点**，「同族」实际指这两个 service。
- **假文案已彻底消失**：两处软门 throw 均移除。残留的「重试 1 次后仍失败」属硬门，确实重试一次，文案准确。
- **步骤5 无需改代码**：软门不再 throw → 草稿与 `provenanceRetried` 自然保留；硬门 throw 消息本就列出编造嫌疑数字。把硬门失败内容落成草稿会违反 Q15「硬门失败禁止应用」，故不做。
- 顺带修 `retriedHere` 算了却没用（Spec 30 WP5 要求的 per-variant 落点）。
- **埋点自身缺陷被测试暴露并修正**：`extractFlagged` 原对每个评分器抽全部四类键，会把 `fabricated` 条目标成 `scorer:"faithfulness"`，破坏 Q31 展示逻辑。改为 `FLAGGED_KEYS_BY_SCORER` 按评分器取对应键。

### Q34（新增决策）：F31 标题禁令

修好 F16 后重跑暴露**第二道全灭门**：`优化方案均未通过完整性校验`。加诊断日志取到真因 `Markdown headings are not allowed in this document field.`——`verified-action.ts:94` 禁任何标题，而 `cv_data` **每节 content 都以标题开头**（DB 实证），模型保留原结构必然被拒。

**用户裁定 (a) 整体放行标题**。实现比预想更精准：`verified-action.ts:132` **已有 `allowMarkdownHeadings` 选项**，只是 `validateResumeSectionContent` 没传。故只在该处传 `true`——简历节放行标题，**其他文档字段守卫不动，代码块/修改对照表/markdown 表格三条禁令保留**。

### 验证结果

- 门禁：tsc 仅 2 个既有错误（`e2e.lifecycle-repair.config.ts` 缺 optional peer dep，与本次无关）、eslint 0 问题、**64 测试通过（9 文件）**。
- 新回归均验证 **red→green**：`ticket21-veto-advisory-downgrade.test.ts`（3 例，临时改回 `advisory: lowScore` → 2 失败、对照组通过）；`resume-save-guard.test.ts` 新增 4 例（临时改 `allowMarkdownHeadings: false` → 2 失败，两条「仍拒绝代码块/对照表」通过，证明其余禁令未被动）。
- **实测端到端跑通**：`POST /api/cv/optimize-section 200`，`resume_drafts` **2 行**（此前恒 0）。DB 实证：title「仅供参考：定向」/「仅供参考：通用」、`advisory=true`、`advisoryReason=编造判定：…`、`factuality.flagged` **21 条 / 1 条**（F28 证据保留）、`provenanceRetried` per-variant 落位。
- 页面渲染：两方案均带「仅供参考」标记 + 编造判定原因 + 完整内容（`## 技能` 标题保留、`[XX]` 占位在位）+「选用此方案」按钮。
- 过程中一次 `简历优化服务暂时不可用` + `CV analyze API error: AI 返回格式解析失败` 属**模型侧瞬时故障**（该轮 10.3s 无评分日志，匹配度从 62% 掉到 15%），重试即恢复，非本次改动引入。

### 步骤 8 已完成并实测验证（advisory 应用守卫）

**核实到的真实缺口**：`/cv` 的「选用此方案」→ `onSelect` → `updateSection`（`page.tsx:1237`/`:594`）**一键直接写入编辑器 state，无二次确认、不展示可疑条目**。带 21 条编造判定的 advisory 方案可被静默应用后保存进简历，直接违反 Q15/Q33。（`updateSection` 只改本地 state，真正落库靠后续保存，故非「一键写服务端」，但缺口成立。）

**实现**：
- `factuality.flagged` 透传链路打通：`OptimizedVariant.factuality` 与前端 `OptimizeVariant.factuality` 均补 `flagged` 声明；`buildResult` 的窄化 cast 改为 `OptimizedVariant["factuality"]`；路由用 `...variant` 展开本就透传，无需改。
- `optimize-panel.tsx` 新增 `pendingAdvisory` state：advisory 方案点击「选用此方案」**不直接应用**，弹 `role="alertdialog"` 列出全部可疑条目 + 「我已核对，仍要应用」/「取消」；非 advisory 方案保持一键应用（不加多余摩擦）。
- 展示形态按 Q31：`item` 非空给「片段 — reason」，`item` 为空（faithfulness）只给 reason；`flagged` 为空时回退展示 `advisoryReason`。

**验证**：
- 新增 `ticket21-advisory-apply-guard.test.tsx`（4 例，jsdom + testing-library），**red→green 已验证**（临时短路 advisory 分支 → 3 失败，非 advisory 对照组通过）。
- 门禁：tsc 仅 2 既有错误、eslint 0 问题、**68 测试通过（10 文件）**。
- **浏览器实测**：确认框正确渲染「判官指出 6 处无材料依据的内容」+ 3 条 faithfulness（仅 reason）+ 3 条 hallucination（片段+reason）+ 两个按钮；点「取消」→ 对话框关闭、面板仍在、方案未应用。

**顺带发现（步骤6 要处理）**：路由 `placeholderCount` 正则是 `/\[XX(?::[^\]]*)?\]/g`，**只认 `[XX]`/`[XX:...]`，不认 Q32 定的 `[待补充]`/`[待确认]`**，需与占位白名单对齐。

### 步骤 6 已完成并实测验证（占位硬门 + 生成端契约）

- **占位封闭白名单**：`resume-factuality.ts` 新增 `RESUME_PLACEHOLDER_PATTERN`（`[XX]`/`[XX:…]`/`[待补充]`/`[待确认]`）+ `countResumePlaceholders`；路由 `placeholderCount` 改用同一函数，**修掉只认 `[XX]` 的不一致**。
- **占位只对数值生效（Q32 的硬门部分）**：新增 `findNonNumericPlaceholders`，用「后接计量单位/量词」或「前接量化动词」判定数值语境，非数值占位（如 `[XX] 类协作工具`）判违规 → 标记 advisory + 原因，**确定性判定，不依赖判官**。接入优化链，与既有 advisoryReason 合并。
- **生成端证据边界（F30）**：`judge-engine.ts` 新增 `buildEvidenceBoundaryRules(enablePlaceholders)`，置于 parts 前部，声明优先级高于 JD 滤网/关键词注入/参考风格。禁止把 JD 要求写成候选人能力、禁止抬高职责层级、禁止扩大原文范围、占位不得替代名词（带实测反例）；按 Q5 分支——开启量化推断只放宽数值，未开启则不得新增任何事实。
- 顺带修 prompt 自相矛盾：输出规则原写「content 是纯文本（不要用 markdown）」，与 F31 放行标题冲突，改为「保留原文板块标题与列表结构，不新增代码块/对照表/表格」。

**实测效果（F30 约束生效）**：同一简历+JD 重跑，定向方案编造条目 **21/14 → 4**，通用方案 **0 条且 advisory=false**（可一键应用）。剩余 4 条中一条正是 `[XX] 类协作工具`——**模型把占位用在工具名上**，判官正确判定「占位符不应作为技能出现」，这条实测证据直接驱动了 `findNonNumericPlaceholders` 的实现。

**验证**：`ticket21-placeholder-boundary.test.ts` 12 例，两组 red→green 均已验证（白名单缩回只认 `[XX]` → 2 失败；短路数值语境豁免 → 2 失败）。门禁：tsc 仅 2 既有错误、eslint 0 问题、**83 测试通过（10 文件）**。

### 步骤 9 已完成（ADR）

[ADR-0048](../../../docs/adr/0048-production-soft-gate-vetoes-demote-not-discard.md)：生产软门 veto 降级而非淘汰。记录 7 项决策、eval/生产分缝是**有意为之**（不得再被「复用适配器」重新合并）、apply 确认是承重结构不可绕过，以及「修一道门露出下一道」的两个连带缺陷（标题禁令、假重试文案）。ADR-0041 的 Status 加了 Clarified by 指针。

### Agent 入口复测：四轮迭代挖出并修掉 F32/F33/F34，全链路 succeeded

**为何必须单独复测**：/cv 走 `api/cv/optimize-section` 直调 service，**绕过 agent 写入授权与契约**；Agent 路径经治理，故 /cv 通过不代表 Agent 通过。

| 轮 | 结果 | 暴露 |
| --- | --- | --- |
| 1 | failed，草稿 0 | **F32** 风险声明 `read-only`/`targets:[]` 与实现（持久化草稿）矛盾 → `assertAgentWriteAllowed` 拒绝 |
| 2 | failed，草稿 9 | **F33** 模型把 artifactId 当 draftId；`not_found` → `recoverable:false` → run 死亡 |
| 3 | failed，提案 2 | **F34** 标题禁令在提案链另有 **7 个直调点** → `verifiedAction.success=false` → 契约判据不满足 |
| 4 | **succeeded**，草稿 11 / 提案 3 | — |

**F32**（Q35=(a) 用户裁定）：`action-tool-risk` 改 `low-risk-write` + `targets:["cv"]`，summary/successContract 承认草稿持久化。**`effect` 保持 `guide`**（改 write 会让 general_chat 的 read_only 策略拒绝 optimize）；**`requiresVerifiedWrite` 保持 false**（读回硬门只看 risk 等级，升级会触发 F9 那类无适配器缺口）。授权校验只看 action-tool-risk 的 targets，不看 governance effect。

**F33**（Q36=(b)+(c)）：`not_found` 改可恢复 + 回灌该 artifact 下真实 draftId 列表；`llmSummary` 把 draftId 前置并明确「artifactId 不可当 draftId 传」。**不做自动选草稿**——一个 artifact 下有定向/通用两个，自动选等于替用户决定，违反「用户显式确认」原则。

**F34**：新增统一入口 `validateResumeDocumentField(content, targetLabel)`（放行标题、保留其余三条禁令、返回完整 checks），**7 处全部收口**（create×2 / apply×2 / rollback×2 / save×1）。上次只修 `validateResumeSectionContent` 一个入口正是漏掉它的原因——**放宽规则必须枚举全部调用点**。

**最终验证（第四轮 + 应用链路）**：
- `create_resume_edit_proposal` `effect_state=verified`，提案 `status=pending`、内容保留 `## 技能`
- 聊天列渲染提案卡 + 「已回读校验」+ 「申请应用」/「废弃」——**Q10 批准链路首次完整触达**
- 点「申请应用」→ 审批门正确弹出并落库（approval/high/pending）→ 批准 → gate `approved`、提案 `applied`、run `succeeded`
- **CV 真的写入**：hash `d5af548f…`→`4f491287…`，新增 **v2**（activeVersion=v2）、**v1 原样保留**（len 1686→3426 是版本历史非内容异常），v2 技能节与提案逐字一致
- **F30 效果直接可见**：助手说明明确写「未加入 RAG、向量检索、prompt 工程等你没有写过的内容；这些是 JD 要求，但不在你的原始技能里，不能凭空补」；占位为 `[XX] 次取数`（数值语境，符合 Q32）

**门禁**：tsc 仅 2 既有错误、eslint 0 问题、23+59 测试通过；F32/F33/F34 三组新回归均 red→green 带对照组。

### F35 已修 + Agent 全链路闭环验证（含回滚）

**症状**：「已应用」卡显示 `当前内容：无`/`建议修改：无`，「回滚」按钮 `disabled=true` 且无原因说明 → 回滚链路无法从 UI 触达。

**根因（DB+代码双证）**：applied 卡 uiPayload 只有 `type/baseHash/sectionId/baseVersion/readBackVerified`；`ResumeEditProposalApplyResult` 返回的 `proposal/previousContent/appliedContent/…` 被投影层剥掉 → 卡片 `id=""` → `disabled={!id}` 恒真。**结构性保证，非偶发**。

**修法比原建议更精准**：真正的拦截点是**按 type 的字段白名单**（`surface-projection.ts:143/145`），不是 `SAFE_NESTED_FIELDS`。实测先改嵌套白名单 → 测试仍红；改 per-type 清单 → 绿；**再撤掉嵌套白名单改动仍全绿** → 证明那处多余，已撤。最终只改两行 per-type 清单（applied 补 `proposal/previousContent/appliedContent/appliedHash/appliedVersion`；rolled_back 补 `proposal/restoredContent/rollbackHash`）。**`cvData` 有意不补**（整份简历、卡片不需要、体积大），回归断言其缺席。三个按钮加 `title` 说明禁用原因。

**F36 顺带修**：回滚审批门按钮文案原为「批准并应用」，改为按 `request.toolName` 区分「批准并回滚」/「批准并废弃」/「批准并应用」。

**全链路闭环实测**：新提案 `rep_8ac4…`（base v2）→ 申请应用 → gate pending → 批准 → applied、CV v3 → 点回滚 → gate pending → 批准 → 提案 `rolled_back`、CV **v4**，且 **v4 技能节内容与 v2（应用前）逐字相等**，run `succeeded`。新 applied 卡 payload 含全部预期字段，UI 显示「提案 ID」+ 完整「当前内容」，回滚按钮 `disabled=false`。

**过程中两个服务端守卫正确生效**：点已 applied 的旧卡 → 「提案不是待审批状态」；CV 变更后点旧提案 → 「简历已经发生变化，旧提案不能应用」（baseHash 失配）。

**门禁**：tsc 仅 2 既有错误、eslint 0 error（10 warning 全在未触碰行）、98 测试通过（8 文件）；新增 3 例投影回归 red→green 已验证。

### F37 已单独开票（见票23）

历史提案卡不随状态更新、失效操作仍可点击。服务端守卫正确，属前端状态回填缺失；`ResumeEditProposalCard` 只接 `payload/success/onSend`，无最新状态通道，需新增数据流 → 不在本票范围。

### 步骤 7 已完成并双界面实测（判定条目常驻标注 + 聊天列链接）

- **/cv 方案卡**：advisory 方案在正文下方常驻 `<details>` 折叠块，**无需先点「选用此方案」**即可展开核对判定条目。抽出共用组件 `FlaggedItemList`，确认弹框与常驻块复用同一渲染（Q31 形态：有 item 给「片段 — reason」，无 item 只给 reason）。
- **Agent 草稿卡（`ResumeDraftCard`）此前完全没有 advisory 提示**——聊天里选方案时看不到「仅供参考」与可疑项，比 /cv 侧更弱。根因：`/api/cv/drafts` 的 `draftToDTO` **不返回 `advisory`/`factuality`**（与 F35 同类：字段没暴露给 UI）。已补两个字段，卡片加「仅供参考」徽章 + 判定折叠块 + 「逐条核对」→ `/cv` 链接（Q7）。
- **文案修正**：advisory 但 `flagged` 为 0 时（低分或占位违规导致），原摘要「判官指出 0 处无材料依据」误导，改为「此方案被判「仅供参考」— 展开查看原因」并展示 `advisoryReason`。两处同步修。
- **顺带修 F33 遗漏**：`optimize-resume-section.ts:195` 是第二条返回路径（无 context 时的浏览器侧遗留路径，生产不可达但仍存在），其 llmSummary 仍是旧的 artifactId 前置格式。已与主路径统一。**教训重申：放宽/修正规则须枚举全部调用点。**

**双界面实测**：/cv 生成后 2 个常驻折叠块（4 条 / 0 条），未点选用、无弹框；Agent 侧 run `succeeded`、草稿 14，草稿卡含 5 个「仅供参考」徽章、2 个判定折叠块（2 条 / 0 条兜底文案）、每卡一个「逐条核对」→ /cv 链接。

**门禁**：tsc 仅 2 既有错误、eslint 0 error、103 测试通过（9 文件）；新增 3 例常驻标注回归，red→green 带对照组（短路常驻块 → 1 失败、5 对照通过）。

### 票21 全部步骤已完成

步骤 3/4/5/6/7/8/9 均已落地并实测。双入口（/cv 与 Agent）全链路可用：optimize→草稿→提案→审批门→应用→回滚，判定条目常驻可见、应用需知情确认。

### 收口状态

**票21 全部步骤（3/4/5/6/7/8/9）已落地并双入口实测通过，可 resolved。**

后续相关但不在本票范围：
- [票23](23-proposal-card-status-backfill.md)：F37 历史提案卡状态回填（纯前端体验层，服务端守卫正确）
- F36 已随 F35 一并修（回滚审批门按钮文案）
- 其余实测缺陷（F19 面试 finish 漏评分、F27 设置只写本地、F17 失败零解释等）见 `.scratch/e2e-lifecycle/findings.md`，未开票

## 无需再问的实施细节（无产品取舍）

- F29 草稿丢失：B 路径下 veto 不再 throw，失败路径基本消失；仅硬门全灭时需先落草稿再报错。
- F30 生成端 prompt：按 Q30=(b) 加约束 + 配回归用例。

## 更正记录（早前误判，已同步回台账）

- 「重试仍走同一判官」→ 软门**无重试**，文案造假
- 「编造判定重复拼接是 append bug」→ 按方案 join，正常行为
- 「F17 归因 ADR-0036 改 toast」→ ADR-0036 实为 transcript-single-writer，docs/adr 下 grep toast 为空；真实链路 `durable-orchestrator-engine.ts:1722-1735`
- 「诊断信息其实存在只是没投影」→ **F28：连后台都没存**，比原判断严重
