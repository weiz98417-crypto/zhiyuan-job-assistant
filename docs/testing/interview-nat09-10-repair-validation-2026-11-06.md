# NAT-09/NAT-10 面试绑定与反馈修复验收记录

日期：2026-11-06（Asia/Shanghai）。本记录只覆盖面试题目绑定、回答评分关联和反馈完整性；不代表 78 张主线任务、177 个分支或既有 392 项规范完成。

## 范围与回放输入

回放使用隔离 secondary 账号和已有诊断会话。原始会话 16 的首败仍保存在 `.private/lifecycle-natural/independent-interview-audit.json`，不能改判为通过。修复后的真实 UI 诊断使用会话 21；会话 21 不是冷启动主线。

最小回放输入：请为我开始一次模拟面试，先问一道行为题，我回答后请给出基于回答的具体反馈。岗位是合成测试：杭州业务流程产品助理，需要访谈用户、梳理流程、用 Excel 和基础 SQL 核对数据，开发与上线由开发团队负责。我的合成经历：2024 年参与周报流程改进，访谈 3 位使用者、梳理需求、用 Excel 和 SQL 核对口径；开发同事负责上线。我的一份固定周报从 5 小时降到 2 小时，仅代表本人这一环节省时，不能说团队效率提升。没有可靠记录的细节不要编造。

## NAT-09 首败与根因

原会话 16 出现题卡与后台题目不一致：页面行为题要求回答访谈、流程和数据核对，但持久 `interview_state_json.questions[0]` 为自我介绍题 `q_intro_0_1`；首答也绑定到 `q_intro_0_1`，因此系统按另一道题评分。原始页面、数据库快照和 Run 证据见 `.private/lifecycle-natural/independent-interview-audit.json` 与 `docs/testing/independent-interview-diagnostic-2026-11-05.md`。

已证实根因是启动阶段未按 `focus=behavioral` 选择初始阶段，出题工具又独立调用生成服务，没有读取持久 `currentQuestion`。修复后，`startInterviewSessionForAgent` 按 focus 建立行为阶段和持久当前题；`generate_interview_questions` 只读取并发布经过 checkpoint 校验的当前题，工具回执发布前再次读回题目身份。回答、评分和下一题沿用同一 question ID；缺少持久会话、暂停、结束或待确认材料时不再生成影子题。

## NAT-10 首败与根因

会话 21 的真实 UI 题目已是行为题，首答绑定 `q_behavioral_0_1`，下一题为 `q_behavioral_1_2`，说明 NAT-09 的题目来源修复在该回放中生效。但评分结果只持久化了 `review.effectiveEvidence` 和截断到“缺少需求文档、口径”的 `review.mainGaps`，`stateVerdict` 与 `betterStructure` 为空；页面反馈正文也在同一位置结束。证据为 `.private/lifecycle-natural/audit-20261106-secondary-interview-feedback-first.json`、session `21`、engine `iv_66f3d494-fa80-4115-88d1-bec3f7de9833`、Run `5ec13445-25c1-4dae-a08c-7e864ca6f172`，以及 `.private/lifecycle-natural/resume-20261106-interview-feedback-dom.txt`/`.png`。

这次证据与更早的 512 字可访问性预览不同：持久 rubric 本身已经缺段，因此根因不是 AX 预览截断。评分请求使用宽松 JSON 修复读取 provider 截断响应，且没有检查 `finish_reason`；`buildScored` 又把缺失复盘段落填为空字符串，最终把半截反馈当成成功评分保存。

## 修复内容

- `src/lib/server/interview-rubric.ts` 保留 completion 的 `finishReason`，拒绝非 `stop`；生产 provider 要求 `choices[0].finish_reason === "stop"`，缺失或其他值作废并重试。
- 评分结果必须包含 `effectiveEvidence`、`mainGaps`、`stateVerdict`、`betterStructure` 四段，每段至少两个字符；重评后仍缺失则返回 `unscored`，不保存半截复盘。
- `src/lib/agent/interview-feedback.ts` 将内部三态枚举投影为自然中文，保留“没说清”与“简历未呈现”的区别，并统一服务端反馈、工具卡、历史恢复和 durable UI 投影。
- 评分提示词要求英文枚举只出现在 `states`，面向候选人的 `review` 和建议使用自然中文。

## 自动回归

聚焦命令包含题目绑定、工具回执、checkpoint、状态证据、反馈投影、provider boundary 和校准测试。当前结果：10 个测试文件，105 项通过，1 项跳过。`npx tsc --noEmit --incremental false` 通过。provider 边界覆盖 `length` 后重试成功、连续 `length` 进入 `unscored`、缺失 `finish_reason` fail-closed；反馈投影覆盖长正文末尾、四段复盘和内部枚举不泄漏。

## 当前判定与剩余验收

NAT-09 的本地修复和会话 21 中的行为题/回答绑定已得到真实 UI 证据，但仍需在重建并重启当前 Worker 后，以新诊断会话重新完成卡片、顶部当前题、持久题 ID、回答、评分和下一题的同源读回，并做刷新/重登和流式采样。

NAT-10 的本地修复和自动回归通过；会话 21 的半截反馈作为永久首败保留。严格 provider 边界的真实 UI 重测尚未完成，不能把 NAT-10 标成线上关闭。完整面试的 1 个自我介绍、4 个专业、3 个行为、2 个反问主问题及追问也未执行完；LF-55–LF-62 依赖项仍为 blocked/planned。

原始证据哈希：`independent-interview-audit.json` SHA-256 `010289c35c3fb6f936d6ff479b5031986e320c87ff4ecf679eae252be7b8cd10`；session 21 首败审计 SHA-256 `dc92e114e7f0d48631f39fdb6c27e98ca237d1840bab45053303ba248665d172`。
