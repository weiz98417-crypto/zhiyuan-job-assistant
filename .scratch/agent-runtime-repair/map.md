# Agent Runtime 全量修复地图

## Destination

把当前盘点的 Agent 运行时、恢复、事件通道、前端投影、上下文/工具/策略、测试基线和既有 E2E 观察全部关闭，并使仓库达到可发布基线：每个 ticket 以“已修复 / 明确接受风险 / 超出范围”三种方式之一结束，阶段门禁通过，全量测试与 E2E 有可重复结果。

## Notes

- **领域语言**：使用 `CONTEXT.md` 的术语：Agent Conversation、Conversation Turn、Agent Run、Run Admission、Projection、Durable Worker。ticket 和实现命名不要另造同义词。
- **Tracker**：仓库约定 GitHub Issues；当前 `gh` 未登录，临时使用本地 Markdown tracker（`.scratch/agent-runtime-repair/`）。`gh auth login` 后把 map 和 tickets 镜像到 GitHub，编号保持不变。
- **每个阶段的产出**：先形成决策，再在同一阶段落地代码 + 定向测试；改变产品行为或数据语义的决策必须在 ticket 里留下选择理由。
- **阶段门禁**：`tsc` 通过 + 本阶段定向测试通过 + 无新增 lint error。全量 Vitest 只在阶段 5 和最终发布门禁执行。
- **全量测试环境**：专用 PostgreSQL `127.0.0.1:45441` + Playwright；不要用主库 5432 跑测试。
- **清零口径**：每张票只能以 fixed / accepted-risk（附理由和边界）/ out-of-scope 关闭，不允许“暂时不管”式关闭。
- **工作区**：先完成工作区基线归组（ticket 02），再在干净基线上实施；不得把未完成的契约改动混入后续修复。
- **后台记录**：`agent_run_events / steps / reviews / traces / eval candidates` 保留；前台 transcript 只承载最终业务答案和用户真正需要的卡片。
- **技能**：决策票使用 grilling + domain-modeling；外部事实使用 research；UI/行为不确定时使用 prototype。
- **并发**：同一时间最多推进一张决策票（research 除外），避免多个阶段互相污染。

## Decisions so far

<!-- 关闭的 ticket 在此追加一行：- [标题](issues/NN-slug.md): 一句话结论 -->

- [研究：备用模型 Provider 能力、成本与接入方式](issues/04-research-provider-fallback.md)：默认不引入第二 provider，建议删除 `switch_provider`；仅当“DeepSeek 整体不可用仍可答题”是硬要求时，才加 `glm-5.3-flash` 且只服务只读问答/图片。
- [研究：DeepSeek 流式、超时与限流行为](issues/03-research-deepseek-streaming.md)：60s 是绝对计时器且会砍断正文；thinking 默认开启 + `max_tokens=16384` 是另一截断源；建议 connect 10s / 首 delta 120s / 语义 idle 90s / backstop 900s，保留部分回答，首个 delta 后不自动重试。
- [测试环境基线](issues/01-test-environment-baseline.md)：45441 专用 PG + Playwright Chromium 就绪（E2E-007 解除）；全量基线 4 失败文件/11 失败测试/2831 通过/333 跳过，exit 1，153s；141 个 ECONNREFUSED 清零，11 个真实失败与登记吻合（handoff 白名单 4→票15、lifecycle-positioning 5→票16、evaluate_jd 1→票16、manifest 标记 1→票16）；E2E-010 待用户给 DEEPSEEK_API_KEY。详见 [research/test-env-baseline.md](research/test-env-baseline.md)。
- [工作区基线与未提交改动归组](issues/02-worktree-baseline.md)：用户确认后从 master@9fb5aa5 建 `fix/agent-runtime-reliability`，12 主题提交（a986127..e516f80）全量保留 83 改+46 未跟踪；git status 干净、tsc/build:worker exit 0；11 真实失败留待 15/16/18；05/06 解锁。详见 [research/worktree-baseline.md](research/worktree-baseline.md)。
- [模型流策略：超时、增量输出与截断回答](issues/05-model-stream-policy.md)：流式默认关 thinking（max_tokens 16384）；移除 60s 绝对计时器改分层可重置超时（connect10/头30/首语义delta120/语义idle90/传输idle300/backstop900s，空帧与 keep-alive 不重置）；length 保留+标记不重跑、EOF≠成功、半截工具不执行、首 delta 后不重放、cancel 释放并发；删 complete() CoT 兜底+透出 reasoning_tokens；重试集补 500/网络错误、3 尝试退避。05 只修读取侧：真增量发射→10/11、run 预算→08、provider 链→06、token 归因→13。实测校准：reasoning⊂completion 硬证据、TTFT 861ms、增量≈4×。详见 [research/deepseek-live-probe.md](research/deepseek-live-probe.md)。
- [模型链与 Provider 降级策略](issues/06-provider-chain-policy.md)：Q1=A 单 provider（无硬可用性要求；仓库已用 qwenlong-removal 测试 + manifest「no zhipu fallback」锁死，switch_provider 实测 100% 空转）。全删 switch_provider（types/server-runner/engine/agent-worker/supervisor），provider 失败收敛 retry+compact_context（run 预算/熔断→08）；chain/preferredModel 真消费、显式空链抛错禁静默回退、attemptModel 按 entry.keyEnv 取 key；modelUsed+失败码可观测。改写 3 测试 + 新回归。详见 [research/provider-fallback.md](research/provider-fallback.md)。
- [取消语义与工具副作用一致性](issues/07-cancellation-side-effects.md)：三类取消（用户取消保留部分回答→cancelled 不进恢复 / deadline→recovering / 进程退出→lease 接管），AbortSignal.reason 分流+激活 cancel_requested category。取消权威三层：engine 持久化点查 abort（finalization 守卫）+ worker race 后 bounded drain + DB 围栏 run 状态/execution epoch 拒写（waiting_user 补 workerId、conversation/trace 走围栏）。调度槽持有到 handler settle 不提前 release。工具对账：handlerDispatched 区分 not_dispatched/unknown、effectState 透传、cancel/终态先 reconcileOutstanding 再落终态、后台作业随 run 取消+互斥防双份。runOnce 捕获 Stale 不打崩 worker。详见 [research/cancellation-current-state.md](research/cancellation-current-state.md)。
- [恢复预算、重试退避与熔断作用域](issues/08-recovery-circuit-policy.md)：错误分类（provider/transport→retry，tool→replan，governance→request_user，**unknown→立即 fail**）；预算 activeWallMs 30min→600s、modelCycles 24→12、attempt deadline 180s→960s（对齐票05 流 backstop，不砍长回答）、恢复 requeue 指数退避；熔断 key **provider+userId**（修全局跨用户污染）+ **仅 provider/transport 错误计数**（countsAsFailure 谓词，应用/策略/契约错误不计）；熔断开→terminal fail（单 provider 无换链）；recovery_decided 事件补全可解释字段。
- [Handoff 工具白名单与意图约束安全边界](issues/15-handoff-intent-security.md)：Q1=A 最小权限——handoff 白名单=调用者显式 allowlist ∩ agent.toolNames ∩ 治理 ∩ scope（修 server-runner:721 合同宽清单覆盖→交集，交接不扩权）；恢复改语义子集校验（扩权→admission_required，排除 engine 注入字段形状失配）；intent-constraints 删裸「不」误判；inheritedForbidden 按 Conversation 继承仅明确授权解除；私人工具分类确认。4 handoff 测试修正（写工具场景改 jd_evaluation，update_report_metadata 在 general_chat 非法）。custom/default 通过；剩余 default_readonly/default_empty 受限-scope 引擎重放→票19。详见 [research/handoff-whitelist-current-state.md](research/handoff-whitelist-current-state.md)。
- [受限 scope 下 Handoff 恢复重放语义](issues/19-handoff-restricted-scope-replay.md)：票15 剩余 2/4 handoff 测试（default_readonly/default_empty）——受限输入改 scope→restoreGovernedHandoff 返回 null 丢弃交接→引擎重放空中断 completion 恒失败。需裁定受限 scope 恢复语义（重新绑定 or 重新授权）+ 空中断重放处理，使 4 测试全绿。
- [测试基线恢复](issues/16-test-baseline-recovery.md)：全量 11 真实失败→2（lifecycle×5 测试契约更新适配票07 失败受众；evaluate_jd 只读化源码回归；manifest 2 漂移标记更新；handoff custom/default 票15 修；余 default_readonly/default_empty→票19）。额外修 fix24 回归（offer agent 缺 get_application_context，票15 交集暴露）。基线 2881 通过/2 失败/333 跳过 exit1 146s；全量绿已由票19 达成（2929 通过/0 失败）。详见 [research/test-baseline.md](research/test-baseline.md)。
- [Worker 存活、后台任务与资源隔离](issues/09-worker-resource-isolation.md)：两个 runForever catch-all+指数退避（1s→30s 成功重置），入口监督式兜底（任一循环终止→drain  sibling→exit 1 交 PM2）；observer 独立池 max 2 + review judge 删 DEEPSEEK key 回退（无独立 key 跳过裁判）；scheduler write/ocr 全局 2+per-user 1、browser 保持 1、删 model 死配置；background_jobs 真实 attempts 列（fencing 回归纯围栏，takeover 不耗重试额度）；worker 池 POSTGRES_MAX_CONNECTIONS=8。新增 8 回归（7 单元+1 PG）全绿，tsc/eslint/build:worker 通过。详见 [research/worker-isolation-current-state.md](research/worker-isolation-current-state.md)。
- [事件通道生命周期：SSE、轮询与 Watchdog](issues/10-event-channel-lifecycle.md)：进程级共享 LISTEN/NOTIFY fanout（事件追加 pg_notify agent_run_event）+2s backstop+15s 命名 ping；终态/waiting_user/paused 送达后服务端关流，等待会话零连接、游标回放续接；Last-Event-ID 支持；客户端退避重连 SSE（1/2/4s×3）→轮询兜底+30s SSE 探测，终态停止/等待 idle；requestJson 默认 15s 超时（轮询 10s）；45s 无帧 watchdog→静默重连+提示、90s→错误条带刷新/取消；observer effect 依赖收敛 runId+状态桶。12 新回归+127 受影响测试全绿，tsc/双 build 通过，无新增 lint error。详见 [research/event-channel-current-state.md](research/event-channel-current-state.md)。
- [前端投影边界：Transcript 与 Admin/Status 分离](issues/11-transcript-projection-boundary.md)：audience 由存储位置表达（零迁移）+写时过滤兜底+读时投影 chokepoint；safeMessage 分家 needs_input/internal_failure（engine 拒落内部文案）；内部文案单一来源注册制（跨进程前缀表+生成源注册）；UserRunReceipt 剥围栏/诊断字段留 eventCursor；run.response_failed→通用 transient toast（不落库不渲染诊断）；defer_switch 气泡逐出改 toast；接受 partial 撤回+toast 解释。9 新回归+269 受影响测试绿（余 2 失败=票19 遗留），tsc/双 build 通过。详见 [research/transcript-boundary-current-state.md](research/transcript-boundary-current-state.md)。
- [数据库连接池与事件读取性能](issues/12-db-pool-event-performance.md)：web 池 10（LISTEN 常驻 1，不拆池）；池级 statement_timeout 15s+query_timeout 20s+>2s 慢操作日志（全 env 可调）；listEventSummaries metadata-only 扫描（JSONB 提取，无正文）+delivery identity 入 checkpoint（无新 gate 才复用）+finalize 从 inputCursor 起读+5000 硬上限；SSE 文本 delta 化（首帧强制 replace 全文保重连正确性，存储保持 replace 全文）；保留策略维持 30d/180d。7 新回归+147 受影响测试绿，tsc/双 build/0 lint error。详见 [research/db-pool-event-perf-current-state.md](research/db-pool-event-perf-current-state.md)。
- [上下文压缩与 Token 预算策略](issues/13-context-token-budget.md)：统一估算器（CJK1.6/ASCII0.3/图片1500）+usage 校准入 checkpoint；预算=窗口(1M)−max_tokens(16384)−安全(8k) 封顶 200k，engine/loop 共用，删 48k/64k/24k；pin 全部 system/VERIFIED_FACT/最新用户/最新工具对+整 turn 丢弃+有界 digest（禁摘要链式）；删 slice(-15)（含 coach 路径）；reasoning_tokens 落 trace+usage 校准写 after_model checkpoint。7 新回归+114 受影响测试绿，真实 PG 17 绿，tsc/双 build/0 lint error。详见 [research/context-budget-current-state.md](research/context-budget-current-state.md)。
- [工具失败、参数错误与策略拒绝的循环协议](issues/14-tool-failure-loop-protocol.md)：坏参数 error+schema 回灌+计失败（禁静默 continue）；policy_denied 专用计数上限 3→安全授权请求；三上限达限改 text+done 用户安全终态（替代 error→整轮恢复），诊断只进 admin；停止条件维持 engine 现状。3 新回归+3 旧契约适配+139 受影响测试绿，tsc/双 build/0 lint error。详见 [research/tool-failure-loop-current-state.md](research/tool-failure-loop-current-state.md)。
- [受限 scope 下 Handoff 恢复重放语义](issues/19-handoff-restricted-scope-replay.md)：裁定收紧-only 重新绑定恢复——restoreGovernedHandoff 用审计事件区分原本受限与否，非受限交接可在更紧 scope 恢复（下游复验+engine 重导工具），原本受限交接冻结 scope 须精确匹配（拒篡改/扩权）；交接恢复后走新鲜模型调用消除空重放恒失败；测试改相位感知 mock+按 taskType 修 receivingAgents+受限终态 waiting_user（写工具被拒契约不可能 succeeded）；连带修票12 delta 的 per-completion 首帧 replace。**全量 Vitest 全绿里程碑：2929 通过/333 跳过/0 失败**（333 跳过为需 FIX*_DATABASE_URL 的 PG 集成）。详见票内 Answer。
- [死代码、旧 Loop 兼容层与 Lint 清理](issues/17-dead-code-lint-cleanup.md)：删 runtime-adapter.ts+其测试（生产零引用）；legacy 路由保留 ADR-0023 门控 410 诊断桩（用户裁定，context.ts/buildToolListForLLM 随之保留）；orchestrator/client.ts 活类型保留；修 use-agent-conversation refs render error（state 镜像）+ input-delivery-boundary compiler error（effect 捕获），不全局禁规则；evolution 06/11 文档加 Superseded 横幅。全仓 eslint 0 error（346 警告基线已有），tsc/双 build 通过，57 受影响测试绿。详见票内 Answer。
- [E2E 业务与内容质量清零](issues/18-e2e-business-quality.md)：14 条 E2E 逐条结论——fixed：002 标题/徽标拆分、004 CV 业务投影白名单、005 面试 turn 契约（waiting_user 合法）、012/013 grounding+确定性硬规则（无来源薪资/市场、未提供断言不存在）、014 确定性硬失败先于 LLM judge；fixed-by-prior：006 构建/007 Chromium/010 key/011 退出码；accepted-risk：003 fixture 污染/008 用户名/009 字体；out-of-scope：001 外部 ASR。定义内容质量 rubric（4 条确定性硬失败）。8 新回归+83 定位测试绿，tsc/双 build/0 lint error。详见 [research/e2e-business-quality-assessment.md](research/e2e-business-quality-assessment.md)。
- [F9 围栏硬化：waiting_user workerId 校验与旁路写入收编](issues/20-f9-fence-hardening.md)：票07 A 块延后项落地。last_worker_id 列（transitionRun/openGate 释放 owner 时记录）+ 共享围栏谓词（waiting_user 分支绑 workerId+epoch）；assertWriteFence 双 store+facade，engine conversation/guided-session 6 处旁路先断言后写，trace 穿引 epoch 经 runtime-factory 围栏。12 新回归（含 4 真实 PG）+ gate-resume 合法路径绿；全量 2946 通过/333 跳过/1 既有负载 flake（单跑绿）。先断言后写微秒窗口由 C 块守卫+drain 兜底（有意接受）。
- [简历事实门 veto 口径归位](issues/21-resume-fact-gate-veto-grilling.md)：**veto→advisory 降级而非淘汰**（[ADR-0048](../../docs/adr/0048-production-soft-gate-vetoes-demote-not-discard.md) 归位 ADR-0041:18 原文语义，判官检测不改、硬门零容忍不动）；埋点重跑证明判官判得对、生成端在编造 → 连带修 F30 证据边界、F31/F34 标题禁令全调用点、F33 artifactId 当 draftId（含第二路径）、F35 投影 per-type 白名单、F36 回滚门文案，共 9 缺陷+1 文案。**双入口全链路实测通过**：optimize→草稿→提案→审批门→应用→回滚（回滚后与前一版本逐字相等）；编造条目 21/14→4、通用方案 0 条；步骤7 判定常驻标注+草稿卡 advisory 徽章/核对入口落地。F37 拆出票23。
- [定位任务写入治理归位](issues/22-positioning-write-governance-grilling.md)：**步骤1–9 全部落地并验证（后端+UI+浏览器实测），resolved**。定位本体只读、start 建场次边界（路径B：放宽 scene 校验仅保 contentHash/真实 turn）、收尾确认交接 profile_update 写入（不扩权、一次确认无二道门）；F24 fail-closed+scene 经引导会话状态通道写（forbidden 可建）、F22 引导提问投影 assistant 纯文本、F25 逐字子串+recoverable、F2 谎报「已保存」确定性校验、F23「请记住」→remember_fact 候选、验收改「确认并交接」、确认兜底带守卫、历史补救 establishHistoricalPositioningScene+API。**浏览器实测**：保存画像按钮→确认→写入（history 1→2 + positioningConfirmationHash + dingwei 信号）读回；会话1 恢复按钮→场次边界建立。
- [定位 UI 收尾](issues/24-positioning-ui-surfaces.md)：保存画像按钮 + 恢复历史定位按钮，浏览器实测通过（resolved）。
- [提案卡状态回填](issues/23-proposal-card-status-backfill.md)：F37。方向 (a) 父层下发——会话层一次 `status=all` 拉提案状态表，经 context 下发；旧卡（状态与最新不一致）禁用操作并标注「此提案已应用/废弃/回滚，历史卡失效」。不新增每卡请求、不动服务端守卫；卡片 4 例 red→green + 路由 1 例，相关批次 74 例绿。resolved。
- [复盘长文卡片化](issues/27-interview-summary-card-long-text.md)：F20。摘要只给三态判定 + 主要缺口前 2 条（`mainGaps` 按「第N，」拆分），rubric 四段全文移出摘要；`/interview` 历史卡与聊天列共用紧凑复盘卡，「查看完整复盘」展开全文（420px 内滚动）。5 例回归 + 两处入口浏览器实测。resolved。
- [/profile 空态归位](issues/35-profile-empty-state.md)：F1。API 无画像返回 `data:null` 时进入引导空态（不再误报加载失败）。1 例回归 + 删/还原 fixture 画像行的浏览器双态实测。resolved。
- [evaluate_jd_full 读回适配器](issues/36-evaluate-jd-full-readback-adapter.md)：F9。按 `reports.source_hash` 读回报告 + JD 记录，校验正文 hash/板块后 verified 并通过绑定；无报告 not_executed 可重跑；截图/链接不可重建保持 unknown。4 例回归 + 真实 fixture DB 读回/绑定实测。resolved。
- [审批后失败回执](issues/37-post-approval-failure-receipt.md)：F10。失败摘要/retryability 写进 `run_gate` 卡（引擎落库 + 状态事件 + 客户端终态对账），显示「已批准 · 执行失败」；retry/replan 给原请求重试，never/wait_user 只提示核对。4 例回归 + 两种 retryability 浏览器实测。resolved。
- [回看区状态标注](issues/28-interview-review-copy-state.md)：F21。回看区卡片显式标注已完成/进行中/已暂停/已中止；未完成会话显示「进行中 · 暂无复盘」且不显示评分。2 例回归 + 浏览器实测。resolved。
- [首页/分析页 Offer 口径](issues/31-home-analytics-offer-consistency.md)：F26。首页指标改为「Offer 记录」，含未推进阶段记录时两处给差异说明；分析页注明独立 Offer 记录不计入阶段分布。2 例回归 + fixture 双页浏览器实测。resolved。
- [Offer 详情枚举中文化](issues/32-offer-detail-raw-enum.md)：F13。`offer-labels.ts` 统一映射聘用形式/加班/保底，缺值「未明确」。2 例回归 + 浏览器实测无原始枚举。resolved。
- [扫描来源耗时审计](issues/33-scan-source-run-timestamps.md)：F11。来源尝试开始即记录 startedAt，落库真实 started_at + metrics.durationMs（skipped 保持零耗时）。3 例回归 + 真实 fixture DB 验证。resolved。
- [扫描进度公司名省略](issues/34-scan-progress-company-truncate.md)：F12。`ScanCompanyChip` 用 CSS 省略号 + title 保留全名，不再硬截 3 字。1 例回归 + 浏览器实测。resolved。

## Not yet specified

- 写类工具在取消/超时后的 reconciliation 细节（等 ticket 07）。
- ~~`RunEvidenceObserver` / `run_review` 拓扑~~：票 09 已决——同进程 + 独立连接池 max 2，judge 需独立 key。
- 前端“运行状态/失败提示”承载面：票 10 已落地工具条上方内联条（watchdog）；最终精化等 ticket 11。
- 全量测试的 CI/本地拓扑与时间预算（等 ticket 01 + 16）。
- E2E 内容质量的验收阈值和自动裁判 rubric（等 ticket 18）。
- 测试契约滞后项如何更新（handoff 白名单扩/收等票 15；lifecycle/manifest/evaluate_jd 断言等票 16）；未提交源码已由票 02 全量保留为主题提交。
- 旧 loop 兼容壳最终是删除还是保留 410（等 ticket 17）。
- ~~定位任务写入治理归位~~：**票22 已 resolved，记录移至 Decisions so far（步骤1–9 + UI + 浏览器实测）。**
- ~~提案卡状态回填~~：**票23 已 resolved（方向 a 父层下发），记录移至 Decisions so far。**
- **实测缺陷票 25–37 已全部 resolved（P1/P2/P3 清零）**；无剩余 open 票。
- 两票共用原则：**写入用户长期资料默认不生效、须用户显式确认、确认界面展示可疑项；确定性硬门零容忍不放松，LLM 软门只降级不销毁。**

## Out of scope

- 新增业务功能、页面重设计、与 Agent 运行时无关的业务模块重构。
- 模型能力/产品策略本身的大改（例如新增一类求职服务），除非它直接阻塞本图 ticket。
- 纯部署基础设施迁移（PM2 换型、云厂商迁移），除非它是测试或发布门禁的必要条件。
- 历史文档中已废弃的浏览器 loop 叙述的全面重写（只在 ticket 17 做必要标注）。
