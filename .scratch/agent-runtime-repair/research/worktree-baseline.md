# 工作区基线与未提交改动归组

日期：2026-11-08 · 票：[02-worktree-baseline](../issues/02-worktree-baseline.md)
状态：盘点完成，提交方案待用户确认（未执行任何 git 写操作）

## 0. 基线事实

- 分支 `master`，HEAD `9fb5aa5`（docs(test): hand off lifecycle cases…）。
- 已跟踪改动 83 个文件：+1364 / −622，含 1 个删除（`src/lib/agent/prompt.ts`）。
- 未跟踪路径约 46 个（含 `.e2e/`、`.scratch/` 两个目录）。
- `git stash list` 为空；无进行中的 merge/rebase。
- 本轮「浏览器 loop 残留清理」修复已包含在工作区改动中（主题 A），已单独验证（tsc clean、102 定向测试通过、build:worker 成功）。
- 全量测试当前有 11 个真实契约失败（见 §3），其余为此前 45441 未起导致的环境失败（票 01 正在重测）。

## 1. 按主题分组（已跟踪改动）

### A 浏览器 loop 残留清理（本轮修复，已验证）
| 文件 | 类型 | 摘要 |
|---|---|---|
| src/lib/agent/prompt.ts | 源码·删 | 删除旧 `<<TOOL>>` 协议系统提示构建器 |
| src/lib/agent/legacy-loop-guard.ts | 源码·新 | 410 guard（AGENT_LEGACY_LOOP_ENABLED 逃生阀） |
| api/agent/{think,chat,context,orchestration}/route.ts、api/chat/stream/route.ts | 源码 | 5 路由首行加 410 guard |
| registry/agents/general-agent.ts | 源码 | buildAgentSystemPrompt → loadAgentMD("general") |
| src/lib/use-toast.tsx | 源码 | 新增 useToastOptional |
| memory/{episodic,semantic}.ts | 源码 | generateSummary/extractFacts 改 no-op，移除 /think fetch |
| assistant-text-projection.ts | 源码 | scanAssistantText 剥离 `<<TOOL>>…<</TOOL>>` |
| __tests__/legacy-loop-disabled、agent-loop-remnant-guards | 测试·新 | 默认 410 + 残留守卫 |
| __tests__/fix16-answer-routes、agent-stream-fix、agent-orchestration-boundary | 测试 | stubEnv AGENT_LEGACY_LOOP_ENABLED=1 适配 |
| __tests__/agent-input-delivery-boundary.regression | 测试 | 断言反转：未确认送达不再进 messages |

### B 定位交付/接地
modes/zh/dingwei.md（证据边界原则6）、registry/agents/profile/agent.md（事实/推测分开）、task-routing.ts（isResumeReadOnlyIntent→hasResumeQueryIntent）、server/session-metadata.ts（保留 serverGuidedSession）。

### C intent 约束/信封/持久化
intent-constraints.ts（merge/resolveConversationIntentConstraints、forbiddenAllWrites、显式授权域）、session-only-intent.ts（正则扩展）、write-intent.ts（否定写入跳过无目标子句）、profile-signal-capture-policy.ts（按域 blockedDomains）、server/agent-memory-source.ts（allowedWriteDomains 门控）、api/agent/runs/route.ts + runs/[id]/inputs/route.ts（注入 inheritedIntentConstraints）。

### E offer/CV 比较
tools/action/compare-offers-deep.ts（sourcedComparisonResponse、terminal outcome）、offer-conditions.ts（offerBonusRangeFromText、修「无年终奖」误判）、server/offer-agent-service.ts（offerComparisonSnapshot/bindOfferComparisonSource）、task-operation.ts（offer_evaluation 含对比词→无写入）。

### F interview 教练/评分/反馈
interview-coach-prompt.ts、interview-session-state.ts、tools/interview-tools.ts、tools/action/start-interview-session.ts、server/interview-analysis-service.ts（getCurrentInterviewQuestionForAgent）、server/interview-rubric.ts（findMissingReview、finishReason≠stop 拒收）、knowledge/registry/prompts/interview-answer-scoring.md（v1.0.3）、registry/agents/interview/agent.md、components/agent/assistant-ui/InterviewTrustCards.tsx、runtime/tool-result-binding.ts。

### G 求职发现/扫描 criteria
job-discovery-criteria.ts（locations 优先级/employment/operationConstraints/taxBasis）、tools/action/scan-portals.ts、server/job-discovery-confirmation.ts、components/agent/AgentDomainCards.tsx、scripts/scan-worker.mjs（引入 applyJobDiscoveryCriteria）。

### H 模型网关/LLM JSON
ai/model-gateway.ts（非流式 thinking enabled/disabled）、llm-json.ts（repairTruncated 选项）。

### I 运行时投影/恢复/终态反馈
api/agent/runs/[id]/items/route.ts（跳过失败 completion 文本）、task-contract.ts（已持久化准则不再 await user）。

### J/K 文档与配置
tsconfig.json（数组重排 + include 追加 `.next/dev/dev/types/**/*.ts`，Next dev churn，CRLF 警告）。

### 已改测试（非 A，按主题）
B：agent-positioning-worker-confirmation、agent-task-routing、agent-task-runtime.e2e、career-positioning-natural-worker-save、intent-envelope(B/C)；
C：agent-intent-write-boundary.regression、agent-run-admission、agent-session-readiness.regression.tsx、profile-signal-capture-policy；
F：interview-rubric-calibration.eval；G：job-discovery-card-render.tsx；H：llm-json-repair、model-gateway-usage；
I：agent-completion-items-route.regression、agent-production-chain-regressions.eval、agent-runtime-protocol-regressions(I/D)、agent-task-contract-outcome、agent-terminal-feedback、durable-orchestrator-engine(I/B/C)、server-agent-loop-gate(I/H)、server-agent-model-read-tools(JD 只读)、lifecycle-positioning-delivery(B/I)。

## 2. 混合主题文件（无法按 hunk 拆分提交，需整文件归入一个 commit）

> 注：本环境禁止交互式 `git add -p`，混合文件只能整文件提交。

| 文件 | 混合主题 | 建议归属 |
|---|---|---|
| use-agent-conversation.tsx | A（toast）+ I（移除 recovery 注入）+ C/profile（移除 triggerProfileUpdate→/api/profile/analyze） | A/前端边界 |
| run-recovery-message.ts | A（regex 扩展）+ I（ensureTerminalRunFeedback 仅过滤） | A/前端边界 |
| transcript-merge.ts | I/A（丢弃 run-terminal/agent_run_status 瞬态消息；**非** `<<TOOL>>` 剥离） | A/前端边界 |
| surface-projection.ts | A（过滤）+ B（剥离 serverGuidedSession）+ F（interview 投影）+ E/G（安全字段） | I/运行时投影 |
| durable-orchestrator-engine.ts | B（grounding 前缀/终态核验）+ C（constraints 注入）+ I（终态 assistantText=""、run.response_failed） | I/运行时投影 |
| item-projection.ts | I（终态/tool_error 不再产气泡） | I |
| server-runner.ts | I（finishReason=length 抛错；上限改 yield error） | I |
| run-event-projection.ts | I（内部失败置空）+ D（删 subagent.error/intent audit 投影） | I |
| guided-session-state.ts | B（serverGuidedSession 优先）+ 路由/C（hasResumeQueryIntent） | B |
| intent-envelope.ts | B（guided continuation 门控）+ C（fast-path 跳过异类） | C |
| run-admission.ts | C（inheritedIntentConstraints、approval 门控）+ B 路由（general_chat 兜底） | C |

## 3. 四组契约漂移对（11 个真实失败的来源，已逐条核验）

### a) durable-collaboration handoff（4 失败）— 工具白名单契约漂移，方向待判定
- 测试：durable-collaboration-runtime.test.ts（**已提交、未改**），「recovers an interrupted handoff」4 adapter（custom/default/default_readonly/default_empty），断言 :280。
- 实跑观测（票 01 run 证据，权威）：恢复后 checkpoint `specialistHandoff.allowedTools` 实际为 6 个只读工具（read_file/get_profile/fetch_jd_content/analyze_jd_risks/decode_black_market_terms/get_report_detail，custom 另含 get_recent_jd_context），与已提交期望白名单不一致（default_readonly/default_empty 期望含 update_report_metadata）。
- 候选机制（静态推断，待 HEAD 对照确认）：durable-orchestrator-engine.ts:204-208 总注入 conversationConstraints；intent-constraints.ts:108-110 置 forbiddenAllWrites；governed-handoff.ts:144-145/:162 精确相等/冻结校验可能改变活契约形状。
- 归属：票 15（handoff 意图安全）判定白名单应扩还是应收（只读 handoff 排除写工具可能是有意收紧）。**需决策，非单纯测试滞后**；不预判为回归。

### b) lifecycle-positioning-delivery（5 失败）— 源码超前，产品语义变化
- 测试已改首条（grounded prefixes :50-60）+ mock；其余断言 :72/:98 仍期望失败文本「未能生成有效」落库/进事件。
- 源码：durable-orchestrator-engine.ts 终态分支 :1180/:1187-1188/:1024/:1082 `assistantText=""` + `publishText("",true)`，不再交付该文本（系统性把内部失败诊断移出用户转录，改 run.response_failed 事件 + 泛化 userSafeSummary）。
- 方向：符合用户「后台记录可以、前台不许回不该出现的文本」边界，是**有意变更**；测试断言滞后，归票 16 更新。

### c) server-agent-model-read-tools evaluate_jd（1 失败）— 测试超前，源码未跟上
- 测试已改：mock evaluateJobDescription 并断言 `runDurableJDEvaluation` **不**被调用。
- 源码：tools/action/evaluate-jd.ts:32（**未修改**）仍调 `runDurableJDEvaluation`。
- 风险：只读 JD 工具仍走持久化管线；归票 18（或 16）把 evaluate-jd.ts 切到只读 service。

### d) production-incident-eval-manifest（1 失败）— fixture 标记滞后
- 测试「binds every declared test marker to executable local evidence」(:79) 要求每个声明标记都能绑定到现存用例名。
- fixture（未改）多个 testId 与改名后的用例漂移：fixtures/production-incident-eval-manifest.ts:1170-1184（PE2E-RUNTIME-001，`safe failure`/`bounded assistant text`）、:1200（PE2E-RUNTIME-002，`persists the user turn and a safe failure`）；对应用例在未提交契约改动中改名（如 agent-production-chain-regressions.eval.test.ts → 「preserves the user turn and records a permanent tool failure without injecting an assistant notice」）。
- 属测试标记漂移，非产品回归；归票 16 更新 fixture 标记（联动 17）。

## 4. 未跟踪分类 + .gitignore 建议

| 路径 | 分类 | 处置 |
|---|---|---|
| .e2e/（example-cdp、spec40-cdp 等） | 纯产物，**0 个已跟踪文件** | 整体 ignore `/.e2e/`（现有规则逐子路径漏了 example-cdp/spec40-cdp） |
| .scratch/agent-runtime-repair/ | wayfinder 跟踪器 | 建议提交（保留地图可追溯）；用户可选 ignore |
| docs/testing/*.md（12 份） | 测试报告 J | 提交 |
| e2e.*.config.ts（7 个） | e2e 配置 J | 提交（引用 .private/*/credentials.json 已 ignore，配置本身非密钥；硬编码本地 CDP 端口） |
| lib/scan/discovery-criteria.mjs | 新源码 G | **必须与 scripts/scan-worker.mjs 同提交**（:13 import 依赖） |
| src/lib/agent/interview-feedback.ts | 新源码 F | 配对 surface-projection/interview-session-state/InterviewTrustCards/interview-analysis-service |
| src/lib/agent/positioning-grounding.ts | 新源码 B | 配对 durable-orchestrator-engine/model-gateway/llm-json |
| src/lib/agent/runtime/conversation-intent-constraints.ts | 新源码 C | 配对 intent-constraints/run-admission/runs 路由/engine |
| src/lib/server/positioning-guided-session.ts | 新源码 B | 配对 engine/guided-session-state/session-metadata/surface-projection |
| src/lib/agent/legacy-loop-guard.ts | 新源码 A | 配对 5 路由/general-agent/memory |

新测试 15 个：A=legacy-loop-disabled、agent-loop-remnant-guards；B=positioning-grounding、positioning-guided-session.postgres、lifecycle-positioning-{grounding,routing}.regression；C=agent-intent-persistence.regression、lifecycle-intent-persistence.postgres；E=lifecycle-offer-comparison.regression；F=interview-feedback-projection.regression.tsx、interview-question-binding.regression、interview-rubric-provider-boundary.regression；G=lifecycle-search-criteria.regression；I=agent-failure-audience.regression、server-agent-loop-failure-surface.regression。

## 5. 风险点

- 构建断链：scan-worker.mjs 依赖未跟踪 discovery-criteria.mjs，必须同提交。
- 失败提示抑制是产品语义变化（非调试残留），是 b/d 测试红根因；符合用户边界。
- use-agent-conversation 移除 triggerProfileUpdate 是有意修复（配对 agent-session-readiness 新断言）。
- tsconfig include 追加 `.next/dev/dev/types/**/*.ts` 为 Next dev 自动 churn，构建影响低。
- 未见 console.log/调试断点/半成品 TODO 残留。
- e2e 配置引用 .private 密钥（已 ignore），提交时勿误纳 .private。

## 6. 建议提交方案（待用户确认）

分支：从 master@9fb5aa5 `git switch -c fix/agent-runtime-reliability`（携带工作区改动），master 保持不动；**无需** reset/checkout/clean。

提交顺序（主题化；混合文件整文件归入；依赖先后已排）：
1. chore(git): ignore .e2e artifacts — .gitignore 加 `/.e2e/`
2. fix(agent): retire legacy browser loop & clean user-facing surface — 主题 A + 前端边界混合文件（use-agent-conversation/run-recovery-message/transcript-merge）+ A 测试
3. feat(agent): conversation intent constraints & persistence — 主题 C（含 conversation-intent-constraints.ts、run-admission、intent-envelope）+ C 测试
4. fix(agent): positioning grounding & guided delivery — 主题 B（含 positioning-grounding.ts、positioning-guided-session.ts、guided-session-state）+ B 测试
5. fix(agent): interview coaching feedback & question binding — 主题 F（含 interview-feedback.ts）+ F 测试
6. fix(agent): sourced offer comparison — 主题 E + E 测试
7. feat(agent): job discovery criteria & scan worker — 主题 G（scan-worker.mjs + discovery-criteria.mjs 同提交）+ G 测试
8. fix(ai): gateway thinking toggle & truncated JSON repair — 主题 H + H 测试
9. fix(runtime): terminal failure audience & projection — 主题 I（engine/item-projection/server-runner/run-event-projection/surface-projection/task-contract/task-operation/tool-result-binding/items 路由）+ I 测试。**须在 3/4/5 之后**（engine 依赖 conversation-intent-constraints/positioning-grounding，surface-projection 依赖 interview-feedback）
10. docs(test): lifecycle repair reports & e2e configs — docs/testing/*.md + e2e.*.config.ts
11. chore(config): tsconfig next dev types include — tsconfig.json
12. chore(tracker): wayfinder repair map & tickets — .scratch/agent-runtime-repair（若用户选择跟踪）

说明：11 个真实失败在基线提交后仍存在，由票 15/16/18 修复；基线只保留可追溯现状，不在提交前强行修。最终状态已验证可 build。

## 7. 待用户确认项

1. 提交粒度：12 个主题 commit，还是合并为更少（如 4–5 个）？
2. `.scratch/agent-runtime-repair` 跟踪器：提交（建议）还是 ignore？
3. tsconfig 的 Next dev churn：照单提交（建议，AGENTS.md 亦如此要求）还是剔除？
4. 失败文本抑制（b 组）确认为有意变更（符合既定边界）→ 票 16 更新断言？
5. 分支名 `fix/agent-runtime-reliability` 是否认可？