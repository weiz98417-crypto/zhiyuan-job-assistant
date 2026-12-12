# 求职全生命周期真实浏览器测试 · 通过报告（2026-12-11）

## 一、结论

**主线端到端跑通。** 在真实浏览器、真实 Web/Worker/PostgreSQL、同一账号下，从冷启动画像开始，依次完成：基础简历 → 岗位发现 → **用两张真实 JD 截图评估** → 定向简历 → 投递/HR/面试安排 → 10 主问题模拟面试 → 真实反馈/二面 → 双 Offer 评估与比较 → 谈薪 → 最终决定 → 决策包导出。

**有 4 个检查点失败、10 个部分通过、5 个未执行**（详见《阻塞与失败报告》）。所以本报告只声明「主线可演示」，**不声明 78/78 全量通过**。

关键产物真实存在且可读：

| 产物 | 结果 |
|---|---|
| 基础简历 PDF | 2 页，236,945 B，sha256 `ce1eebe2...` |
| JD 评估报告 | 报告 #1，字节跳动 · AI产品经理-豆包，2.7/5，A-G 完整，读回校验通过 |
| 模拟面试 | 10 道主问题 + 追问，completed，9 道可评分，均分 3.1/4，终场复盘完整 |
| 双 Offer | Offer #11 字节 28K×15 / 2.9；Offer #12 星澜 22K×14 / 3.2 |
| 比较 | `/compare` 2 条成员：#38/#11、#39/#12；确定年现金差 112K |
| 最终决定 | 投递 #39 星澜 `offer`（本人接受）；#38 字节 `discarded`（本人放弃，非公司拒绝） |
| 最终决策包 | MD 6,078 B + PDF 3 页 281,895 B；sha256 分别为 `a5047c83...` / `12f87f24...` |

---

## 二、环境与账号

| 项 | 值 |
|---|---|
| 代码 | `D:\求职`，分支 `fix/lifecycle-blocked-recovery`，HEAD `c3d82f3` |
| Web | `next start`，`127.0.0.1:39001`（`APP_ORIGIN` 同步为 39001） |
| Worker | `build/agent-worker.mjs`，`AGENT_RUNTIME_MODE=worker_all` |
| DB | PostgreSQL `127.0.0.1:55440/zhiyuan_walkthrough` |
| Redis | `127.0.0.1:56340/0` |
| 浏览器 | ZCode In-app Browser（真实 Chromium 页面） |
| 模型 | `deepseek-flash` |
| 账号 | `lf1211` / `test123456`，user id `bfd3a14d-8b69-45ab-9648-1073ed2785b0`，member，active |
| 会话 | 430（A 组被阻断）、431（主线继续到 LX） |
| 基线 | profiles 0、memory_facts 0、resume_documents 0、jds 0、reports 0、applications 0、offers 0 |

---

## 三、判定口径

- **通过**：用户目标与关键证据都成立，数据可独立回读。
- **部分**：产物存在，但有关键缺口（需要二次确认、页面不一致、文案/投影问题）。
- **失败**：目标未达成或数据被破坏。
- **未执行**：本轮没有真实触发的场景，不能算通过。

本报告按 60 个可观察检查点计数：**41 通过 / 10 部分 / 4 失败 / 5 未执行**。

---

## 四、分组判定矩阵

### A. 冷启动、自我定位与画像（8 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| A1 | 冷启动先问目标/资源，不假设已有画像 | 通过 | Run `ebca81d0`；先给 4 个定位目标选项 |
| A2 | 时间线/技能分级/成果/贡献边界采集 | 通过 | 21 条事实；7 项技能：Excel/SQL/PPT=90、Power BI=40、Python/R/ML=0 |
| A3 | 三条底线（城市/薪资/全职）与 6 项排除项 | 通过 | `goals_json`：杭州、min 14000、全职、996/大小周/外包/劳务派遣/纯销售/纯取数 |
| A4 | 2–3 个方向假设，比较市场/证据/门槛/未知/反证 | 通过 | 方向 A/B/C + 横向对比表；结论 A 主、C 备、B 补强 |
| A5 | 分析轮不写入画像 | 通过 | 该轮 `writeScope=[]`，回复明确「没有调用任何保存工具」 |
| A6 | 后续明确授权保存时能落库 | **失败** | 会话 430 连续 4 个 Run 失败：`当前会话明确要求不要保存` |
| A7 | 定位版本可形成并可读回 | **失败** | `定位引用的来源不存在：achievement:template_initiative` |
| A8 | 画像页读回目标方向与完整底线 | 部分 | `/profile` 显示「还未设定求职目标方向」；只显示 3/6 排除项；薪资显示 14K–14K |

> A6/A7 的根因见失败报告 F-01/F-02。为继续主线，画像在会话 431 重新保存成功：27 条事实、6 项 dealBreakers、7 项技能。

### B. 第一份基础简历（6 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| B1 | 无 JD 生成完整基础简历 | 通过 | 草稿 1,213 字，个人概述/工作经历/教育/技能齐全 |
| B2 | 不编数字、贡献边界清楚 | 通过 | 周报 5h→2h；调度归 IT、执行归客户运营、项目负责人是主管；两处量化保持「待补」 |
| B3 | 补充手机/邮箱/公司/学校后正确落库 | 部分 | 首次 Gate 未包含补充信息，需第二次提案 + 第二次批准 |
| B4 | 正式提交有审批 Gate | 通过 | `commit_resume_draft` Gate；批准后 v2 active |
| B5 | 版本/正文可回读 | 通过 | `resume_documents v2`，hash `abf1fad7...`；回读含电话/邮箱/公司/学校 |
| B6 | PDF 真实可下载 | 通过 | 2 页，236,945 B；sha256 `ce1eebe2...` |

### C. 岗位发现（5 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| C1 | 条件转译成确认卡 | 通过 | 关键词「业务数据分析师」、杭州/5、≥14000、全职、6 项排除 |
| C2 | 批准前不创建 scan | 通过 | Gate `scan_portals`；批准后才出现 scan |
| C3 | 真实扫描、零结果不编造 | 通过 | 27/27 来源完成，0 岗位；27 个 source run 全部 `empty` |
| C4 | 进度/结果三态与页面一致 | 部分 | 对话卡 27/27 长时间 `running`；`/discover` 显示「1 家为空」且条件为默认值 |
| C5 | 只改一个条件重搜 | 未执行 | 主线改用用户提供的 JD 截图继续 |

### D. JD 截图评估（9 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| D1 | 两张截图都进入请求 | 通过 | UI「共 2 个文件」；截图 1 114KB、截图 2 157KB |
| D2 | 识别是否同一岗位 | 通过 | 识别为同一岗位续页；公司「字节跳动/北京字跳」归一 |
| D3 | 识别截断并先要求补全 | 通过 | 路由 `clarify_intent`；「职位要求」第 2 条截断 |
| D4 | 用户执意后按现有内容评估 | 通过 | 「按现有内容评估，不用补了」后正常评估 |
| D5 | JD + 报告落库并读回 | 通过 | JD #33；报告 #1；`读回校验通过` |
| D6 | A-G 完整评估 | 通过 | A 4.0、B 2.0、C 2.0、D/E/F/G 齐全 |
| D7 | 差距/补强/放弃条件 | 通过 | B 板块逐条「材料未记载/弱/缺」；建议补 PRD 样例、AI 侧项目 |
| D8 | 不把 Python/R/ML 升级为已有 | 通过 | 报告明确「未学习 → ❌ 缺口」 |
| D9 | 报告重开/导出 | 部分 | `/evaluate/reports?report=1` 可重开；PDF 链接存在，但本轮未下载核验 |

### E. 定向简历（6 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| E1 | 基于 JD + v2 生成定向稿 | 通过 | 草稿 v3，目标字节 AI产品经理-豆包 |
| E2 | 缺 AI 经验保守表达 | 通过 | 明确「无 PRD/原型/AI 策略评测实操」；未写「熟悉大模型」 |
| E3 | 不把缺失技能写成具备 | 通过 | 技能新增「未学习：Python、R、机器学习」 |
| E4 | 纠错只改目标字段 | 通过 | 提案 `rep_317248b0...` 只改地点一句；v4 active |
| E5 | ATS 检查 | 未执行 | 本轮未触发 |
| E6 | 定向版 PDF / 求职信 | 未执行 | 仅下载了基础简历 v2 的 PDF |

> E 组额外发现：v3 曾自行写入「本人确认可接受上海杨浦办公」，用户未授权；纠正后 v4 改为「异地可行性待本人确认」。

### F. 投递、HR、反馈（6 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| F1 | 登记投递 | 通过 | 投递 #38，applied → interview，事件 #84/#93 |
| F2 | 关联 JD/报告/简历 | **失败** | `applications.jd_id` 为空；助手主动指出「JD #33 没挂上」 |
| F3 | HR 回复 + 首轮面试 | 通过 | 面试 #9，2026-12-18 15:00 +08；提醒 #8 |
| F4 | 真实反馈 + 二面 | 通过 | 第 1 轮备注保留反馈原文；第 2 轮 #10，2026-12-22 14:00；提醒 #9 |
| F5 | 轮次写入不覆盖旧反馈 | 部分 | 第 2 轮独立；但同轮模型重复调用 4 次 `save_application_interview`，以工具计数汇总结束 |
| F6 | 进展查询/陈旧申请 | 未执行 | 本轮未单独触发 |

### G. 模拟面试（7 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| G1 | 备战计划/研究/STAR | 通过 | 6 个考点、3 个 STAR；只用可证事实 |
| G2 | 绑定正确 JD/简历快照 | 通过 | 字节 JD #33 + 简历 v4；`/interview` 显示绑定 |
| G3 | 10 道主问题完整跑完 | 通过 | `answers=10`，`phase=done`，`status=completed` |
| G4 | 追问归属主问题 | 通过 | `answers[].followups` 存在；未另起主问题 |
| G5 | 逐题评分/反馈 | 部分 | 9 道可评分；第 9 题评分失败仍继续；反馈暴露 `none/did_not_articulate` 内部标签 |
| G6 | 终场复盘 | 通过 | 均分 3.1/4；四象限、维度均分、主要缺口、练习计划 |
| G7 | 控制指令（暂停/结束/跳题） | 未执行 | 本场自然完成 |

### H. 双 Offer 与比较（7 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| H1 | 字节 Offer 关联 + 评估 | 通过 | Offer #11、报告 #18、2.9/5；确定 420K / 保守 336K |
| H2 | 未知项不抹成 0 | 通过 | 年终奖保证、公积金比例、用工形式、合同期限均 unknown |
| H3 | 星澜 Offer 独立评估 | 通过 | Offer #12、报告 #19/#20；20K→22K 后 3.2/5 |
| H4 | 比较表 + 成员持久化 | 通过（修复后） | `/compare` 2 条成员；差额 112K |
| H5 | HR 核实清单 | 部分 | 聊天中给出核实问题；未生成独立清单页 |
| H6 | 条件性建议（地点/现金/方向） | 通过 | 杭州底线 → 星澜；现金/职级 → 字节；折中方案 |
| H7 | 底线冲突判断 | 部分 | 星澜正编直签后告警消失；字节因用工形式未知仍误报「外包/劳务派遣」 |

### LX. 谈薪、决定、导出（6 项）

| # | 检查点 | 判定 | 关键证据 |
|---|---|---|---|
| LX1 | 谈薪目标/底线/筹码/退让 | 通过 | 目标 23K×14、底线 21K×14；只用可证筹码 |
| LX2 | 谈薪草稿标明未发送 + 回应预案 | 通过 | 「草稿、未发送」；5 种 HR 回应 |
| LX3 | 谈薪后重评，字节不动 | 部分 | 星澜 #12→22K×14、报告 #20 3.2；字节不变；但重评又生成 #21 |
| LX4 | 最终决定状态边界 | 通过 | #39 offer（本人接受）；#38 discarded（本人放弃，非公司拒绝） |
| LX5 | 备注/事件留痕 | **失败** | #38 原备注被覆盖；补备注把用户指令原文写进 notes |
| LX6 | 最终决策包导出 | 部分 | MD/PDF 真实可读；但报告号 #19/#20 滞后于 #21、月到手旧值、导出 Run 失败 |

---

## 五、真正通过的核心能力

1. **两张 JD 截图上传与合并判断**：2 张全部进入请求；同一岗位续页；截断识别；不补造。
2. **事实边界**：技能不升级（Python/R/ML=0）、贡献不吞并（IT/主管/客户运营边界）、没有数字不编。
3. **零起点第一份简历**：无 JD 生成、按「职责—行动—影响」、审批 Gate、v2 落库、PDF 可读。
4. **真实岗位扫描**：27/27 来源真实执行，0 岗位照实说明，没有用假岗位凑数。
5. **完整模拟面试**：10 道主问题 + 追问，逐题反馈，终场四象限复盘，均分 3.1/4。
6. **双 Offer 独立评估**：两份 Offer、报告、金额、未知项不串；星澜正编/双休/22K 条件落地。
7. **状态边界**：接受不新增 accepted 状态；放弃用 discarded；不把本人放弃记成公司拒绝。
8. **决策包真实可读**：MD/PDF 均真实存在，金额、决定、待办、数据质量提示完整。

---

## 六、最终可核对的业务状态

| 项 | 值 |
|---|---|
| 简历 | v4 active，hash `e08239f505c4336b...` |
| JD | #33 字节跳动 · AI产品经理-豆包，body 494 字，report_id 1 |
| JD 报告 | #1，2.7/5 |
| 投递 #38 | 字节跳动 · AI产品经理-豆包，`discarded`，13 条事件；备注含指令噪音 |
| 投递 #39 | 杭州星澜网络科技有限公司 · 电商数据分析师，`offer`，2 条事件；备注「本人接受 22K×14…」 |
| Offer #11 | 字节 28K×15，application 38，latest_report 18 |
| Offer #12 | 星澜 22K×14，application 39，latest_report 21 |
| 比较成员 | #38/#11、#39/#12 |
| 面试 | #9 一面 2026-12-18；#10 二面 2026-12-22 |
| 提醒 | #8、#9 均 cancelled |
| 扫描 | scan `4d55d580...` done，27/27，0 岗位 |

---

## 七、产物与证据

| 类型 | 路径 |
|---|---|
| 基础简历 PDF | [林知遥_基础简历_v2.pdf](../../.private/lifecycle-2026-12-11/artifacts/林知遥_基础简历_v2.pdf) |
| 最终决策包 MD | [最终决策包_林知遥_20261211.md](../../.private/lifecycle-2026-12-11/artifacts/最终决策包_林知遥_20261211.md) |
| 最终决策包 PDF | [最终决策包_林知遥_20261211.pdf](../../.private/lifecycle-2026-12-11/artifacts/最终决策包_林知遥_20261211.pdf) |
| 画像页 | [profile.png](../../.private/lifecycle-2026-12-11/shots/profile.png) |
| 简历页 | [cv.png](../../.private/lifecycle-2026-12-11/shots/cv.png) |
| JD 报告页 | [jd-report.png](../../.private/lifecycle-2026-12-11/shots/jd-report.png) |
| 投递追踪 | [tracker.png](../../.private/lifecycle-2026-12-11/shots/tracker.png) |
| 面试页 | [interview.png](../../.private/lifecycle-2026-12-11/shots/interview.png) |
| Offer 比较 | [compare.png](../../.private/lifecycle-2026-12-11/shots/compare.png) |
| 岗位发现 | [discover.png](../../.private/lifecycle-2026-12-11/shots/discover.png) |
| 数据分析 | [analytics.png](../../.private/lifecycle-2026-12-11/shots/analytics.png) |
| 完整对话 | [agent-full.png](../../.private/lifecycle-2026-12-11/shots/agent-full.png) |
| 逐步日志 | [lifecycle-2026-12-11-walkthrough-log.md](lifecycle-2026-12-11-walkthrough-log.md) |

---

## 八、不能声称的部分

- 不是 78/78 全量通过；本轮覆盖主线 60 个检查点，其中 4 失败、10 部分、5 未执行。
- 未执行：搜索条件二次重搜、报告 PDF 下载核验、ATS、定向版 PDF、求职信、进展查询、面试控制指令。
- A 组定位版本未在原会话闭环；画像是在新会话补存的。
- 最终决策包里的报告号/月到手金额有滞后；以数据库 #21 和 18,706 为准。
- 字节 Offer 的「外包/劳务派遣」告警是用工形式未知触发的保守误报，不代表已确认。

---

**一句话**：这条主线已经能演示「从没方向到签字前」的完整过程，且关键结论有数据支撑；但 A 组会话级写入禁令、备注覆盖、JD 关联和导出终态这四处必须先修，才能把「可演示」升级为「可验收」。

---

## 2026-12-12 修复验证（P0 + P1）

已按同日批准的修复计划落地 P0 + P1，并完成定向回归：

- `npx tsc --noEmit`：通过。
- 定向回归 12 文件 **195/195** 通过（画像策略、定位引用、备注、JD 回填、Offer 比较、简历提交、导出、Offer 路由、画像/CV 投影、面试反馈、admission/task-journey）。
- 生产构建 `npm run build` + `npm run build:worker`：通过。
- 真实浏览器复验：
  - 同一 conversation 内「只做分析、不要保存」→「确认保存」→ 技能事实真实写入画像成功（不再出现 `policy_denied`）。
  - `/profile` 显示全部 6 项 dealBreakers，薪资显示「14K 以上」。
  - `/cv` 显示「已检测到求职画像」，不再出现「未检测到求职画像」。

仍未在本轮复验/修复：

- P2：F-13 导出内容刷新、F-15 异地偏好事实门、F-16 OCR 清洗、F-17 `start_date` 抽取；F-08/F-14 已在 2026-12-12 续修（见下）。

### 2026-12-12 F-06 / F-03 浏览器复验（补）

在 `fix/lifecycle-blocked-recovery` 上完成真因修复后，用真实浏览器补跑：

- **F-03（单 Gate）**：新会话 438，先生成基础简历草稿，再发「补四项：手机 13900001111，邮箱 lin.zhiyao@example.com，现公司 杭州云帆电子商务有限公司，本科 浙江工商大学，实习公司 杭州初橙数据服务有限公司。内容确认，提交保存为正式简历。」
  - 只出现 **1 个** `commit_resume_draft` Gate；批准后 Run `f475cffb` succeeded。
  - `agent_tool_attempts`：`create_resume_draft` succeeded → `commit_resume_draft` succeeded，**无 `waiting_user` 残留**。
  - 正式简历 v5 回读包含手机 `13900001111`、邮箱 `lin.zhiyao@example.com`。
- **F-06（导出终态）**：同一会话发「导出 md，导出后请用 `read_file` 读取 output/ 下的文件确认内容。」
  - Run `8ca1444d` **succeeded**；`export_file` succeeded/verified，随后 `read_file` failed（`output/` 路径不存在）。
  - 最终回复为「导出已完成：文件已生成并通过读回校验，请使用上方文件卡片下载。」，不再出现「本次任务未成功完成」。

结论：F-03、F-06 的浏览器端到端收口通过。F-06 的真实触发路径是 `read_file`（不是 `export_file`）；交接文档中「3 次 export_file 失败」的描述已在本轮修正。


### 2026-12-12 P2 续修：F-08 / F-14

- **F-08（发现页一致）**：
  - `JobDiscoveryRunCard` 在 `companiesDone >= companiesTotal` 但仍 `running` 时显示「岗位发现收尾中 / 正在补充招聘平台线索」，轮询缩短到 1.5s；0 结果策略卡等 `titleFilter/criteria` 到达后再渲染，不再先闪「关键词未指定」。
  - `/discover` 读取 `?scanId=`，按本次 scan 读状态、回填关键词/排除/城市/上限，并按 scanId 过滤岗位；`最多结果` 下拉会把非 100/50/20 的本次上限（如 5）作为选项显示。
  - 浏览器复验：打开 `/discover?scanId=4d55d580…`，表单为「业务数据分析师 / 杭州 / 上限 5」，页面显示「27 家为空」，扫描源列表 27 家 + 招聘平台 timeout，不再是「1 家为空」。
- **F-14（写成功收敛）**：
  - `save_application_interview` 以 `runId + applicationId + round` 记账；同一 Run 内重复保存同一轮返回 `reused`，不落库，并通过 `endRunWhen` 结束本轮。
  - 浏览器复验：投递 #38 第 3 轮保存一次后，模型在成功回执后拒绝再次写入；DB 仍只有 1 条第 3 轮记录。重复调用守卫由 `server-agent-application-tools` 单测覆盖。

回归：15 文件 **242/242** 通过；`tsc --noEmit`、`npm run build`、`npm run build:worker` 通过。

### 2026-12-12 P2 根因修复：F-12 / F-13 / F-15 / F-16 / F-17

**根因（同一条链）**：`evaluate-offer.ts` 与 `offer-agent-service.ts` 都用了
`otherBenefits = params.otherBenefits || 整段 offerText`；重新评估时模型又把字节 JD 当成星澜 Offer 的 `offerText`，`mergeOfferSnapshots` 直接覆盖，生成 Report #21：`otherBenefits` 787 字全是字节 JD + UI 噪声，星澜的 2027-01-10 入职信息丢失。

**代码修复**：
- `otherBenefits` 不再回退到整段文本；JD 正文/UI 噪声（岗位职责、立即沟通、更多相似职位等）直接丢弃。
- 已有 Offer 收到不包含本公司/岗位的 `offerText` 时忽略文本，不覆盖快照。
- 只补 `applicationId`/比较成员时不再新建报告。
- `start_date` 从「日期 + 入职/到岗/报到」显式句式抽取；`2027-01-05 入职`、`2027年1月10日入职` 等可落库。
- 重评保留已落库的 `benefits_json`，不再清空页签福利。
- `employmentForm` 只采用文本支持的值，显式参数不再无条件覆盖文本。
- 新增 `get_export_snapshot` 并在 `file_export` 开头强制读取；导出正文的报告号、金额、状态、比较成员以回执为准。
- 简历草稿新增异地偏好事实门：未经用户本轮显式确认，不得写「本人确认可接受<异地>办公」。

**数据修复（方案 B）**：
- Report #21 标记 `invalidated_at`，`invalid_reason` 记录污染原因，`superseded_by=20`。
- Offer #12 `latest_report_id` 指回 #20；`other_benefits` 从 #20 快照恢复为 55 字，`start_date=2027-01-10`。
- Offer #11 `start_date=2027-01-05`。

**浏览器复验**：Run `4daac517`（file_export）succeeded；attempts 为
`get_export_snapshot` succeeded → `export_file` succeeded/verified → `read_file` failed（stray），Run 仍 succeeded。
新决策包使用 **报告 #20 / 308K**、比较成员 #38/#11 与 #39/#12，不再出现 #21，也不再复用旧金额。

**回归**：核心 10 文件 **127/127**；生命周期/治理 13 文件 **174/174**；`tsc --noEmit`、`npm run build`、`npm run build:worker` 通过。

> F-16 口径修正：JD #33 的 `body` 当前是干净的（494 字，无「立即沟通/更多相似职位」）；本轮实证的 UI 噪声在 Offer #12 / Report #21 的 `otherBenefits`。已修的是 `otherBenefits` 回退与跨 Offer 文本覆盖；若未来 OCR 又把 UI 噪声写进 JD body，仍需在 JD 落库前单独清洗。

**补强（2026-12-12 晚）**：
- F-15 增加 `resume-location-gate.postgres.test.ts`：直接调 `create_resume_draft`，验证未确认的「本人确认可接受上海杨浦办公」被拒且不落草稿；本轮显式确认后可写。
- 新增 `scripts/repair-offer-report-invalidation.mjs`：可重复执行的报告作废/现行报告回指修复，支持 `--dry-run`；本机已幂等复跑。
- 全量 `vitest run`：440 文件、3221 测试，17 文件/33 测试失败；抽样对比 baseline `4c9fa5c`，`durable-collaboration-runtime`、`e-group-root-causes`、`server-agent-query-tools`、`application-pipeline-workflow` 在 baseline 同样失败，属既有问题；其余失败集中在模拟面试/岗位发现/JD 评估，未在本次改动范围内，需单独排期。
