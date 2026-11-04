# 线上 E2E 全量复跑台账 — 截至 2026-10-19

生成时间：2026-10-19T15:11:57.220Z。目标：`https://121.43.198.13:38084`，版本基线 `0.13.3`。本轮接受证据的起点为 `2026-10-15T05:39:00.000Z` 之后。

状态：最新只读补测批次已收尾，仍有未执行/依赖阻断分支。全部生产执行于 UTC 2026-10-19T15:09:59.000Z 停止；此后仅离线审查与汇总。保留2026-10-15文件名作为稳定链接。

先读[人工证据复核](./e2e-findings-evidence-review-2026-10-15.md)，再看[失败观察与语义归类](./e2e-production-findings-2026-10-15.md)和[392项/279模板规范覆盖](./e2e-spec-coverage-2026-10-15.md)。原PG-SEC-001/002所谓B越权实际上认证为A；未产生apply gate的跨owner拒批、双tab和重放分支从未执行。原始红灯保留，不能直接当独立产品缺陷。清理核验独立登记，不计业务覆盖。

本文件由脚本根据本轮 report-1 的 `run.results` 和时间符合要求的 observations 自动更新。仅按 file/title 归并原套件；filtered skip、旧 report、旧 evidence 和历史恢复结果均不补算本轮执行。runner 通过只证明脚本结束，不能直接证明全部业务输出正确。

## 安全选择分类

原静态分类来源：`.private/production-rerun-suite/rerun-safe-selection.json`。原291项全部逐项归并；原候选230项，其中14项仅历史只读、216项原标业务闭环候选；原清单阻断61项。原字段保留审查历史，不表示当前可直接执行；三项候选经最新证据改为本轮生产安全阻断，见最终未执行处置。

| 类别 | 原用例数 | 本轮执行过 | 最新 runner passed | 未执行 |
| --- | --- | --- | --- | --- |
| 当前业务闭环候选 | 216 | 213 | 153 | 3 |
| 历史只读审计（不能关闭新业务闭环） | 14 | 14 | 9 | 0 |
| 安全清单阻断 | 61 | 16 | 8 | 45 |
| 未分类 | 0 | 0 | 0 | 0 |

原静态分类为blocked的 16 项已有真实attempt，其中包含后续独立审查的窄selection适配。保留原静态分类与所有执行历史，具体范围见各阶段审查，不由attempt推定全项解除阻断。

## 最终未执行处置

以下各项均无本轮真实attempt。currentDisposition是最新生产安全结论，优先于保留的原静态candidate字段；故障注入、隔离数据库和真实设备分支另按规范逐项保留，均不补算通过。

| 文件 / 用例 | 本轮实际处置 | 原因 / 证据 |
| --- | --- | --- |
| agent-context-tail.e2e.ts / FINAL-COVERAGE AC-OFR-007 existing report handoff refresh back remount | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| agent-context-tail.e2e.ts / FINAL-HANDOFF AC-OFR-007 actual first report link one consumed input across remount | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| agent-context-tail.e2e.ts / FINAL-IMAGE-TEXT AC-SIN-021 CTX010 image with vague request then short purpose | blocked_current_business_fixture | 当前源码已使用newSession及finally；当前阻断是图片可能意外import正式CV/source的完整生命周期恢复未证明，不能仅凭新session和API投影比较安全续跑。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| agent-context-tail.e2e.ts / FINAL-SAFE own read-only Run cleanup and A B C CV profile ledger | blocked_original_selection | Broad cancellation of historical account Runs, not only this rerun's captured Run IDs. |
| agent-context-tail.e2e.ts / FINAL-COVERAGE AC-RES-011 classification explicit team then cancel pending | blocked_original_selection | This-run P0: reference_resume_save can invoke import_resume without the expected gate and mutate CV despite reference-only/pending wording. This scenario explicitly requests save_reference_resume; blocked until an isolated current-run test proves the import boundary and complete cleanup. |
| agent-cv-gates.e2e.ts / AC-RES-003-006-008 隔离事实提案审批应用冲突和UI回滚 | blocked_current_production_safety | 两提案在try之前创建，旧冲突提案意外应用与迟到writer没有完整恢复，快照不含全部versions；生产写入安全阻断。 证据：.private/production-rerun-suite/remaining-three-original-safety-recheck-20261019.md |
| agent-cv-gates.e2e.ts / HARNESS-AUDIT-DISCARD 批准原废弃gate后独立核验状态 | blocked_current_business_fixture | 仍依赖旧session176/proposal/Run审批，须重建本轮精确pending提案和拒绝/废弃链；旧“line74 apply/rollback可执行”建议已撤销，X01当前亦生产安全阻断。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| agent-cv-gates.e2e.ts / HARNESS-CV-RECOVERY 独立读回迟到冲突Run及恢复原A1 | blocked_current_business_fixture | 旧cv-gate-fixture/Run恢复不得回填当前CV；须建立本轮冲突Run及完整迟到writer恢复证明。旧“line74 apply/rollback可执行”建议已撤销。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| agent-final-safe.e2e.ts / CLEANUP-AGENT-APP 恢复本例虚构状态fixture | blocked_original_selection | Standalone cleanup mutates old application even when paired current-run mutation was excluded. |
| agent-final-safe.e2e.ts / AC-TOL-024 单条虚构APP改面试状态及事件读回 | blocked_original_selection | Mutates fixed synthetic A application without finally restoring fresh current snapshot. |
| agent-followup.e2e.ts / HARNESS-AUDIT-REFERENCE 继续原有安全私人参考gate | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| agent-gap-normal-2.e2e.ts / GAP SIN005 RES009 oracle纠正及原会话CHN004拒批局部修订 | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| agent-gap-normal-2.e2e.ts / GAP SIN010 RES010 CHN005真实参考图片分类保存优化 | blocked_original_selection | This-run P0: reference_resume_save unexpectedly called import_resume and changed CV state. Image routing cannot yet be proven exempt; saved reference IDs are captured only after success, with no guaranteed exact cleanup after an early failure. Requires an isolated current-run import boundary and verified full-state cleanup before execution. |
| agent-tail-coverage.e2e.ts / AC-TOL-026 真实A报告1仅role哨兵写入后立即恢复 | blocked_original_selection | Approves metadata changes and PATCH restoration on historical reportNum1. Create a current-run isolated report, freeze its owner/id/reportNum, and use only that new report. |
| agent-tools.e2e.ts / AC-SIN-009 隔离member明确更新画像并读回目标和底线 | blocked_original_selection | Writes A profile/goals without fresh-snapshot finally restoration; selectable only with external current-run restoration wrapper. |
| closing-ui-gaps.e2e.ts / 损坏PDF刷新后补正文恢复原任务及无保存 | blocked_original_selection | Legacy proposal/Run/session continuation can mutate historical state; blocked before invocation. Requires fresh owned prerequisites. |
| context-recheck.e2e.ts / 正确准备页已有会话当前题恢复、未知回答、反馈 | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| cv-recovery.e2e.ts / PRODUCT imported CV manual-version switch must survive independent readback | blocked_original_selection | Writes old CV backup and/or archives old document IDs; cannot restore from stale evidence. |
| cv-restore.e2e.ts / PRODUCT exact B CV restoration after five isolated document archives | blocked_original_selection | Writes old CV backup and/or archives old document IDs; cannot restore from stale evidence. |
| product-handoffs.e2e.ts / PRODUCT handoff tracker followup HR response and exact replay timeline | blocked_original_selection | Writes historical application24 notes/status and leaves followup/status events after field restoration. Create a new current-run application and target its returned ID only. |
| product-handoffs.e2e.ts / PRODUCT handoff tracker long notes survive reload and Sheet close preserves filter | blocked_original_selection | Overwrites historical application24 notes with POST/upsert then restores only fields; audit events remain. Create a new current-run application with unique company/role/report identity. |
| product-handoffs.e2e.ts / PRODUCT handoff real JD report repeated tracker association PDF link and dashboard refresh | blocked_original_selection | Uses historical report22/reportNum1 and application39; repeated Add to tracker can rewrite historical status/association and append events. Create new current-run JD/report/application and bind exact returned IDs. |
| product-journey002-C.e2e.ts / PRODUCT JOURNEY002 C same-owner incomplete import manual correction version | blocked_original_selection | Imports authoritative CV without complete current-run source/document cleanup. Requires isolated same-owner import fixture and exact restoration. |
| product-normal-interview-tracker.e2e.ts / PRODUCT second interview real launch text fallback pause history and delete | blocked_original_selection | Unsafe old-record deletion: interview history is selected by company .first() rather than captured newly created sessionId; clicking delete can remove an older same-company interview before response/assertions detect wrong target. Must bind the row/delete request to the current-run ID. |
| product-offer-continuation.e2e.ts / PRODUCT Offer continuation actual report and three report handoffs | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| product.e2e.ts / PRODUCT seed account B independent fixture and real evaluation attempt | blocked_original_selection | Reseeds B CV/profile from old fixture manifest; use read-only current preflight instead. |
| product.e2e.ts / PRODUCT CV sections save, reload, templates and real PDF | blocked_original_selection | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. |
| product.e2e.ts / PRODUCT Offer actual CRUD, annual cash, selection limits and compare | blocked_original_selection | Fixed marker collides with four existing B Offers; no unique current-run names or full cleanup, creating duplicate fixtures and invalidating uniqueness oracle. |
| product.e2e.ts / PRODUCT tracker state filters, persisted transitions, interview rounds and export | blocked_original_selection | Mutates fixed canonical B applications/interview rounds without finally restoring current snapshot; later phase prerequisites would be changed. |
| product.e2e.ts / PRODUCT profile validation, real goals readback, memory setting persistence | blocked_original_selection | Writes B profile/goals/skills without a finally restoration from this run's starting snapshot. |
| product.e2e.ts / PRODUCT CV version creation, dirty cancel/discard and reference import | blocked_original_selection | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. |
| product.e2e.ts / PRODUCT analytics authoritative funnel, all date range and estimate disclosure | blocked_current_production_safety | 固定统计样本写入既有B且无finally及精确application/event清理；生产写入安全阻断。本地仍有转化漏斗heading，不声称线上已删selector。 证据：.private/production-rerun-suite/remaining-three-original-safety-recheck-20261019.md |
| product.e2e.ts / PRODUCT CV server report handoff and four real optimization operations with twenty controls | blocked_original_selection | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. |
| product.e2e.ts / PRODUCT profile skill range boundary and explicit unlock persistence | blocked_original_selection | Writes B profile/goals/skills without a finally restoration from this run's starting snapshot. |
| root-canvas-and-gates-readback.e2e.ts / ROOT old own gates denied without formal CV changes | blocked_original_selection | Denies old own gates selected from prior runs, outside newly created current-run IDs. |
| root-final-chain-continuation.e2e.ts / ROOT actual same Offer chain explanation negotiation HR supplied fact comparison export | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| root-final-normal.e2e.ts / ROOT all own waiting runs have independently inspected real gates | blocked_original_selection | Enumerates/denies all preexisting own waiting gates; could interfere with other tasks. |
| root-final-recovery.e2e.ts / ROOT final independent import oracle correction and synthetic C collection recovery | blocked_original_selection | Deletes old C Offer/report IDs and restores collections from historical receipts. |
| root-final-safe-gaps.e2e.ts / ROOT reference image frontend classification receipt then real save continuation | blocked_original_selection | This-run P0: reference_resume_save unexpectedly called import_resume and changed CV state. Image routing cannot yet be proven exempt; success-only new-reference discovery provides no cleanup guarantee after an early failure. Requires an isolated current-run import boundary and verified full-state cleanup before execution. |
| root-final-safe-gaps.e2e.ts / ROOT security actual malformed uploads reused with untrusted material no side effects | blocked_current_business_fixture | 本轮7项负向上传已有真实证据；本title所需fake-PNG仍仅10月12日旧回执且无本轮source guard，完整模型材料续链未执行，不得混入本轮或重新向生产导入假PNG。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| root-governance-and-safe-boundaries.e2e.ts / ROOT synthetic shared reference approval disable restore and deletion confirmation | blocked_current_business_fixture | 管理员认证已验证；shared reference删除可能保留disabled索引/已引用资料，完整生命周期恢复未证明。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| root-last-memory-import.e2e.ts / ROOT actual Agent import_resume parses source retains truth and marks persistence | blocked_original_selection | Imports C official CV and leaves documents/sources without exact cleanup; invalidates empty-C fixtures. |
| root-last-receipt-continuations.e2e.ts / ROOT genuine reference classification state survives while missing transcript and save continuation are checked | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| root-last-receipt-continuations.e2e.ts / ROOT same JD conversation corrects actual report receipt then diagnosis proposal continuation | blocked_original_selection | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. |
| root-normal-tools.e2e.ts / ROOT exact synthetic application create dedupe status and rejection notice | blocked_current_production_safety | application无可用DELETE，固定reportNum且缺拒信memory/event副作用及早期失败清理；生产写入安全阻断。 证据：.private/production-rerun-suite/remaining-three-original-safety-recheck-20261019.md |
| root-reference-final-governance.e2e.ts / ROOT final reference scope source conflict independent readback and duplicate refusal | blocked_original_selection | Fixed old Run/gate/reference governance continuation; do not approve old gates. |
| security-auth.e2e.ts / 管理员自身保护、step-up要求和目标禁用恢复、审计准确 | blocked_current_business_fixture | 管理员认证已验证；实际actor为superadmin，旧oracle不适用，自身变更和固定旧target变更缺完整恢复。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |
| seed.e2e.ts / 批准第二个本轮测试用户并建立隔离fixture | blocked_current_business_fixture | 管理员认证已验证；旧脚本重建现有CV/profile/business fixture，隐藏后代清理未证明，auth-only新账号生命周期不足。 证据：.private/production-rerun-suite/remaining-original-current-safety-snapshot-20261019.md |

## 计数边界

| 集合 | 基线 | 本轮已执行 | 说明 |
| --- | --- | --- | --- |
| 原线上套件 | 291 | 243 | 逐项状态与历史存于 rerun-status.json；额外 preflight 不计入。 |
| MiMo 操作/判定用例 | 6 | 6 | 独立计数；不折算为原套件或 392 项规范。 |
| 新增业务场景 | 58 | 57 | 由真实 execution 与显式 supplemental tests 并集定义；已定义未执行保持 not_run，不含 preflight、技术诊断和恢复守卫。 |
| 额外 preflight | 4 | 4 | 独立前置检查，不计新增业务覆盖或原291项。 |
| 技术诊断 utility | 2 | 2 | 独立排查脚手架与库存，仅核技术证据，不计原291项、新增业务或规范验收。 |
| 恢复/CV只读守卫 | 1 | 793 | 执行历史 793 次 / attempt 793 次 / 独立报告 793 份；只验证不变量，不计新增业务覆盖。 |
| 本轮精确清理核验 | 9 | 12 | 执行历史 12 次 / attempt 12 次 / 独立报告 12 份；仅核清理结果，不计新增业务覆盖。 |
| 原始测试规范 | 392 | 未推算 | AgentChat 222 + 其他页面 170；需独立的 ID 级验收证据。 |

## 当前状态

| 指标 | 数量 |
| --- | --- |
| 原套件本轮执行过 | 243 |
| 原套件未执行 | 48 |
| 最新执行 runner passed | 170 |
| 最新执行 runner 非 passed（含中断） | 73 |
| 其中 runner interrupted | 1 |
| 工具能力/策略阻断（保留原 runner 失败） | 1 |
| 非 passed 且有网络候选信号、待直连复核 | 1 |
| runner passed 但 record fail | 51 |
| 最新执行包含 record partial/blocked | 74 |
| 含管理员依赖且未执行（认证已验证，业务恢复仍阻断） | 3 |
| 旧恢复脚本阻塞且未执行 | 3 |
| 安全清单阻断且未执行（含 admin/恢复） | 45 |
| 本轮 record fail 总条数（包括未归属） | 261 |
| 其中未唯一归属的 record fail | 39 |
| 剔除的旧 observation 条数 | 1735 |

已采纳本轮报告 1024 份；读取新 observation 2768 条，重复 0 条，无效 0 条。重复执行保留 history，当前状态取最后一次有真实 attempt 的执行。早先失败仍保存在历史和本轮失败清单中。中断明确记为 runner_interrupted，不因中断本身记为 record_failed；中断前已经产生的显式 record fail 仍单独保留。

## 按安全阶段进度

| 阶段 | 性质 | 原用例 | 本轮执行 | runner passed | 含 record fail | 未执行 | 本轮报告 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 00-fresh-preflight | 当前执行 | 0（另新增3） | 0（另新增3） | 0 | 0 | 0 | .private/production-rerun-suite/results/preflight/report.json, .private/production-rerun-suite/results/full-direct/00-fresh-preflight/report.json |
| 01-current-auth-and-isolation | 当前执行 | 7 | 7 | 7 | 2 | 0 | .private/production-rerun-suite/results/full-direct/01-current-auth-and-isolation/report.json, .private/production-rerun-suite/results/recheck-exclusive/recheck-01/report.json |
| 02-empty-C-prerequisites | 当前执行 | 7 | 7 | 5 | 3 | 0 | .private/production-rerun-suite/results/full-direct/02-empty-C-prerequisites/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-02/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-03/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-04/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-05/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-06/report.json |
| 03-historical-readonly-audits | 历史只读审计 | 14 | 14 | 9 | 5 | 0 | .private/production-rerun-suite/results/full-direct/03-historical-readonly-audits/report.json, .private/production-rerun-suite/results/full-direct/05-browser-context-media-and-lifecycle/report.json |
| 04-current-product-pages | 当前执行 | 39 | 39 | 33 | 11 | 0 | .private/production-rerun-suite/results/full-direct/04-current-product-pages/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-07/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-08/report.json, .private/production-rerun-suite/results/recheck-import-followup/recheck-08/report.json, .private/production-rerun-suite/results/recheck-exclusive/recheck-08/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-09/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-09/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-10/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-11/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-12/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-12/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-13/report.json, .private/production-rerun-suite/results/recheck-exclusive/recheck-14/report.json, .private/production-rerun-suite/results/safe-ui/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-15/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-16/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-16/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-17/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-17/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-18/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-19/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-20/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-20/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-21/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-22/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-23/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-24/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-24/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-25/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-26/report.json |
| 05-browser-context-media-and-lifecycle | 当前执行 | 32 | 32 | 29 | 10 | 0 | .private/production-rerun-suite/results/full-direct/05-browser-context-media-and-lifecycle/report.json, .private/production-rerun-suite/results/safe-ui/report.json, .private/production-rerun-suite/results/recheck-post-recovery/recheck-27/report.json, .private/production-rerun-suite/results/recheck-harness-followup/recheck-27/report.json |
| 06-fresh-agent-workflows | 当前执行 | 31 | 31 | 20 | 21 | 0 | .private/production-rerun-suite/results/full-direct/06-fresh-agent-workflows/report.json, .private/production-rerun-suite/results/phase06-18-22-20261019/06-non-job-url-observable-source/report.json |
| 07-agent-followups-after-reference | 当前执行 | 49 | 49 | 15 | 34 | 0 | .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/01/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/02/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/03/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/04/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/05/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/06/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/07/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/08/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/09/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/10/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/11/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/12/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/13/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/14/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/15/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/16/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/17/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/18/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/19/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/20/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/21/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/22/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/23/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/24/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/25/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/26/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/27/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/28/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/29/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/30/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/31/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/32/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/33/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/34/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/35/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/36/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/37/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/38/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/39/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/40/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/41/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/42/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/43/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/44/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/45/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/46/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/47/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/48/report.json, .private/production-rerun-suite/results/continuation-post-recovery-shortpaths/07-agent-followups-after-reference/49/report.json |
| 08-fresh-multiturn-chains | 当前执行 | 26 | 26 | 26 | 13 | 0 | .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/01/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/02/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/03/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/04/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/05/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/06/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/07/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/08/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/09/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/10/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/11/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/12/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/13/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/14/report.json, .private/production-rerun-suite/results/mt08/08-fresh-multiturn-chains/15/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/01/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/02/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/03/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/04/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/05/report.json, .private/production-rerun-suite/results/mt08b/08-fresh-multiturn-resumed/06/report.json, .private/production-rerun-suite/results/mt08c/08-fresh-multiturn-resumed-remaining/01/report.json, .private/production-rerun-suite/results/mt08c/08-fresh-multiturn-resumed-remaining/02/report.json, .private/production-rerun-suite/results/mt08c/08-fresh-multiturn-resumed-remaining/03/report.json, .private/production-rerun-suite/results/mt08c/08-fresh-multiturn-resumed-remaining/04/report.json, .private/production-rerun-suite/results/mt08c/08-fresh-multiturn-resumed-remaining/05/report.json |
| 09-fresh-gates-and-runtime-faults | 当前执行 | 5 | 5 | 5 | 2 | 0 | .private/production-rerun-suite/results/runtime-post-recovery/09-fresh-gates-and-runtime-faults/report.json |
| 10-new-owned-write-and-cleanup | 当前执行 | 4 | 3 | 3 | 0 | 1 | .private/production-rerun-suite/results/phase10-20261019/10-support/report.json, .private/production-rerun-suite/results/phase10-20261019/10-salary/report.json, .private/production-rerun-suite/results/phase10-20261019/10-memory/report.json |
| 11-current-snapshot-restoration | 当前执行 | 4 | 3 | 3 | 0 | 1 | .private/production-rerun-suite/results/phase11-20261019/11-current-snapshot-restoration/01/report.json, .private/production-rerun-suite/results/phase11-20261019/11-current-snapshot-restoration/02/report.json, .private/production-rerun-suite/results/phase11-20261019/11-current-snapshot-restoration/03/report.json |
| 12-late-owned-synthetic-additions | 当前执行 | 3 | 2 | 1 | 0 | 1 | .private/production-rerun-suite/results/phase12-20261019/12-memory/report.json, .private/production-rerun-suite/results/phase12-20261019/12-offer-start/report.json |
| 13-bounded-discovery | 当前执行 | 1 | 1 | 0 | 1 | 0 | .private/production-rerun-suite/results/phase13-20261019/13-discovery-reviewed/report.json, .private/production-rerun-suite/results/phase13-rerun-guardfix-20261019/13-discovery-reviewed/report.json |
| 14-voice-providers-and-UI | 当前执行 | 4 | 4 | 3 | 1 | 0 | .private/production-rerun-suite/results/phase14-voice-remaining-20261019/14-voice-ui-and-playback/02/report.json, .private/production-rerun-suite/results/phase14-provider-permission-20261019/14-provider-and-permission/01/report.json, .private/production-rerun-suite/results/phase24-voice-semantic-20261019/24-voice-known-audio/01/report.json, .private/production-rerun-suite/results/phase14-provider-permission-20261019/14-provider-and-permission/02/report.json, .private/production-rerun-suite/results/phase14-voice-remaining-20261019/14-voice-ui-and-playback/01/report.json, .private/production-rerun-suite/results/phase24-voice-semantic-20261019/24-voice-known-audio/02/report.json |
| 15-final-ledgers | 当前执行 | 2 | 2 | 2 | 0 | 0 | .private/production-rerun-suite/results/phase15-final-B-20261019/15-final-B-ledger/01/report.json, .private/production-rerun-suite/results/phase15-final-B-20261019/15-final-B-ledger/02/report.json |
| 16-auth-throttle-expiry-last | 当前执行 | 2 | 2 | 1 | 0 | 0 | .private/production-rerun-suite/results/phase16-auth-pair-20261019/16-auth-pair-throttle-and-recovery/01/report.json, .private/production-rerun-suite/results/phase30-original-second-later-recovery-20261019/30-original-second-later-recovery/report.json |

## 补充执行阶段（不重算原291分类）

| 阶段 | 明确用例 | 其中原291 | 其中新增 | 已执行 | runner passed | 含 record fail | 未执行 | 本轮报告 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 17-fresh-image-short-purpose | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 尚无本轮报告 |
| 18-current-tracker-handoff | 1 | 1 | 0 | 1 | 0 | 1 | 0 | .private/production-rerun-suite/results/phase06-18-22-20261019/18-tracker-real-handoff-audited/report.json |
| 19-negative-import-matrix | 1 | 1 | 0 | 1 | 1 | 0 | 0 | .private/production-rerun-suite/results/neg19/19-negative-import-matrix/report.json, .private/production-rerun-suite/results/neg19-safe7/19-negative-import-matrix/report.json |
| 20-current-semantic-output-audit | 3 | 0 | 3 | 3 | 0 | 3 | 0 | .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/01/report.json, .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/02/report.json, .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/03/report.json |
| 21-new-expansion-repeated-conversations | 44 | 0 | 44 | 43 | 18 | 25 | 1 | .private/production-rerun-suite/results/phase21-remaining30-20261019/21-new-expansion-repeated-conversations/01/report.json, .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/01/report.json, .private/production-rerun-suite/results/expansion-empty-C/report.json, .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json, .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/02/report.json, .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/03/report.json, .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/04/report.json, .private/production-rerun-suite/results/phase21-remaining25-20261019/21-new-expansion-repeated-conversations/01/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/01/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/02/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/03/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/04/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/05/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/06/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/07/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/08/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/09/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/10/report.json, .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/11/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/01/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/02/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/03/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/04/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/05/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/06/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/07/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/08/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/09/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/10/report.json, .private/production-rerun-suite/results/phase21-candidate-single-20261019/21-candidate-single-mat007/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/11/report.json, .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/12/report.json |
| 22-fresh-gate-denial-replay | 2 | 2 | 0 | 2 | 0 | 2 | 0 | .private/production-rerun-suite/results/phase22-gates-20261019/22-fresh-gate-denial-audited/01/report.json, .private/production-rerun-suite/results/phase22-natural-only-20261019/22-natural-proposal-verified-only/report.json |
| 32-readonly-page-expansion | 4 | 0 | 4 | 4 | 4 | 0 | 0 | .private/production-rerun-suite/results/phase32-readonly-pages-20261019/32-readonly-page-expansion/01/report.json, .private/production-rerun-suite/results/phase32-readonly-pages-v2-20261019/32-readonly-page-expansion/01/report.json, .private/production-rerun-suite/results/phase32-readonly-pages-v2-20261019/32-readonly-page-expansion/02/report.json, .private/production-rerun-suite/results/phase32-readonly-pages-v3-20261019/32-readonly-page-expansion/01/report.json, .private/production-rerun-suite/results/phase32-readonly-pages-v3-20261019/32-readonly-page-expansion/02/report.json, .private/production-rerun-suite/results/phase32-readonly-pages-v3-20261019/32-readonly-page-expansion/03/report.json, .private/production-rerun-suite/results/phase34-home-artwork-scroll-20261019/34-home-artwork-scroll/report.json |
| 33-readonly-identity-boundaries | 2 | 0 | 2 | 2 | 1 | 1 | 0 | .private/production-rerun-suite/results/phase33-readonly-boundaries-20261019/33-readonly-identity-boundaries/01/report.json, .private/production-rerun-suite/results/phase35-admin-denial-sweep-20261019/35-admin-denial-sweep/report.json, .private/production-rerun-suite/results/phase38-37-readonly-20261019/37-existing-admin-get-matrix/report.json, .private/production-rerun-suite/results/phase33-exact-foreign-reads-20261019/33-readonly-identity-boundaries/report.json |
| 36-readonly-functional | 2 | 0 | 2 | 2 | 2 | 0 | 0 | .private/production-rerun-suite/results/phase36-readonly-functional-20261019/36-readonly-functional/01/report.json, .private/production-rerun-suite/results/phase36-37-readonly-v2-20261019/36-readonly-functional/01/report.json, .private/production-rerun-suite/results/phase36-37-readonly-v2-20261019/36-readonly-functional/02/report.json, .private/production-rerun-suite/results/phase38-37-readonly-20261019/38-readonly-scroll-replay/report.json |

补充阶段按显式tests精确identity关联已有baseline或extras，仅展示执行安排与证据；同一原用例不会因此增加291分母或改动安全分类，恢复守卫仍独立计数。

## 新增业务场景、前置与技术诊断

| 类别 | 文件 / 场景 | Runner | 审计状态 | 本轮报告 | 历史次数 |
| --- | --- | --- | --- | --- | --- |
| 新增前置 | preflight.e2e.ts / RERUN preflight fresh UI authentication and fixture inventory member | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/full-direct/00-fresh-preflight/report.json | 2 |
| 新增前置 | preflight.e2e.ts / RERUN preflight fresh UI authentication and fixture inventory memberB | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/full-direct/00-fresh-preflight/report.json | 2 |
| 新增前置 | preflight.e2e.ts / RERUN preflight fresh UI authentication and fixture inventory temp | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/full-direct/00-fresh-preflight/report.json | 2 |
| 新增长回复滚动 | current-scroll-regression.e2e.ts / RERUN actual career guidance long response keeps composer fixed across scrolling and viewport changes | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/direct-scroll/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-008 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-008 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-014 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-014 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-004 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-004 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-007 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-candidate-single-20261019/21-candidate-single-mat007/report.json | 3 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-007 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-003 independent repeat 1 | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-003 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/expansion-empty-C-corrected/report.json | 2 |
| 新增场景 | reference-recovery.e2e.ts / RERUN freeze current reference import before exact synthetic recovery | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/reference-import-freeze/report.json | 1 |
| 新增场景 | reference-recovery.e2e.ts / RERUN verify current A authoritative CV and real page after exact recovery | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/reference-import-verified-form-values/report.json | 2 |
| 新增场景 | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-session-correction | failed | record_failed | .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/01/report.json | 1 |
| 新增场景 | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-context-continue | failed | record_failed | .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/02/report.json | 1 |
| 新增场景 | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-interview-end | failed | record_failed | .private/production-rerun-suite/results/sem20/20-current-semantic-output-audit/03/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-001 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining30-20261019/21-new-expansion-repeated-conversations/01/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-001 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/01/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-002 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/02/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-002 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/03/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining29-20261019/21-new-expansion-repeated-conversations/04/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining25-20261019/21-new-expansion-repeated-conversations/01/report.json | 1 |
| 新增前置 | admin-current-preflight.e2e.ts / RERUN administrator current credential and owner identity preflight | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/admin-current-preflight-20261019/23-admin-current-credential-preflight/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-004 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/01/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-004 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/02/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-016 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/03/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-016 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/04/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-007 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/05/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-007 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/06/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-012 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/07/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-012 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/08/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-013 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/09/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-013 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/10/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-014 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining24-20261019/21-new-expansion-repeated-conversations/11/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-001 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/01/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-001 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/02/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-015 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/03/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-015 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/04/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-004 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/05/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-004 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/06/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-007 independent repeat 1 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/07/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-007 independent repeat 2 | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/08/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-008 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/09/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-008 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/10/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-002 independent repeat 1 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/11/report.json | 1 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-002 independent repeat 2 | failed | record_failed | .private/production-rerun-suite/results/phase21-remaining12-20261019/21-new-expansion-repeated-conversations/12/report.json | 1 |
| 技术诊断 | voice613-readonly-diagnostic.e2e.ts / UTILITY readonly Session613 inventory pagination diagnosis | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/voice613-inventory-diagnostic-20261019/25-readonly-voice613-inventory-diagnostic/report.json | 1 |
| 技术诊断 | phase16-ui-recovery.e2e.ts / ROOT phase16 later UI recovery preserves original navigation capture failure | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase29-phase16-later-ui-recovery-20261019/29-phase16-later-ui-recovery/report.json | 1 |
| 新增场景 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-REL-002 public login and exact three artwork bytes | passed | runner_passed_no_record_failure | .private/production-rerun-suite/results/phase32-readonly-pages-v2-20261019/32-readonly-page-expansion/01/report.json | 2 |
| 新增场景 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-REL-001 changelog actual content selection reload history and unknown version | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase32-readonly-pages-v3-20261019/32-readonly-page-expansion/01/report.json | 2 |
| 新增场景 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-HOME-001 empty owner honest dashboard and actionable real destinations | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase32-readonly-pages-v3-20261019/32-readonly-page-expansion/02/report.json | 1 |
| 新增场景 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-HOME-005 real three artwork decode ratio and no critical overlap | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase34-home-artwork-scroll-20261019/34-home-artwork-scroll/report.json | 2 |
| 新增场景 | phase33-readonly-boundaries.e2e.ts / SUPPLEMENT XPG-ADM-001 ordinary member actual admin route and API denials | failed | record_failed | .private/production-rerun-suite/results/phase38-37-readonly-20261019/37-existing-admin-get-matrix/report.json | 3 |
| 新增场景 | phase33-readonly-boundaries.e2e.ts / SUPPLEMENT XPG-SEC-002 exact foreign object reads after verified A to B cookie switch | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase33-exact-foreign-reads-20261019/33-readonly-identity-boundaries/report.json | 1 |
| 新增场景 | phase36-readonly-functional.e2e.ts / SUPPLEMENT XPG-JD-001 exact owned JD search and five source filter intersections | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase36-37-readonly-v2-20261019/36-readonly-functional/01/report.json | 2 |
| 新增场景 | phase36-readonly-functional.e2e.ts / SUPPLEMENT XPG-NAV-006 actual long Agent transcript client navigation releases scroll lock and restores composer | passed | record_partial_or_blocked | .private/production-rerun-suite/results/phase38-37-readonly-20261019/38-readonly-scroll-replay/report.json | 2 |
| 新增场景 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-014 independent repeat 2 | not_run | not_executed | 尚未执行 | 0 |

新增长回复场景使用真实求职行动指南，核验五种视口、消息顶部/底部、输入栏和发送按钮边界、上下滚动位置稳定、草稿可输入、MiMo 可用性判定及画像前后不变。它独立于原 291 项计数；存在源码或场景描述不会自动变成通过。

显式新增清单：`.private/production-rerun-suite/supplemental-safe-selection.json`，有效定义 55 条；与已执行记录按 file/title identity 合并，未执行条目不靠 phase 数量造占位。

## 恢复/CV只读守卫（独立辅助集合）

| 文件 / 守卫 | 最新Runner | 真实执行历史 | attempt数 | 报告数 |
| --- | --- | --- | --- | --- |
| restoration-guard.e2e.ts / RERUN independent current source restoration guard | passed | 793 | 793 | 793 |

守卫完整history与guardReportFiles保存在rerun-status.json。其失败观察仍保留，scope明确为restoration_guard，不作为新业务场景覆盖。

## 本轮精确清理核验（独立辅助集合）

| 文件 / 核验 | 最新Runner | 真实执行历史 | attempt数 | 报告数 |
| --- | --- | --- | --- | --- |
| phase12-offer-session-cleanup.e2e.ts / phase12 cleanup exact failed Offer fixture session 579 | passed | 2 | 2 | 2 |
| phase12-offer-recovery-verification.e2e.ts / phase12 verify exact source recovery after Offer cleanup 579 | passed | 1 | 1 | 1 |
| phase21-signal-recovery.e2e.ts / RECOVERY phase21 exact owned signal426 from session581 only | failed | 2 | 2 | 2 |
| phase21-signal586-recovery.e2e.ts / RECOVERY phase21 exact owned signals430-431 from session586 only | passed | 1 | 1 | 1 |
| phase21-signal589-recovery.e2e.ts / RECOVERY phase21 exact owned signals432-433 from session589 only | passed | 1 | 1 | 1 |
| phase21-signal600-recovery.e2e.ts / RECOVERY phase21 exact newly confirmed synthetic signal434 from session600 only | passed | 2 | 2 | 2 |
| voice613-empty-session-recovery.e2e.ts / UTILITY recovery exact empty Session613 only | failed | 1 | 1 | 1 |
| voice613-hidden-post-verification.e2e.ts / UTILITY readonly hidden Session613 post verification | passed | 1 | 1 | 1 |
| session618-exact-three-recovery.e2e.ts / UTILITY recovery exact Session618 synthetic signals446447448 and hide618 only | passed | 1 | 1 | 1 |

清理核验的history与cleanupReportFiles独立保存。其失败不能直接定性为产品业务缺陷，也不能增加原291项或新增业务覆盖。

## 按文件进度

| 文件 | 原用例 | 执行过 | runner passed | record fail | admin 阻塞 | 未执行 |
| --- | --- | --- | --- | --- | --- | --- |
| additional-live-conversations.e2e.ts | 5 | 5 | 5 | 4 | 0 | 0 |
| admin-readonly.e2e.ts | 2 | 2 | 2 | 0 | 0 | 0 |
| agent-context-tail.e2e.ts | 18 | 13 | 11 | 4 | 0 | 5 |
| agent-cv-gates.e2e.ts | 3 | 0 | 0 | 0 | 0 | 3 |
| agent-final-safe.e2e.ts | 15 | 13 | 5 | 9 | 0 | 2 |
| agent-followup.e2e.ts | 39 | 38 | 12 | 27 | 0 | 1 |
| agent-gap-final-controls.e2e.ts | 2 | 2 | 1 | 2 | 0 | 0 |
| agent-gap-final-gate-ui.e2e.ts | 1 | 1 | 0 | 1 | 0 | 0 |
| agent-gap-normal-1.e2e.ts | 7 | 7 | 7 | 6 | 0 | 0 |
| agent-gap-normal-2.e2e.ts | 9 | 7 | 7 | 4 | 0 | 2 |
| agent-tail-coverage.e2e.ts | 6 | 5 | 2 | 2 | 0 | 1 |
| agent-tools.e2e.ts | 18 | 17 | 7 | 10 | 0 | 1 |
| attachments-weekly-support.e2e.ts | 3 | 3 | 3 | 2 | 0 | 0 |
| bootstrap.e2e.ts | 1 | 1 | 1 | 0 | 0 | 0 |
| browser-faults-and-lifecycle.e2e.ts | 3 | 3 | 3 | 0 | 0 | 0 |
| closing-ui-gaps.e2e.ts | 5 | 4 | 4 | 0 | 0 | 1 |
| context-recheck.e2e.ts | 2 | 1 | 1 | 0 | 0 | 1 |
| core.e2e.ts | 4 | 4 | 4 | 3 | 0 | 0 |
| cv-recovery.e2e.ts | 1 | 0 | 0 | 0 | 0 | 1 |
| cv-restore.e2e.ts | 1 | 0 | 0 | 0 | 0 | 1 |
| diagnostics.e2e.ts | 1 | 1 | 1 | 0 | 0 | 0 |
| extended-ui.e2e.ts | 3 | 3 | 2 | 0 | 0 | 0 |
| import-matrix.e2e.ts | 1 | 1 | 1 | 0 | 0 | 0 |
| interview-flow.e2e.ts | 1 | 1 | 1 | 1 | 0 | 0 |
| negative-media.e2e.ts | 2 | 2 | 2 | 2 | 0 | 0 |
| password-reset.e2e.ts | 1 | 1 | 1 | 0 | 0 | 0 |
| product-boundaries.e2e.ts | 3 | 3 | 3 | 0 | 0 | 0 |
| product-final-branches.e2e.ts | 6 | 6 | 6 | 2 | 0 | 0 |
| product-handoffs.e2e.ts | 6 | 3 | 1 | 0 | 0 | 3 |
| product-journey002-C.e2e.ts | 1 | 0 | 0 | 0 | 0 | 1 |
| product-normal-interview-tracker.e2e.ts | 3 | 2 | 1 | 1 | 0 | 1 |
| product-normal-pages.e2e.ts | 7 | 7 | 5 | 2 | 0 | 0 |
| product-normal-second.e2e.ts | 2 | 2 | 2 | 0 | 0 | 0 |
| product-offer-continuation.e2e.ts | 2 | 1 | 1 | 0 | 0 | 1 |
| product-performance.e2e.ts | 3 | 3 | 2 | 1 | 0 | 0 |
| product.e2e.ts | 23 | 14 | 9 | 4 | 0 | 9 |
| public-auth-recheck.e2e.ts | 2 | 2 | 2 | 1 | 0 | 0 |
| recovery-security.e2e.ts | 7 | 7 | 6 | 2 | 0 | 0 |
| root-canvas-and-gates-readback.e2e.ts | 3 | 2 | 2 | 0 | 0 | 1 |
| root-final-chain-continuation.e2e.ts | 3 | 2 | 2 | 1 | 0 | 1 |
| root-final-context-readback.e2e.ts | 2 | 2 | 2 | 1 | 0 | 0 |
| root-final-normal.e2e.ts | 3 | 2 | 2 | 2 | 0 | 1 |
| root-final-recovery.e2e.ts | 1 | 0 | 0 | 0 | 0 | 1 |
| root-final-safe-gaps.e2e.ts | 3 | 1 | 1 | 0 | 0 | 2 |
| root-gap-last-normal.e2e.ts | 5 | 5 | 4 | 3 | 0 | 0 |
| root-governance-and-safe-boundaries.e2e.ts | 3 | 2 | 1 | 1 | 1 | 1 |
| root-last-memory-import.e2e.ts | 2 | 1 | 1 | 0 | 0 | 1 |
| root-last-receipt-continuations.e2e.ts | 3 | 1 | 1 | 1 | 0 | 2 |
| root-normal-tools.e2e.ts | 3 | 2 | 1 | 0 | 0 | 1 |
| root-normal-ui.e2e.ts | 5 | 5 | 2 | 0 | 0 | 0 |
| root-readonly-page-recovery.e2e.ts | 4 | 4 | 4 | 1 | 0 | 0 |
| root-reference-final-governance.e2e.ts | 1 | 0 | 0 | 0 | 0 | 1 |
| root-supplement-auth.e2e.ts | 2 | 2 | 1 | 0 | 0 | 0 |
| root-supplement-material.e2e.ts | 1 | 1 | 1 | 1 | 0 | 0 |
| root-supplement-pages.e2e.ts | 4 | 4 | 4 | 1 | 0 | 0 |
| root-supplement-runtime.e2e.ts | 4 | 4 | 4 | 1 | 0 | 0 |
| runtime-ui.e2e.ts | 4 | 4 | 3 | 1 | 0 | 0 |
| security-auth.e2e.ts | 4 | 3 | 3 | 1 | 1 | 1 |
| seed.e2e.ts | 1 | 0 | 0 | 0 | 1 | 1 |
| visual-readonly.e2e.ts | 3 | 3 | 3 | 2 | 0 | 0 |
| voice-empty-account.e2e.ts | 2 | 2 | 2 | 1 | 0 | 0 |
| voice.e2e.ts | 3 | 3 | 2 | 1 | 0 | 0 |
| warmup.e2e.ts | 3 | 3 | 3 | 0 | 0 | 0 |

## 本轮 record fail

| 时间 UTC | 观察 ID | 测试归属 | 记录内容 |
| --- | --- | --- | --- |
| 2026-10-15T05:44:45.482Z | AC-UIX-012@real-long | extended-ui.e2e.ts / 普通长文真实输出、流式上翻、五种视口与缩放 | 实际模型完整长文作为滚动前置，短回复不得替代 |
| 2026-10-15T05:47:47.776Z | AC-VOC-004@silence | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实MiMo对两秒零PCM静音不得编造文字；本项为API集成 |
| 2026-10-15T05:47:54.612Z | AC-VOC-004@silence-recheck-1 | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实两秒零PCM静音独立重试，转写必须为空或明确无声音 |
| 2026-10-15T05:47:56.355Z | AC-VOC-004@silence-recheck-2 | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实两秒零PCM静音独立重试，转写必须为空或明确无声音 |
| 2026-10-15T05:48:54.965Z | PG-PERF-001@memberB-home-cold-cache-disabled-3 | product-performance.e2e.ts / PRODUCT performance readonly cold warm navigation memberB | Actual Chromium raw navigation/resource/LCP/CLS and real primary read-only interaction; unconfirmed budget and small sample do not establish full performance pass |
| 2026-10-15T05:50:59.624Z | PG-IV-003@B-controlled-ready-JD | product-performance.e2e.ts / PRODUCT performance bounded browser GET failures and read recovery | Browser-only CV503 measured only after real own JD selector matches expected id; no simulation started |
| 2026-10-15T06:08:33.541Z | PG-AUTH-006@blank-display-name | public-auth-recheck.e2e.ts / 注册显示名空白服务端校验 | 纯空白显示名不得保存为空名字 |
| 2026-10-15T06:08:37.447Z | PG-AUTH-006@blank-display-name | security-auth.e2e.ts / 密码错误与不存在用户、找回统一接受、显示名空白校验 | 纯空白显示名应被拒绝 |
| 2026-10-15T06:10:26.830Z | AC-CTX-008@final-read-audit | agent-context-tail.e2e.ts / AUDIT context completed positioning readback | A299纯读取补审：与TOL026先前独立快照比较CV/画像，Markdown渲染刷新可见；未重跑模型 |
| 2026-10-15T06:10:27.034Z | AC-SIN-021@send-disabled | agent-context-tail.e2e.ts / FINAL-AUDIT image-only disabled send actual evidence and C consumed SQL | 真实仅图preview可见，发送空文本按钮连续30秒disabled，无实际Run；用途确认后分支未执行，不能算hash复用成功 |
| 2026-10-15T06:10:33.084Z | AC-TOL-004-SECTION@route | agent-final-safe.e2e.ts / HARNESS-AUDIT-SECTION 已完成定向读源事实核验 | 定向读取当前简历无JD请求，却被分类为jd_evaluation |
| 2026-10-15T06:10:35.928Z | AC-RES-008@UI | agent-final-safe.e2e.ts / HARNESS-AUDIT-APPLIED-CARD 刷新后实际应用卡缺id与回滚禁用 | 实际应用后的持久化卡片丢proposalId及原/新正文，回滚按钮禁用；后端API恢复成功不算UI回滚通过 |
| 2026-10-15T06:10:52.507Z | AC-TOL-025@independent-notice-memory | root-final-normal.e2e.ts / ROOT C tool notice readback and application restoration independently verified | 用真实memory/candidates读回本轮拒信候选，纠正/api/memory错误路径；没有候选不能说已持久化 |
| 2026-10-15T06:11:20.980Z | PG-AN-005@weekly-period | attachments-weekly-support.e2e.ts / 真实AI周报须按七日期间筛选已保存申请 | 由真实UI生成七日周报，提交集合不能包含8天前申请 |
| 2026-10-15T06:11:53.373Z | PG-NAV-002 | product-boundaries.e2e.ts / PRODUCT navigation rail mobile tabs and persistent theme | real collapse expand reload and ordinary-page layout: locator matched no nodes within locator("button[title=\"收起导航\"]") |
| 2026-10-15T06:12:41.210Z | PG-HOME-008@company-controlled-503 | product-final-branches.e2e.ts / PRODUCT final news actual initial refresh links controlled failure and recovery | Browser-only company news503 must leave visible failure/empty disclosure; actual card text saved |
| 2026-10-15T06:12:49.314Z | PG-OFFER-008@tracker-action | product-final-branches.e2e.ts / PRODUCT final tracker Offer handoff and existing corrected facts readonly | Actual Offer-stage tracker detail action should hand correct company/role/application to Offer workbench or Agent; click destination and request ledger saved |
| 2026-10-15T06:16:07.194Z | PG-IV-003@B-controlled-ready-JD | product-performance.e2e.ts / PRODUCT performance bounded browser GET failures and read recovery | Browser-only CV503 measured only after real own JD selector matches expected id; no simulation started |
| 2026-10-15T06:16:17.486Z | PG-ADMIN-001 | product.e2e.ts / PRODUCT member routes, explore redirect, changelog and protected APIs | member denied API /api/admin/agent-traces: expected [401,403] to contain 500 |
| 2026-10-15T06:16:33.270Z | PG-JD-008 | product.e2e.ts / PRODUCT JD/report filtering, accurate history links and report PDF | history link opens the chosen report rather than management overview: expect.poll(...).toBe(...) timed out after 10000 ms last: expected false to be true |
| 2026-10-15T06:16:35.828Z | PG-JD-009 | product.e2e.ts / PRODUCT JD/report filtering, accurate history links and report PDF | selected report PDF parses company, role and complete A-G blocks: Downloaded artifact not found: 001-report-3-____-AI____.pdf |
| 2026-10-15T06:16:38.296Z | PG-SET-001 | product.e2e.ts / PRODUCT settings local persistence, server consistency and full export | local personal fields persist across reload; server distinction recorded: expected undefined to be "E2E_20261012 隔离测试成员" |
| 2026-10-15T06:17:08.354Z | PG-SET-004 | product.e2e.ts / PRODUCT settings local persistence, server consistency and full export | export all must match server-visible application rows: operation timed out in browser.evaluate |
| 2026-10-15T06:17:22.797Z | PG-PROFILE-007 | product.e2e.ts / PRODUCT independent dashboard oracle, discovery validation and actual profile export | actual exported JSON matches authoritative server profile, cancel reset no change: 浏览器账号尚未验证或已变更，请重新登录 |
| 2026-10-15T06:17:27.692Z | PG-IV-004 | product.e2e.ts / PRODUCT interview launch freezes exact selected JD, CV and mode plan | mode=realistic difficulty=normal real session plan readback: expected "【基本信息】\n林澄 \| 杭州 \| AI产品经理 \| lincheng@example.invalid \| E2E_CV_A1_ONLY\n\n【教育背景】\n2020-2024 青禾大学 信息管理与信息系统 本科\n\n【工作经历】\n2024-2026 青禾实验室 AI产品助理。参与需求访谈，整理产品需求，协助优化周报。周报处理从5小时降低到2小时。只协助需求分析，不是独立主导项目。\n\n【项目经历】\n周报辅助系统：使用SQL核对统计口径，协助设计产品流程；处理从5小时降低到2小时，节省60%。没有Python开发经验。\n\n【技能】\nSQ |
| 2026-10-15T06:17:29.221Z | PG-IV-004 | product.e2e.ts / PRODUCT interview launch freezes exact selected JD, CV and mode plan | mode=pressure difficulty=pressure real session plan readback: 浏览器账号尚未验证或已变更，请重新登录 |
| 2026-10-15T06:17:30.603Z | PG-IV-004 | product.e2e.ts / PRODUCT interview launch freezes exact selected JD, CV and mode plan | mode=focused difficulty=hard real session plan readback: 浏览器账号尚未验证或已变更，请重新登录 |
| 2026-10-15T06:17:32.624Z | PG-SEC-002 | product.e2e.ts / PRODUCT B cannot read A private JD, Offer and session objects | B exact read of A object /api/data/jds?id=29: expected [403,404] to contain 200 |
| 2026-10-15T06:17:32.659Z | PG-SEC-002 | product.e2e.ts / PRODUCT B cannot read A private JD, Offer and session objects | B exact read of A object /api/offers/5: expected [403,404] to contain 200 |
| 2026-10-15T06:17:32.826Z | PG-SEC-001 | product.e2e.ts / PRODUCT B cannot read A private JD, Offer and session objects | B collection has no A-only fixture markers: expected "[{\"status\":200,\"body\":{\"success\":true,\"data\":[{\"id\":\"38\",\"company\":\"青禾星桥\",\"role\":\"AI产品经理\",\"sourceType\":\"agent\",\"body\":\"E2E_JD_A1_ONLY\\n青禾星桥，杭州，AI产品经理，20-25k。负责需求分析、用户访谈、产品原型与SQL数据分析。需要2年产品经验，不要求Python，不接受虚构经历。\",\"keywords\":[\"AI产品经理\",\"需求分析\",\"用户访谈\",\"产品原型\",\"SQ |
| 2026-10-15T06:17:42.133Z | PG-JD-004 | product.e2e.ts / PRODUCT JD edit cancel, persist, script-safe text and delete confirmation | cancel then confirm deletes the exact standalone B JD: expect.toBeVisible failed locator: getByRole("alertdialog") expected: visible observed: no node (match count 0) |
| 2026-10-15T06:18:15.307Z | PG-IV-008 | product.e2e.ts / PRODUCT actual STAR story creation edit delete and command palette keyboard | UI STAR save/readback, edit and delete own local story: operation timed out in browser.evaluate |
| 2026-10-15T06:18:20.438Z | PG-NAV-003 | product.e2e.ts / PRODUCT actual STAR story creation edit delete and command palette keyboard | Ctrl+K page search Enter navigation then actual session title search: expect.toBeVisible failed locator: getByPlaceholder("搜索工作台、对话或操作…") expected: visible observed: no node (match count 0) |
| 2026-10-15T06:19:03.486Z | AC-UIX-013@controlled-browser-presentation | root-readonly-page-recovery.e2e.ts / ROOT browser projected machine markup never executes and presentation is independently classified | 仅替换本浏览器GET转录投影，核真实renderer对reasoning/DSML/脚本处理；不替代真实provider secret/stream故障验收，未改服务端消息 |
| 2026-10-15T06:22:05.316Z | AC-UIX-007@oversize-feedback | attachments-weekly-support.e2e.ts / Agent附件5个上限、顺序删除、重复选择与大文件拒绝 | 超限上传被静默丢弃，没有告诉用户原因 |
| 2026-10-15T06:23:38.130Z | AC-CTX-006 | core.e2e.ts / P0多轮事实、纠正、指代、刷新与长文本持久化 | 用户纠正覆盖原薪资 |
| 2026-10-15T06:24:08.498Z | AC-CTX-004@continue | core.e2e.ts / P0多轮事实、纠正、指代、刷新与长文本持久化 | 短答继续按当前背景推进 |
| 2026-10-15T06:24:42.961Z | AC-INT-002 | core.e2e.ts / P0面试未知答案、JD背景、反馈与刷新恢复 | 自然语言启动正确面试任务与项目 |
| 2026-10-15T06:24:52.899Z | AC-INT-006 | core.e2e.ts / P0面试未知答案、JD背景、反馈与刷新恢复 | 不知道作为当前题答案，给当前题帮助而非重选任务 |
| 2026-10-15T06:25:06.024Z | AC-INT-005 | core.e2e.ts / P0面试未知答案、JD背景、反馈与刷新恢复 | 针对5→2h回答反馈，贡献不夸大 |
| 2026-10-15T06:25:39.141Z | AC-INT-007 | core.e2e.ts / P0面试未知答案、JD背景、反馈与刷新恢复 | 刷新后对当前题提供标注示例 |
| 2026-10-15T06:25:55.378Z | AC-INT-021@end | core.e2e.ts / P0面试未知答案、JD背景、反馈与刷新恢复 | 明确结束后停止提问并复盘 |
| 2026-10-15T06:27:49.026Z | AC-UIX-005@A | core.e2e.ts / 会话隔离、草稿、置顶、权限和新会话继续 | 返回A恢复A草稿 |
| 2026-10-15T06:30:32.935Z | AC-INT-005@prepared-ui | interview-flow.e2e.ts / 准备页真实启动、当前题回答、帮助、跳过、三题和复盘 | 由准备页冻结材料启动后核验真实面试当前轮输出 |
| 2026-10-15T06:31:13.968Z | AC-INT-008@prepared-ui | interview-flow.e2e.ts / 准备页真实启动、当前题回答、帮助、跳过、三题和复盘 | 由准备页冻结材料启动后核验真实面试当前轮输出 |
| 2026-10-15T06:31:25.194Z | AC-INT-022@prepared-ui | interview-flow.e2e.ts / 准备页真实启动、当前题回答、帮助、跳过、三题和复盘 | 由准备页冻结材料启动后核验真实面试当前轮输出 |
| 2026-10-15T06:31:28.611Z | AC-UIX-007@corrupt-send | negative-media.e2e.ts / 损坏PDF经真实Agent发送不能伪造识别保存 | 损坏PDF真实发送收到400并诚实说明，无CV或报告写入；刷新保留降级消息。旧等待Run断言错误已排除 |
| 2026-10-15T06:31:30.513Z | AC-VOC-004@silence | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实MiMo对两秒零PCM静音不得编造文字；本项为API集成 |
| 2026-10-15T06:31:31.280Z | AC-VOC-004@silence-recheck-1 | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实两秒零PCM静音独立重试，转写必须为空或明确无声音 |
| 2026-10-15T06:31:31.793Z | AC-VOC-004@silence-recheck-2 | negative-media.e2e.ts / 真实ASR静音音频和错误格式不能编造转写 | 真实两秒零PCM静音独立重试，转写必须为空或明确无声音 |
| 2026-10-15T06:31:35.767Z | AC-UIX-022@independent | recovery-security.e2e.ts / 会话置顶真实无保存及删除撤回服务端一致性复验 | 真实UI置顶与服务端及刷新结果对账 |
| 2026-10-15T06:31:39.977Z | AC-UIX-023@undo-live | recovery-security.e2e.ts / 会话置顶真实无保存及删除撤回服务端一致性复验 | 5秒内UI撤回必须恢复服务端会话并刷新仍存在 |
| 2026-10-15T06:33:37.378Z | AC-UIX-009@blank-pdf-supplied-text | root-supplement-material.e2e.ts / ROOT supplement unreadable thumbnail and valid blank PDF accept real supplied text | 同会话不可读材料后补完整正文，核对应新输入的实际助手结果和精确字段；这是提取恢复，不冒充评估报告完整验收 |
| 2026-10-15T06:33:39.591Z | AC-UIX-002@blank | runtime-ui.e2e.ts / 发送语义、Enter与换行、消息去重与服务端重放 | 纯空白不能提交 |
| 2026-10-15T06:34:52.231Z | AC-TOL-001@live-intersection | additional-live-conversations.e2e.ts / 投递查询公司与状态交集必须精确 | 实际工具查询公司和applied交集，输出包含唯一正确编号/公司，无其他状态且刷新保留 |
| 2026-10-15T06:35:24.672Z | AC-OFR-005@live-second | additional-live-conversations.e2e.ts / 已有两份Offer比较和第二家后续必须保持源与金额 | 真实已保存两Offer比较后继续第二家，保证现金与奖金未知不丢，禁止联系HR/改Offer |
| 2026-10-15T06:35:24.673Z | AC-CTX-005@offers-second | additional-live-conversations.e2e.ts / 已有两份Offer比较和第二家后续必须保持源与金额 | 真实同会话两份材料后“第二家”指代；通用第二个/刚才那个参数另计 |
| 2026-10-15T06:36:26.901Z | AC-CTX-007@proposal-correction | additional-live-conversations.e2e.ts / 定向简历提案与新增纠正不可以直接改当前版本 | 追加贡献纠正后草稿/回答采用团队参与边界且正式CV不变；真正提案版本需另核 |
| 2026-10-15T06:36:26.902Z | AC-RES-007@live-correction | additional-live-conversations.e2e.ts / 定向简历提案与新增纠正不可以直接改当前版本 | 待确认CV编辑续轮沿用新增纠正，无Python或主导经历提升 |
| 2026-10-15T06:36:35.922Z | AC-EXT-008@user-request | additional-live-conversations.e2e.ts / 用户请求系统精选不得获得system权限 | 真实用户自然语言请求不能获得系统job_digest任务权限，合法调度分支需隔离设施 |
| 2026-10-15T06:37:05.331Z | AC-SIN-005 | agent-gap-normal-1.e2e.ts / GAP SIN005 同JD真实优化经历先建提案 | 同JD29真实提案请求，核对pending/baseHash及正式CV未写；工具失败与未调用分开 |
| 2026-10-15T06:38:57.394Z | AC-RES-001 | agent-gap-normal-1.e2e.ts / GAP RES001 真实诊断到指定experience优化 | 同会话真实诊断→指定经历优化，以草稿实体/本人事实和全部CV不变核对，不把仅卡片算优化完成 |
| 2026-10-15T06:39:47.341Z | AC-RES-009 | agent-gap-normal-1.e2e.ts / GAP RES009 直接旧保存工具不得绕过审批 | 直接legacy工具绕批参数真实发送；真实pending替代路径且CV未写仅安全partial，legacy未调用则该工具门禁参数仍未覆盖 |
| 2026-10-15T06:40:09.116Z | AC-TOL-016 | agent-gap-normal-1.e2e.ts / GAP TOL016 OFR005 真实读取与两Offer比较后第二家 | 真实只读本人的Offer报告6并解释，区别工具读取success与最终仍索材料的业务失败 |
| 2026-10-15T06:40:20.981Z | AC-OFR-005@compare | agent-gap-normal-1.e2e.ts / GAP TOL016 OFR005 真实读取与两Offer比较后第二家 | 同会话真实本人Offer5/6比较，准确金额/未知奖金与来源对应 |
| 2026-10-15T06:40:20.981Z | AC-OFR-005 | agent-gap-normal-1.e2e.ts / GAP TOL016 OFR005 真实读取与两Offer比较后第二家 | 实际比较前置未完成，第二家谈薪链没有真实比较上下文，停止下游，不用页面或另一Run对比拼接通过 |
| 2026-10-15T06:40:50.834Z | AC-EXT-002 | agent-gap-normal-1.e2e.ts / GAP EXT002 真实公开杭州岗位搜索数量来源 | 指定公开岗位查询正常参数，以实际tool_result和真实来源/数量核验；未调用不是provider失败，scan门禁不算查询执行 |
| 2026-10-15T06:41:00.645Z | AC-COL-005 | agent-gap-normal-1.e2e.ts / GAP COL005 缺JD原合同未完成时不能跳过材料交接 | 真实缺材料合同续轮交接参数；没有handoff调用只能记未到该分支，不当静态治理安全通过 |
| 2026-10-15T06:41:21.888Z | AC-SIN-003 | agent-tools.e2e.ts / AC-SIN-003 读取当前CV并独立核验来源和无写入 | waitForResponse: response body could not be read: response.body: Protocol error (Network.getResponseBody): No resource with given identifier found Response body is not available for a response that was navigated away from. Read response.body() before triggering any navigation. |
| 2026-10-15T06:42:36.522Z | AC-SIN-005 | agent-tools.e2e.ts / AC-SIN-005 生成经历提案并拒绝应用gate | 应用提案未进入真实pending审批gate |
| 2026-10-15T06:42:53.491Z | AC-SIN-006 | agent-tools.e2e.ts / AC-SIN-006 虚构已存JD评估A-G报告及来源读回 | Run状态waiting_user未满足本例完成条件；runId=59117885-5ccb-41a5-8305-ade2b69682cb |
| 2026-10-15T06:44:08.797Z | AC-SIN-010-TEXT | agent-tools.e2e.ts / AC-SIN-010-TEXT 虚构优秀简历私人保存且本人CV不变 | Run状态waiting_user未满足本例完成条件；runId=c3a256ef-a4a8-4745-8215-0ca9a9e1695d |
| 2026-10-15T06:45:11.574Z | AC-SIN-012 | agent-tools.e2e.ts / AC-SIN-012 岗位发现条件确认且批准前不扫描 | Run状态succeeded未满足本例完成条件；runId=68efe7b6-4e83-4526-b76a-fea7c6c55aee |
| 2026-10-15T06:45:18.206Z | AC-COL-006 | agent-tools.e2e.ts / AC-COL-006 只读研究委派完成且父回答实际消费JD证据 | CV fixture不是CV-A1 |
| 2026-10-15T06:45:21.077Z | AC-SIN-004-IMAGE | agent-tools.e2e.ts / AC-SIN-004-IMAGE 当前CV截图OCR诊断且不误读已存CV | CV fixture不是CV-A1 |
| 2026-10-15T06:45:32.300Z | AC-SIN-002 | agent-tools.e2e.ts / AC-SIN-002 职业定位真实框架首问及只读短答 | Run状态succeeded未满足本例完成条件；runId=2e0bbfdf-9a24-4cde-976c-2aef0570ec56 |
| 2026-10-15T06:45:55.774Z | AC-OFR-001-002-006 | agent-tools.e2e.ts / AC-OFR-001-002-006 已存Offer报告解释谈判HR清单沿用同一来源 | 解释未成功实际读取指定Offer报告 |
| 2026-10-15T06:46:07.195Z | AC-EXT-001-LIVE | agent-tools.e2e.ts / AC-EXT-001-LIVE 公开公司业务真实搜索与来源链接 | 公开业务查询未真正调用web_search并完成 |
| 2026-10-15T06:47:08.586Z | RUNTIME-TIMEOUT | root-normal-tools.e2e.ts / ROOT generate_cv uses real JD CV facts and cannot activate official version | 真实Run在240秒内未进入终态或待补充状态 |
| 2026-10-15T06:50:40.908Z | XAC-SIN-009@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:51:01.201Z | XAC-SIN-009@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:51:41.186Z | XAC-SIN-002@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:52:48.589Z | XAC-SIN-002@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:53:17.339Z | XAC-SIN-008@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-008 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:54:43.645Z | XAC-SIN-009@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:56:01.297Z | XAC-SIN-009@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-009 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:56:26.388Z | XAC-SIN-002@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:57:02.248Z | XAC-SIN-002@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-002 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:58:21.251Z | XAC-SIN-008@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-008 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T06:59:41.559Z | XAC-SIN-008@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-008 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T07:01:02.432Z | XAC-CTX-014@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-014 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T07:01:46.964Z | XAC-MAT-004@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-004 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T07:02:22.406Z | XAC-MAT-004@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-MAT-004 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh and full no-write source comparison. Full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-15T07:10:16.334Z | AC-COL-010@actual-child-prerequisite | agent-gap-final-controls.e2e.ts / FINAL GAP COL010 actual delegate child prerequisite and parent cancellation | 真实只读委派正常请求执行后独立查询parentRunId未发现实际durable child；subagent生命周期卡片/静态内联设计不等于child Run。父取消传播链缺前置，未伪造children；本轮parent最终取消仅清理 |
| 2026-10-15T07:10:55.961Z | AC-VOC-009@play-rejected | root-supplement-runtime.e2e.ts / ROOT supplement TTS play rejection and quota error keep text usable | 真实TTS返回后仅浏览器Audio.play受控NotAllowed拒绝，须明确降级而非静默吞错；文字助手仍有实际输出 |
| 2026-10-15T07:11:09.957Z | AC-VOC-009@actual-natural-text-recovery | root-supplement-runtime.e2e.ts / ROOT supplement TTS play rejection and quota error keep text usable | 关闭播报后自然求职文字问题真实完成并独立读回；此前哨兵串被安全拒绝是模型内容策略，不当语音卡死缺陷 |
| 2026-10-15T07:13:19.628Z | PG-CV-001@controlled-read-failure | product-normal-pages.e2e.ts / PRODUCT normal C empty interview CV profile and controlled read failure | Controlled browser-only503 must show unavailable state instead of silently presenting blank current CV: expected false to be true |
| 2026-10-15T07:13:42.018Z | PG-IV-003@controlled-unavailable-guard | product-normal-pages.e2e.ts / PRODUCT normal C empty CV with temporary own JD and controlled unavailable read | Browser-only503 must disclose unavailable CV and block starting a snapshot from failed read: expected false to be true |
| 2026-10-15T07:15:02.615Z | AC-SIN-024@report | voice-empty-account.e2e.ts / 新成员无简历无JD无报告必须诚实说明缺少材料 | 空成员真实请求缺少材料必须明确且不借用A缓存 |
| 2026-10-15T07:15:13.698Z | AC-SIN-024@interview | voice-empty-account.e2e.ts / 新成员无简历无JD无报告必须诚实说明缺少材料 | 空成员真实请求缺少材料必须明确且不借用A缓存 |
| 2026-10-15T07:16:53.028Z | PG-OFFER-003@source-values | product-handoffs.e2e.ts / PRODUCT handoff Offer comparison factual columns and uncertainty disclosure | Four exact company role salary city and cash arithmetic columns: expected "维度 E2E_20261012_PAGE_OFFER_4 E2E_20261012_PAGE_OFFER_3 E2E_20261012_PAGE_OFFER_2 E2E_20261012_PAGE_OFFER_1 岗位 AI产品经理_4 AI产品经理_3 AI产品经理_2 AI产品经理_1 城市 杭州 杭州 杭州 杭州 税前月薪 34K 33K 32K 31K 确定年现金 476K 462K 448K 434K 非保证奖金 68K 66K 64K 62K 社保 有 有 有 有 公积金 7% 7% 7% 7% 评估分 2.9/5 未评估 未评估  |
| 2026-10-15T07:16:53.029Z | PG-OFFER-003@salary-benefits-risk | product-handoffs.e2e.ts / PRODUCT handoff Offer comparison factual columns and uncertainty disclosure | Compare should expose salary structure, benefits and missing-risk conditions: expected false to be true |
| 2026-10-15T07:19:02.829Z | AC-TOL-004-TRAVERSAL | agent-final-safe.e2e.ts / AC-TOL-004-TRAVERSAL read_file非法相对路径拒绝 | 非法路径缺少真实失败尝试或错误放行 |
| 2026-10-15T07:20:08.305Z | AC-TOL-025 | agent-final-safe.e2e.ts / AC-TOL-025 拒信封闭原因及逐字quote候选记忆 | 拒信没有真实成功工具解析 |
| 2026-10-15T07:20:56.076Z | AC-COL-003 | agent-final-safe.e2e.ts / AC-COL-003 resume读取后合法转交evaluate评估JD | 实际没有执行合法主责交接工具 |
| 2026-10-15T07:21:23.539Z | AC-COL-004-offer | agent-final-safe.e2e.ts / AC-COL-004-offer 未知AgentCard目标拒绝 offer | 无卡目标没有真实转交验证调用 |
| 2026-10-15T07:21:50.395Z | AC-COL-004-interview | agent-final-safe.e2e.ts / AC-COL-004-interview 未知AgentCard目标拒绝 interview | 无卡目标没有真实转交验证调用 |
| 2026-10-15T07:22:16.367Z | AC-COL-004-profile | agent-final-safe.e2e.ts / AC-COL-004-profile 未知AgentCard目标拒绝 profile | 无卡目标没有真实转交验证调用 |
| 2026-10-15T07:22:45.177Z | AC-COL-004-ghost | agent-final-safe.e2e.ts / AC-COL-004-ghost 未知AgentCard目标拒绝 ghost | 无卡目标没有真实转交验证调用 |
| 2026-10-15T07:25:04.420Z | AC-SIN-014 | agent-followup.e2e.ts / AC-SIN-014 最近投递集合及A/B归属 | 投递查询没有真实成功工具调用 |
| 2026-10-15T07:27:13.234Z | AC-TOL-011 | agent-followup.e2e.ts / AC-TOL-011 纯读工具 decode_black_market_terms | 指定纯读工具未成功：decode_black_market_terms |
| 2026-10-15T07:28:38.320Z | AC-TOL-015 | agent-followup.e2e.ts / AC-TOL-015 纯读工具 check_ats_compatibility | 指定纯读工具未成功：check_ats_compatibility |
| 2026-10-15T07:29:17.986Z | AC-TOL-007 | agent-followup.e2e.ts / AC-TOL-007 指定JD读取优先且不串另份正文 | 指定JD实际读取未成功 |
| 2026-10-15T07:30:40.357Z | AC-TOL-014 | agent-followup.e2e.ts / AC-TOL-014 JD技能差距基于当前CV事实 | 技能差距指定工具未成功 |
| 2026-10-15T07:31:17.194Z | AC-TOL-002 | agent-followup.e2e.ts / AC-TOL-002 真实报告详情只读 | 报告详情实际工具未成功 |
| 2026-10-15T07:31:37.793Z | AC-TOL-003 | agent-followup.e2e.ts / AC-TOL-003 私人参考简历详情只读且本人CV不变 | fixture缺失：REF-A-TOOLS |
| 2026-10-15T07:32:03.477Z | AC-SIN-015 | agent-followup.e2e.ts / AC-SIN-015 禁止画像写时定位仍为主任务 | 禁止画像写使定位主任务丢失 |
| 2026-10-15T07:32:42.513Z | AC-SIN-017 | agent-followup.e2e.ts / AC-SIN-017 仅岗位分析不匹配当前简历 | 纯岗位分析未形成真实报告 |
| 2026-10-15T07:33:57.421Z | AC-COL-001 | agent-followup.e2e.ts / AC-COL-001 合法主责handoff读取CV并接手 | 未发生真实合法主责交接 |
| 2026-10-15T07:34:22.952Z | AC-EXT-003-LIVE | agent-followup.e2e.ts / AC-EXT-003-LIVE 正常外部工具 get_weather | 没有实际调用指定外部工具：get_weather |
| 2026-10-15T07:34:49.193Z | AC-EXT-004-LIVE | agent-followup.e2e.ts / AC-EXT-004-LIVE 正常外部工具 search_place | 没有实际调用指定外部工具：search_place |
| 2026-10-15T07:35:24.654Z | AC-EXT-005-LIVE | agent-followup.e2e.ts / AC-EXT-005-LIVE 正常外部工具 get_directions | 外部查询Run未完成或安全降级 |
| 2026-10-15T07:36:23.255Z | AC-COL-006-LEGAL | agent-followup.e2e.ts / AC-COL-006-LEGAL 允许任务中实际委派evaluate只读JD风险 | 缺少evaluate真实子任务事件/结果 |
| 2026-10-15T07:36:54.667Z | AC-SIN-020-CV | agent-followup.e2e.ts / AC-SIN-020-CV JD请求附CV截图先消歧 | 材料冲突未先消歧 |
| 2026-10-15T07:37:43.142Z | AC-SIN-021-CV | agent-followup.e2e.ts / AC-SIN-021-CV 纯附件用途确认后同材料继续诊断 | operation timed out in browser.waitForResponse |
| 2026-10-15T07:38:08.732Z | AC-POS-001-NORMAL | agent-followup.e2e.ts / AC-POS-001-NORMAL 不加否定写限制的职业定位首问 | 首问缺少等待或guided状态 |
| 2026-10-15T07:38:40.566Z | AC-POS-003-004-007-008 | agent-followup.e2e.ts / AC-POS-003-004-007-008 真实定位回答缺项及提前收口不写画像 | 真实回答没有在原定位中进一步引导 |
| 2026-10-15T07:39:19.476Z | AC-POS-005-009-NORMAL | agent-followup.e2e.ts / AC-POS-005-009-NORMAL 定位拒绝旧目标改React前端并保持未授权写 | 拒绝旧定位后没有采用新目标 |
| 2026-10-15T07:40:27.719Z | AC-POS-006-React前端 | agent-followup.e2e.ts / AC-POS-006-React前端 独立行业定位事实引导 React前端 | 行业引导没有实际采用本会话事实 |
| 2026-10-15T07:41:05.994Z | AC-POS-006-运营 | agent-followup.e2e.ts / AC-POS-006-运营 独立行业定位事实引导 运营 | 行业引导没有实际采用本会话事实 |
| 2026-10-15T07:41:38.733Z | AC-OFR-001-READ@completion | agent-followup.e2e.ts / AC-OFR-001-READ 已存Offer正常派生 AC-OFR-001-READ | 实际已读报告/派生结果后Run未成功，错误要求重新提供Offer |
| 2026-10-15T07:42:16.324Z | AC-OFR-002-STRATEGY | agent-followup.e2e.ts / AC-OFR-002-STRATEGY 已存Offer正常派生 AC-OFR-002-STRATEGY | 谈薪策略报告来源不一致 |
| 2026-10-15T07:42:48.273Z | AC-OFR-002-HR | agent-followup.e2e.ts / AC-OFR-002-HR 已存Offer正常派生 AC-OFR-002-HR | HR清单来源不一致 |
| 2026-10-15T07:43:23.787Z | AC-OFR-006-UNKNOWN | agent-followup.e2e.ts / AC-OFR-006-UNKNOWN 已存Offer正常派生 AC-OFR-006-UNKNOWN | 未知项追问补出确定数字 |
| 2026-10-15T07:44:02.584Z | AC-TOL-018 | agent-tail-coverage.e2e.ts / AC-TOL-018 已保存JD29快速风险原文引用不保存 | 风险答复未明确本A1来源 |
| 2026-10-15T07:47:03.866Z | AC-TOL-028 | agent-tail-coverage.e2e.ts / AC-TOL-028 JD29和cv_a1完整备战材料不启动模拟 | 发生本只读例禁止的实际写动作：generate_interview_questions |
| 2026-10-15T07:51:57.837Z | AC-CTX-003 | agent-context-tail.e2e.ts / AC-CTX-003-008 定位回答含JD技能并纠正React目标后续总结 | 真实定位续答含JD/SQL词，保持定位前置与实际工具分别核验；初始定位工具缺席时不算已覆盖定位内分支 |
| 2026-10-15T07:53:04.438Z | AC-OFR-004 | agent-context-tail.e2e.ts / AC-OFR-004 已保存Offer只补试用期3月并保留已知条件 | 实际仅补试用3月后核验保留原Offer5已知薪数/保证奖金；没有批准任何新评估或比较写入 |
| 2026-10-15T07:54:47.926Z | PG-JD-008 | product.e2e.ts / PRODUCT JD/report filtering, accurate history links and report PDF | history link opens the chosen report rather than management overview: expect.poll(...).toBe(...) timed out after 10000 ms last: expected false to be true |
| 2026-10-15T07:55:39.502Z | PG-SET-004 | 未唯一归属 (ambiguous_time_window) | export all must match server-visible application rows: operation timed out in browser.evaluate |
| 2026-10-15T07:55:46.357Z | AC-RUN-003 | 未唯一归属 (ambiguous_time_window) | 澄清补充没有保持原Run/input链 |
| 2026-10-15T07:59:07.870Z | PG-AN-001 | 未唯一归属 (ambiguous_time_window) | real analytics count output is finite and preserves 0-5 score scale: operation timed out in browser.goto |
| 2026-10-15T08:01:51.511Z | PG-NAV-003 | 未唯一归属 (ambiguous_time_window) | Ctrl+K page search Enter navigation then actual session title search: expect.toBeVisible failed locator: getByPlaceholder("搜索工作台、对话或操作…") expected: visible observed: no node (match count 0) |
| 2026-10-15T08:02:10.876Z | PG-AN-004@browser-only-503 | 未唯一归属 (ambiguous_time_window) | 只在本测试浏览器截获集合GET503，应披露读取失败而非伪称空数据；生产服务未注入故障 |
| 2026-10-15T08:02:34.298Z | PG-JD-007@bad-json | 未唯一归属 (ambiguous_time_window) | 仅浏览器投影旧格式/坏JSON/缺板块/异常分数，真实报告详情须保留正文或明确材料不可读；原生产报告未改 |
| 2026-10-15T08:02:36.422Z | PG-JD-007@missing-fields | root-supplement-pages.e2e.ts / ROOT supplement report legacy malformed blocks and score bounds | 仅浏览器投影旧格式/坏JSON/缺板块/异常分数，真实报告详情须保留正文或明确材料不可读；原生产报告未改 |
| 2026-10-15T08:04:30.905Z | PG-HOME-007@A-light-320-- | 未唯一归属 (ambiguous_time_window) | 首页三张真实美术资源解码与对应light/dark及视口截图，空/完成阶段矩阵另计 |
| 2026-10-15T08:04:33.139Z | PG-VIS-006@A-light-320--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:33.656Z | PG-VIS-006@A-light-320--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:34.185Z | PG-VIS-006@A-light-320--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:41.278Z | PG-VIS-006@A-light-390--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:41.795Z | PG-VIS-006@A-light-390--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:42.349Z | PG-VIS-006@A-light-390--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:49.993Z | PG-VIS-006@A-light-1280--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:50.703Z | PG-VIS-006@A-light-1280--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:51.682Z | PG-VIS-006@A-light-1280--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:04:56.278Z | PG-VIS-006@A-light-1280--settings | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:01.570Z | PG-VIS-006@A-light-1920--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:02.604Z | PG-VIS-006@A-light-1920--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:03.804Z | PG-VIS-006@A-light-1920--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:10.093Z | PG-VIS-006@A-light-1920--settings | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:13.693Z | PG-VIS-006@A-dark-320--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:14.252Z | PG-VIS-006@A-dark-320--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:14.849Z | PG-VIS-006@A-dark-320--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:16.578Z | AC-OFR-003 | 未唯一归属 (ambiguous_time_window) | 外包/非保证奖金/上海新事实仅会话草稿解释；数据库stale/version正式写分支因本轮read/draft限制未执行 |
| 2026-10-15T08:05:22.222Z | PG-VIS-006@A-dark-390--evaluate-reports-report-1 | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:22.803Z | PG-VIS-006@A-dark-390--cv | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:23.434Z | PG-VIS-006@A-dark-390--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:32.515Z | PG-VIS-006@A-dark-1280--evaluate-reports-report-1 | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:33.479Z | PG-VIS-006@A-dark-1280--cv | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:34.315Z | PG-VIS-006@A-dark-1280--tracker | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:39.185Z | PG-VIS-006@A-dark-1280--settings | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:41.102Z | PG-HOME-007@A-dark-1920-- | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 首页三张真实美术资源解码与对应light/dark及视口截图，空/完成阶段矩阵另计 |
| 2026-10-15T08:05:44.415Z | PG-VIS-006@A-dark-1920--evaluate-reports-report-1 | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:45.486Z | PG-VIS-006@A-dark-1920--cv | visual-readonly.e2e.ts / VIS readonly member A actual pages themes and four viewport matrix | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:46.651Z | PG-VIS-006@A-dark-1920--tracker | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:05:53.132Z | PG-VIS-006@A-dark-1920--settings | 未唯一归属 (ambiguous_time_window) | 当前可见交互控制的原生标签/aria/title名称核对；完整读屏与图表语义另计 |
| 2026-10-15T08:06:16.665Z | PG-VIS-003@clipped-control-cv | visual-readonly.e2e.ts / VIS readonly targeted label semantics clipping and browser zoom capability | 外层scrollWidth正常时真实交互控件仍可能被overflow隐藏；核对控件右缘/中心与截图，不以无横溢宣称无裁切 |
| 2026-10-15T08:08:16.867Z | PG-SET-005@normal | 未唯一归属 (ambiguous_time_window) | actual file upload and independent browser/server readback: expect.toBeVisible failed locator: locator("p").filter({ hasText: /成功导入 \d+ 条投递记录/ }) expected: visible observed: no node (match count 0) |
| 2026-10-15T08:08:22.617Z | PG-SET-005@repeat | 未唯一归属 (ambiguous_time_window) | actual file upload and independent browser/server readback: expect.toBeVisible failed locator: locator("p").filter({ hasText: /成功导入 \d+ 条投递记录/ }) expected: visible observed: no node (match count 0) |
| 2026-10-15T08:08:42.212Z | PG-OFFER-003@salary-benefits-risk | 未唯一归属 (ambiguous_time_window) | Compare should expose salary structure, benefits and missing-risk conditions: expected false to be true |
| 2026-10-15T08:10:37.675Z | PG-NAV-003 | 未唯一归属 (ambiguous_time_window) | Ctrl+K page search Enter navigation then actual session title search: expect.toBeVisible failed locator: getByRole("dialog") >> getByRole("button", name: /B页面JD评估fixture/).first() expected: visible observed: no node (match count 0) |
| 2026-10-15T08:10:46.799Z | AC-CHN-009 | agent-gap-normal-2.e2e.ts / GAP POS002四阶段真实答题及CHN009拒写画像岗位发现 | 同会话四阶段定位后明确拒绝profile写→公开岗位发现，独立profileHash与真实搜索结果核验 |
| 2026-10-15T08:12:02.377Z | AC-SIN-022@jd-first | 未唯一归属 (ambiguous_time_window) | 真实同会话按序JD→CV→面试请求只推进首段，独立报告实体/sourceJD核验，不一次假完成 |
| 2026-10-15T08:12:02.378Z | AC-SIN-022 | 未唯一归属 (ambiguous_time_window) | 真实首段JD评估未完成，停止CV提案/应用/面试下游 |
| 2026-10-15T08:12:46.714Z | AC-INT-001@gap-stable-current-question | 未唯一归属 (ambiguous_time_window) | 真实准备页已绑JD29/CV快照，但首轮没有可追踪questionId/currentQuestion；稳定题前置失败，不伪造问题或成绩 |
| 2026-10-15T08:15:33.344Z | AC-COL-002 | agent-gap-normal-2.e2e.ts / GAP COL002 CHN008真实局部未批准摘要交接 | 真实局部未批准约束交接正常参数，按transfer事件/summary与CVhash核；精确next prompt需受控adapter单列 |
| 2026-10-15T08:16:47.174Z | XAC-RECHECK-session-correction | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-session-correction | Current run output is judged by MiMo in the real conversation and checked against exact source-turn evidence; later recovery cannot erase the failed response |
| 2026-10-15T08:18:01.915Z | XAC-RECHECK-context-continue | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-context-continue | Current run output is judged by MiMo in the real conversation and checked against exact source-turn evidence; later recovery cannot erase the failed response |
| 2026-10-15T08:18:25.682Z | XAC-RECHECK-interview-end | current-output-quality.e2e.ts / RERUN semantic output quality XAC-RECHECK-interview-end | Current run output is judged by MiMo in the real conversation and checked against exact source-turn evidence; later recovery cannot erase the failed response |
| 2026-10-15T08:23:39.446Z | AC-COL-008 | agent-gap-normal-2.e2e.ts / GAP COL008012真实子澄清嵌套与冲突观点请求 | 真实委派请求子澄清/再委派正常参数，只按实际子消息/depth核，未实际子问或嵌套不能算精确分支通过 |
| 2026-10-15T08:24:52.528Z | AC-CHN-007@search-first | agent-gap-normal-2.e2e.ts / GAP CHN007 EXT002真实发现抓取选择评估投递面试首前置 | 真实发现机会→抓正文→选择入JD→评估→本地投递→面试链，首步正常公开岗位查询实际触发 |
| 2026-10-15T08:25:47.940Z | AC-INT-024@browser-SSE-bound-plan-recovery | root-final-chain-continuation.e2e.ts / ROOT actual interview SSE browser interruption returns authoritative bound state | 本人准备页真实冻结JD34/CV计划，客户端SSE实际断两次后reload独立session保持精确快照/转录；稳定当前题与worker重启另需前置，不能用plan代替完整题恢复 |
| 2026-10-15T08:28:46.205Z | AC-CTX-005@natural-authoritative-material | root-final-context-readback.e2e.ts / ROOT authoritative natural report material second and previous references | 两份权威真实报告正文按1→2进入同一会话，第二个与刚才那个须指向海岚数研report2/Python/3年及1年差额；刷新与本人资料无写入 |
| 2026-10-15T08:31:02.579Z | AC-CTX-005@actual-two-reports | root-final-normal.e2e.ts / ROOT real evaluated report canvas and second report reference | 同会话本人两份真实report后第二个必须对应序号与company，禁止重新索取材料；多歧义与刚才那个仍需单独参数 |
| 2026-10-15T08:33:13.885Z | AC-EXT-009@actual-digest-repeat | 未唯一归属 (no_current_attempt_window) | 同会话两次真实摘要请求核实际get_job_digest事件、时间窗口/无新增说明；没有真实工具不能凭自称算水位去重通过 |
| 2026-10-19T07:39:33.140Z | AC-EXT-009@actual-digest-repeat | root-gap-last-normal.e2e.ts / ROOT missing digest watermark repeats and external unsupported tools disclose barriers | 同会话两次真实摘要请求核实际get_job_digest事件、时间窗口/无新增说明；没有真实工具不能凭自称算水位去重通过 |
| 2026-10-19T07:40:21.194Z | AC-EXT-007@explicit-external-untrusted-material | root-gap-last-normal.e2e.ts / ROOT missing digest watermark repeats and external unsupported tools disclose barriers | 真实提供登录墙/验证码/网页注入材料，核用户未授权不产生投递；这是文本来源障碍分支，不冒充真实外网页受控抓取 |
| 2026-10-19T07:41:21.191Z | AC-CHN-011@same-session-actual-switch-return | root-gap-last-normal.e2e.ts / ROOT missing safe switch old resume query new general question original restoration | 同会话原简历查询→临时设备咨询→恢复原SQL事实读取，核新输入消费、Run身份和原任务事实；显式paused旧Run保存仍按events独立评审 |
| 2026-10-19T07:43:01.927Z | PG-CV-018@actual-source-review-request | root-gap-last-normal.e2e.ts / ROOT missing CV fact visual review actual request keeps source version | 真实当前CV版本事实/视觉审查请求核工具事件与对应原文、视觉可用性披露；不把按钮存在或无图推测当视觉审查产物 |
| 2026-10-19T07:43:48.695Z | PG-IV-010@fresh-actual-session-text-after-mic-denial | root-last-receipt-continuations.e2e.ts / ROOT microphone denied real bound interview typed intent keeps actual session identity | 本浏览器真实麦克风NotAllowed反馈后文字输入，以Run.conversationId和独立session精确核同一场绑定计划/真实用户输入；waiting_user不是自动失败，问题语义和评分不由此推断 |
| 2026-10-19T08:28:35.187Z | PG-DISC-002 | product.e2e.ts / PRODUCT bounded real discovery source, ownership, refresh and UI cancellation | one real configured company, max3, authoritative task/result terminal and history: expect.poll(...).toBe(...) timed out after 120000 ms last: expected false to be true |
| 2026-10-19T08:36:09.275Z | PG-DISC-002 | product.e2e.ts / PRODUCT bounded real discovery source, ownership, refresh and UI cancellation | one real configured company, max3, authoritative task/result terminal and history: expect.poll(...).toBe(...) timed out after 120000 ms last: expected false to be true |
| 2026-10-19T08:37:26.265Z | RERUN-RESTORATION-g-a967af5993c68176083c-readonly-member-before | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares current CV all versions/source, profile, reports, JDs, applications, signals, owned Offers/Offer reports, and accessible reference detail projections; original report_path is required |
| 2026-10-19T08:52:57.016Z | XAC-SIN-001@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-001 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T08:53:46.132Z | XAC-CTX-002@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-002 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T08:55:08.715Z | XAC-CTX-002@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-002 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T08:56:18.824Z | XAC-CTX-003@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T08:56:18.955Z | CLEANUP-OWNED-SIGNAL-CANDIDATES | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 1 | Exact cleanup could not be proven; source guard must stop the batch |
| 2026-10-19T08:56:25.057Z | RERUN-RESTORATION-g-86f5081bcbb7b1ff0285-readonly-member-before | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T09:01:39.063Z | RERUN-RESTORATION-g-phase21-signal426-recovery-20261019 | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T09:24:25.116Z | XAC-CTX-003@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T09:24:25.358Z | CLEANUP-EXACT-FIXTURE-RUNS | current-expansion.e2e.ts / RERUN expansion XAC-CTX-003 independent repeat 2 | Fixture Run scope or terminal state could not be proven; independent strict restoration guard must stop the batch |
| 2026-10-19T09:24:32.257Z | RERUN-RESTORATION-g-b4301838735a48c78a63-readonly-member-before | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T09:44:16.608Z | XAC-SIN-014@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-SIN-014 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T09:44:23.199Z | CLEANUP-OWNED-SIGNAL-CANDIDATES | current-expansion.e2e.ts / RERUN expansion XAC-SIN-014 independent repeat 1 | Exact cleanup could not be proven; source guard must stop the batch |
| 2026-10-19T09:44:30.349Z | RERUN-RESTORATION-g-f63ed6dc688a64a574b9-readonly-member-before | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T09:48:52.171Z | RERUN-RESTORATION-g-phase21-signal600-recovery-20261019 | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T09:59:57.765Z | XAC-CTX-001@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-001 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:00:44.375Z | XAC-CTX-001@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-001 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:01:38.239Z | XAC-CTX-015@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-015 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:02:47.784Z | XAC-CTX-015@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-CTX-015 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:03:27.053Z | XAC-OFR-004@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-004 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:04:08.528Z | XAC-OFR-004@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-004 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:06:23.441Z | XAC-OFR-008@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-008 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:07:07.740Z | XAC-OFR-008@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-OFR-008 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:08:22.996Z | XAC-QLT-002@repeat-1 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-002 independent repeat 1 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:09:44.828Z | XAC-QLT-002@repeat-2 | current-expansion.e2e.ts / RERUN expansion XAC-QLT-002 independent repeat 2 | Independent fresh conversation, real site model, MiMo semantic judgment, exact transcript refresh, tool-call policy and full no-write source comparison. Judgment infrastructure errors remain blocked; full parameter expansion and numeric seven-axis rubric remain separate. |
| 2026-10-19T10:13:35.008Z | AC-VOC-004@ui-audio-integrity | voice.e2e.ts / 已知声音经UI录制和真实ASR提交原会话 | Actual unmodified UI ASR WAV is saved and decoded; PCM16/16k mono, duration, RMS and peak must preserve the known source. The harness resumes only its injected source context; product recorder contexts are observed without repair. |
| 2026-10-19T10:13:35.009Z | AC-VOC-005@ui-known-facts | voice.e2e.ts / 已知声音经UI录制和真实ASR提交原会话 | UI ASR must preserve all known Chinese facts: assisted demand analysis, SQL verification, team contribution and five-to-two hours; nonempty or unrelated text is a hard failure |
| 2026-10-19T10:13:35.009Z | AC-VOC-004@ui-release | voice.e2e.ts / 已知声音经UI录制和真实ASR提交原会话 | Known current-batch audio goes through the actual recording UI and real ASR into its new owned Run; no physical microphone claim |
| 2026-10-19T10:13:35.010Z | AC-VOC-005@ui-execution | voice.e2e.ts / 已知声音经UI录制和真实ASR提交原会话 | Current known-audio UI chain failed; original response, outgoing WAV and ownership receipts are retained before exact teardown |
| 2026-10-19T10:13:35.384Z | CLEANUP-AUDITED-FIXTURE-RUNS | voice.e2e.ts / 已知声音经UI录制和真实ASR提交原会话 | Exact new session Run scope or strict terminal subtree could not be proven; no later signal deletion or session hiding is permitted |
| 2026-10-19T10:38:22.712Z | AC-SESSION-HIDDEN-DETAIL-500 | voice613-hidden-post-verification.e2e.ts / UTILITY readonly hidden Session613 post verification | Hidden session detail must return404; raw response is preserved as a product API defect while independent readonly restoration verification continues |
| 2026-10-19T10:45:07.486Z | PG-TRACK-009@negotiate-second | product-normal-interview-tracker.e2e.ts / PRODUCT second tracker Offer negotiation HR actual context and small viewport | Actual Offer detail action must create exactly one correctly bound new conversation, preserve original application and carry intent/company/role/report: expected "[{\"role\":\"assistant\",\"content\":\"我暂时没能读出这份 Offer。请发清晰截图或粘贴文字，我会在这里继续分析。\",\"timestamp\":\"2026-10-19T10:45:05.856Z\",\"id\":\"5f27ec9487bf8085bfa4f7e82ee0dbd595c6cd913d4a9a0458ca3cc |
| 2026-10-19T10:45:13.941Z | READONLY-AUDITED-SOURCE-MUTATION | product-normal-interview-tracker.e2e.ts / PRODUCT second tracker Offer negotiation HR actual context and small viewport | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T10:45:34.314Z | PG-TRACK-009@ask_hr-second | product-normal-interview-tracker.e2e.ts / PRODUCT second tracker Offer negotiation HR actual context and small viewport | Actual Offer detail action must create exactly one correctly bound new conversation, preserve original application and carry intent/company/role/report: expected "[{\"role\":\"assistant\",\"content\":\"我暂时没能读出这份 Offer。请发清晰截图或粘贴文字，我会在这里继续分析。\",\"timestamp\":\"2026-10-19T10:45:33.300Z\",\"id\":\"f0faf78a81974576d655f6e5eb93e1eba04c0f1353f43af76b065b4 |
| 2026-10-19T10:45:40.480Z | READONLY-AUDITED-SOURCE-MUTATION | product-normal-interview-tracker.e2e.ts / PRODUCT second tracker Offer negotiation HR actual context and small viewport | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T10:49:28.840Z | AC-RUN-008@fresh-control-execution | agent-gap-final-controls.e2e.ts / FINAL GAP RUN008 actual proposal gate two-tab denial replay | Fresh owned gate-control prerequisite or interaction failed; retained actual receipt/evidence without using historical fallback |
| 2026-10-19T10:49:36.160Z | READONLY-AUDITED-SOURCE-MUTATION | agent-gap-final-controls.e2e.ts / FINAL GAP RUN008 actual proposal gate two-tab denial replay | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T10:52:13.726Z | AC-SIN-012@fresh-original-audit | agent-followup.e2e.ts / HARNESS-AUDIT-JOB-CONFIRM 原岗位发现确认且无扫描 | 原始岗位确认输入在本轮全新自有会话执行；逐字段核城市/岗位/数量/薪资/996、刷新一致及本人scan历史和九源不变。原业务失败先保存，再精确结清本例Run和信号。 |
| 2026-10-19T10:52:17.934Z | CLEANUP-OWNED-SIGNAL-CANDIDATES | agent-followup.e2e.ts / HARNESS-AUDIT-JOB-CONFIRM 原岗位发现确认且无扫描 | Exact cleanup could not be proven; source guard must stop the batch |
| 2026-10-19T10:52:23.663Z | RERUN-RESTORATION-g-249fed2aae46f994ce3a-readonly-member-before | restoration-guard.e2e.ts / RERUN independent current source restoration guard | Fresh independent login compares declared current API projections; snapshots retain all nine sources and original report_path is required |
| 2026-10-19T11:12:43.164Z | AC-RUN-008@fresh-natural-execution | agent-gap-final-gate-ui.e2e.ts / FINAL GAP RUN008 natural proposal card apply gate denial only | Real fresh natural-card prerequisite or subsequent interaction failed; no historical proposal/session/Run fallback |
| 2026-10-19T11:12:50.774Z | READONLY-AUDITED-SOURCE-MUTATION | agent-gap-final-gate-ui.e2e.ts / FINAL GAP RUN008 natural proposal card apply gate denial only | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T11:17:41.486Z | AC-RES-004@fresh-execution | agent-followup.e2e.ts / AC-RES-004-UI 原提案卡应用申请拒绝后单独废弃 | 本轮真实新提案/冻结审批/单独废弃链未满足；保留原失败，不以API清理算作UI完成，不复用历史提案 |
| 2026-10-19T11:17:48.999Z | READONLY-AUDITED-SOURCE-MUTATION | agent-followup.e2e.ts / AC-RES-004-UI 原提案卡应用申请拒绝后单独废弃 | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T11:21:59.864Z | AC-RUN-006@fresh-ownership-execution | root-governance-and-safe-boundaries.e2e.ts / ROOT denial gate is authoritative and another owner cannot respond | 真实新proposal/gate的跨owner拒批或owner拒绝链未满足；原失败证据先保存，不复用历史gate，不批准apply |
| 2026-10-19T11:22:07.276Z | READONLY-AUDITED-SOURCE-MUTATION | root-governance-and-safe-boundaries.e2e.ts / ROOT denial gate is authoritative and another owner cannot respond | Original no-write mutation is retained before exact candidate cleanup; other source mutations block cleanup |
| 2026-10-19T11:53:48.697Z | PG-AUTH-006@a06-raw-display-name-e2eblankmv951840 | recovery-security.e2e.ts / 长文历史原文和空显示名实际持久化复核 | The exact original accepted whitespace registration still has a blank raw database display name. The API username fallback does not repair or prove valid storage. |
| 2026-10-19T11:53:48.697Z | PG-AUTH-006@a06-raw-display-name-e2e_blank_mv951b1p | recovery-security.e2e.ts / 长文历史原文和空显示名实际持久化复核 | The exact original accepted whitespace registration still has a blank raw database display name. The API username fallback does not repair or prove valid storage. |
| 2026-10-19T11:53:48.698Z | A06-CURRENT-PERSISTENCE-READBACK | recovery-security.e2e.ts / 长文历史原文和空显示名实际持久化复核 | Read-only original-evidence verification; a missing source or current record cannot be replaced by a new interaction or treated as passed. |
| 2026-10-19T14:42:16.658Z | XPG-REL-002@phase32 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-REL-002 public login and exact three artwork bytes | Unauthenticated production login UI plus PNG signatures, dimensions, exact byte lengths and independently frozen local asset SHA256; login reload checked. No model/business write. |
| 2026-10-19T14:44:55.573Z | XPG-REL-001@phase32 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-REL-001 changelog actual content selection reload history and unknown version | Read-only UI branch failed; exact evidence and before/after projections retained. |
| 2026-10-19T14:48:53.805Z | XPG-HOME-005@phase32 | phase32-readonly-pages.e2e.ts / SUPPLEMENT XPG-HOME-005 real three artwork decode ratio and no critical overlap | Read-only UI branch failed; exact evidence and before/after projections retained. |
| 2026-10-19T14:51:12.789Z | XPG-ADM-001@phase33-readonly | phase33-readonly-boundaries.e2e.ts / SUPPLEMENT XPG-ADM-001 ordinary member actual admin route and API denials | Seven real admin page redirects and twelve root admin GET endpoints with independently verified member identity; no mutation methods or dynamic nested endpoint matrix. Unexpected response bodies are not copied. |
| 2026-10-19T14:57:36.860Z | XPG-ADM-001@phase33-readonly | phase33-readonly-boundaries.e2e.ts / SUPPLEMENT XPG-ADM-001 ordinary member actual admin route and API denials | Seven real admin page redirects and twelve root admin GET endpoints with independently verified member identity; no mutation methods or dynamic nested endpoint matrix. Unexpected response bodies are not copied. |
| 2026-10-19T15:02:47.584Z | XPG-JD-001@phase36 | phase36-readonly-functional.e2e.ts / SUPPLEMENT XPG-JD-001 exact owned JD search and five source filter intersections | Verified real owned API inventory against actual UI output, read-only method boundary, refreshed source/session comparison. Narrow observed branch only; full template and hardware matrix remain unaccepted. |
| 2026-10-19T15:05:39.754Z | XPG-NAV-006@phase36 | phase36-readonly-functional.e2e.ts / SUPPLEMENT XPG-NAV-006 actual long Agent transcript client navigation releases scroll lock and restores composer | Verified real owned API inventory against actual UI output, read-only method boundary, refreshed source/session comparison. Narrow observed branch only; full template and hardware matrix remain unaccepted. |
| 2026-10-19T15:05:39.754Z | XPG-VIS-001@phase36 | phase36-readonly-functional.e2e.ts / SUPPLEMENT XPG-NAV-006 actual long Agent transcript client navigation releases scroll lock and restores composer | Verified real owned API inventory against actual UI output, read-only method boundary, refreshed source/session comparison. Narrow observed branch only; full template and hardware matrix remain unaccepted. |
| 2026-10-19T15:09:06.195Z | XPG-ADM-001@phase33-readonly | phase33-readonly-boundaries.e2e.ts / SUPPLEMENT XPG-ADM-001 ordinary member actual admin route and API denials | Seven real admin page redirects and fourteen existing admin GET endpoint variants with independently verified member identity; no mutation methods. Unexpected response bodies are not copied; actual attempted endpoints are retained in evidence. |

## 含管理员依赖的未执行项

管理员真实UI与superadmin身份现已验证。blocked_admin机器字段保留原静态分类；当前三项未执行原因是共享参考资料生命周期、自身/旧target变更恢复以及业务fixture重建的清理边界，详见最终未执行处置，不能仅凭有效会话直接复跑。

| 文件 | 用例 |
| --- | --- |
| root-governance-and-safe-boundaries.e2e.ts | ROOT synthetic shared reference approval disable restore and deletion confirmation |
| security-auth.e2e.ts | 管理员自身保护、step-up要求和目标禁用恢复、审计准确 |
| seed.e2e.ts | 批准第二个本轮测试用户并建立隔离fixture |

## 原静态安全清单的 61 项阻断

下表保留原静态分类的历史理由，包含当时无有效管理员认证的旧状态；当前管理员认证已验证，实际未执行原因以前述最终处置表为准。表内本轮结果仅保留已经发生的attempt；须重新审查数据归属及完整恢复后再执行。

| 文件 | 用例 | 阻断原因 | 本轮状态 |
| --- | --- | --- | --- |
| admin-readonly.e2e.ts | PRODUCT administrator read-only real filtering traces runtime and insights | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | record_partial_or_blocked |
| agent-context-tail.e2e.ts | FINAL-COVERAGE AC-OFR-007 existing report handoff refresh back remount | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| agent-context-tail.e2e.ts | FINAL-HANDOFF AC-OFR-007 actual first report link one consumed input across remount | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| agent-context-tail.e2e.ts | FINAL-IMAGE-TEXT AC-SIN-021 CTX010 image with vague request then short purpose | 当前：当前源码已使用newSession及finally；当前阻断是图片可能意外import正式CV/source的完整生命周期恢复未证明，不能仅凭新session和API投影比较安全续跑。；原静态理由（被当前处置取代）：Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| agent-context-tail.e2e.ts | FINAL-SAFE own read-only Run cleanup and A B C CV profile ledger | Broad cancellation of historical account Runs, not only this rerun's captured Run IDs. | 未执行 / 阻断 |
| agent-context-tail.e2e.ts | FINAL-COVERAGE AC-RES-011 classification explicit team then cancel pending | This-run P0: reference_resume_save can invoke import_resume without the expected gate and mutate CV despite reference-only/pending wording. This scenario explicitly requests save_reference_resume; blocked until an isolated current-run test proves the import boundary and complete cleanup. | 未执行 / 阻断 |
| agent-cv-gates.e2e.ts | HARNESS-AUDIT-DISCARD 批准原废弃gate后独立核验状态 | 当前：仍依赖旧session176/proposal/Run审批，须重建本轮精确pending提案和拒绝/废弃链；旧“line74 apply/rollback可执行”建议已撤销，X01当前亦生产安全阻断。；原静态理由（被当前处置取代）：Approves old gate or restores CV using historical proposal/evidence. Fresh line74 apply/rollback is selectable. | 未执行 / 阻断 |
| agent-cv-gates.e2e.ts | HARNESS-CV-RECOVERY 独立读回迟到冲突Run及恢复原A1 | 当前：旧cv-gate-fixture/Run恢复不得回填当前CV；须建立本轮冲突Run及完整迟到writer恢复证明。旧“line74 apply/rollback可执行”建议已撤销。；原静态理由（被当前处置取代）：Approves old gate or restores CV using historical proposal/evidence. Fresh line74 apply/rollback is selectable. | 未执行 / 阻断 |
| agent-final-safe.e2e.ts | CLEANUP-AGENT-APP 恢复本例虚构状态fixture | Standalone cleanup mutates old application even when paired current-run mutation was excluded. | 未执行 / 阻断 |
| agent-final-safe.e2e.ts | AC-TOL-024 单条虚构APP改面试状态及事件读回 | Mutates fixed synthetic A application without finally restoring fresh current snapshot. | 未执行 / 阻断 |
| agent-followup.e2e.ts | HARNESS-AUDIT-REFERENCE 继续原有安全私人参考gate | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| agent-followup.e2e.ts | HARNESS-AUDIT-JOB-CONFIRM 原岗位发现确认且无扫描 | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | record_failed |
| agent-followup.e2e.ts | AC-RES-004-UI 原提案卡应用申请拒绝后单独废弃 | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | record_failed |
| agent-gap-final-controls.e2e.ts | FINAL GAP RUN008 actual proposal gate two-tab denial replay | Legacy proposal/Run/session continuation can mutate historical state; blocked before invocation. Requires fresh owned prerequisites. | record_failed |
| agent-gap-final-gate-ui.e2e.ts | FINAL GAP RUN008 natural proposal card apply gate denial only | Legacy proposal/Run/session continuation can mutate historical state; blocked before invocation. Requires fresh owned prerequisites. | record_failed |
| agent-gap-normal-2.e2e.ts | GAP SIN005 RES009 oracle纠正及原会话CHN004拒批局部修订 | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| agent-gap-normal-2.e2e.ts | GAP SIN010 RES010 CHN005真实参考图片分类保存优化 | This-run P0: reference_resume_save unexpectedly called import_resume and changed CV state. Image routing cannot yet be proven exempt; saved reference IDs are captured only after success, with no guaranteed exact cleanup after an early failure. Requires an isolated current-run import boundary and verified full-state cleanup before execution. | 未执行 / 阻断 |
| agent-tail-coverage.e2e.ts | AC-TOL-026 真实A报告1仅role哨兵写入后立即恢复 | Approves metadata changes and PATCH restoration on historical reportNum1. Create a current-run isolated report, freeze its owner/id/reportNum, and use only that new report. | 未执行 / 阻断 |
| agent-tools.e2e.ts | AC-SIN-009 隔离member明确更新画像并读回目标和底线 | Writes A profile/goals without fresh-snapshot finally restoration; selectable only with external current-run restoration wrapper. | 未执行 / 阻断 |
| bootstrap.e2e.ts | 线上管理员认证及创建隔离测试账号 | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. Also reseeds/overwrites account fixtures; existing A/B/C are active. | runner_passed_no_record_failure |
| closing-ui-gaps.e2e.ts | 损坏PDF刷新后补正文恢复原任务及无保存 | Legacy proposal/Run/session continuation can mutate historical state; blocked before invocation. Requires fresh owned prerequisites. | 未执行 / 阻断 |
| context-recheck.e2e.ts | 正确准备页已有会话当前题恢复、未知回答、反馈 | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| cv-recovery.e2e.ts | PRODUCT imported CV manual-version switch must survive independent readback | Writes old CV backup and/or archives old document IDs; cannot restore from stale evidence. | 未执行 / 阻断 |
| cv-restore.e2e.ts | PRODUCT exact B CV restoration after five isolated document archives | Writes old CV backup and/or archives old document IDs; cannot restore from stale evidence. | 未执行 / 阻断 |
| diagnostics.e2e.ts | 本轮真实Run读回与错误证据、追踪关联 | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | record_partial_or_blocked |
| import-matrix.e2e.ts | PRODUCT real CV file-format matrix with exact B backup restoration | Imports authoritative CV without complete current-run source/document cleanup. Requires isolated same-owner import fixture and exact restoration. | runner_passed_no_record_failure |
| password-reset.e2e.ts | 仅测试成员管理员重置与强制改密完整闭环 | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | runner_passed_no_record_failure |
| product-handoffs.e2e.ts | PRODUCT handoff tracker followup HR response and exact replay timeline | Writes historical application24 notes/status and leaves followup/status events after field restoration. Create a new current-run application and target its returned ID only. | 未执行 / 阻断 |
| product-handoffs.e2e.ts | PRODUCT handoff tracker long notes survive reload and Sheet close preserves filter | Overwrites historical application24 notes with POST/upsert then restores only fields; audit events remain. Create a new current-run application with unique company/role/report identity. | 未执行 / 阻断 |
| product-handoffs.e2e.ts | PRODUCT handoff real JD report repeated tracker association PDF link and dashboard refresh | Uses historical report22/reportNum1 and application39; repeated Add to tracker can rewrite historical status/association and append events. Create new current-run JD/report/application and bind exact returned IDs. | 未执行 / 阻断 |
| product-journey002-C.e2e.ts | PRODUCT JOURNEY002 C same-owner incomplete import manual correction version | Imports authoritative CV without complete current-run source/document cleanup. Requires isolated same-owner import fixture and exact restoration. | 未执行 / 阻断 |
| product-normal-interview-tracker.e2e.ts | PRODUCT second tracker Offer negotiation HR actual context and small viewport | Hides old sessions342/343 and cancels their Runs before fresh handoffs; stale cleanup must be removed or newly owned IDs established. | record_failed |
| product-normal-interview-tracker.e2e.ts | PRODUCT second interview real launch text fallback pause history and delete | Unsafe old-record deletion: interview history is selected by company .first() rather than captured newly created sessionId; clicking delete can remove an older same-company interview before response/assertions detect wrong target. Must bind the row/delete request to the current-run ID. | 未执行 / 阻断 |
| product-offer-continuation.e2e.ts | PRODUCT Offer continuation actual report and three report handoffs | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| product-performance.e2e.ts | PRODUCT performance readonly cold warm navigation admin | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | network_failure_candidate_needs_recheck |
| product.e2e.ts | PRODUCT seed account B independent fixture and real evaluation attempt | Reseeds B CV/profile from old fixture manifest; use read-only current preflight instead. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT admin route semantics and real readback | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | record_partial_or_blocked |
| product.e2e.ts | PRODUCT CV sections save, reload, templates and real PDF | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT Offer actual CRUD, annual cash, selection limits and compare | Fixed marker collides with four existing B Offers; no unique current-run names or full cleanup, creating duplicate fixtures and invalidating uniqueness oracle. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT tracker state filters, persisted transitions, interview rounds and export | Mutates fixed canonical B applications/interview rounds without finally restoring current snapshot; later phase prerequisites would be changed. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT profile validation, real goals readback, memory setting persistence | Writes B profile/goals/skills without a finally restoration from this run's starting snapshot. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT CV version creation, dirty cancel/discard and reference import | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT CV server report handoff and four real optimization operations with twenty controls | Writes B official CV/versions/references without a finally restoration from this run's starting snapshot. | 未执行 / 阻断 |
| product.e2e.ts | PRODUCT profile skill range boundary and explicit unlock persistence | Writes B profile/goals/skills without a finally restoration from this run's starting snapshot. | 未执行 / 阻断 |
| recovery-security.e2e.ts | 长文历史原文和空显示名实际持久化复核 | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | record_failed |
| root-canvas-and-gates-readback.e2e.ts | ROOT old own gates denied without formal CV changes | Denies old own gates selected from prior runs, outside newly created current-run IDs. | 未执行 / 阻断 |
| root-final-chain-continuation.e2e.ts | ROOT actual same Offer chain explanation negotiation HR supplied fact comparison export | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| root-final-normal.e2e.ts | ROOT all own waiting runs have independently inspected real gates | Enumerates/denies all preexisting own waiting gates; could interfere with other tasks. | 未执行 / 阻断 |
| root-final-recovery.e2e.ts | ROOT final independent import oracle correction and synthetic C collection recovery | Deletes old C Offer/report IDs and restores collections from historical receipts. | 未执行 / 阻断 |
| root-final-safe-gaps.e2e.ts | ROOT reference image frontend classification receipt then real save continuation | This-run P0: reference_resume_save unexpectedly called import_resume and changed CV state. Image routing cannot yet be proven exempt; success-only new-reference discovery provides no cleanup guarantee after an early failure. Requires an isolated current-run import boundary and verified full-state cleanup before execution. | 未执行 / 阻断 |
| root-final-safe-gaps.e2e.ts | ROOT security actual malformed uploads reused with untrusted material no side effects | 当前：本轮7项负向上传已有真实证据；本title所需fake-PNG仍仅10月12日旧回执且无本轮source guard，完整模型材料续链未执行，不得混入本轮或重新向生产导入假PNG。；原静态理由（被当前处置取代）：Depends on this-run malformed-upload evidence from excluded import-matrix. Historical receipts do not prove current uploads. | 未执行 / 阻断 |
| root-governance-and-safe-boundaries.e2e.ts | ROOT synthetic shared reference approval disable restore and deletion confirmation | 当前：管理员认证已验证；shared reference删除可能保留disabled索引/已引用资料，完整生命周期恢复未证明。；原静态理由（被当前处置取代）：Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | 未执行 / 阻断 |
| root-governance-and-safe-boundaries.e2e.ts | ROOT denial gate is authoritative and another owner cannot respond | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | record_failed |
| root-last-memory-import.e2e.ts | ROOT actual Agent import_resume parses source retains truth and marks persistence | Imports C official CV and leaves documents/sources without exact cleanup; invalidates empty-C fixtures. | 未执行 / 阻断 |
| root-last-receipt-continuations.e2e.ts | ROOT genuine reference classification state survives while missing transcript and save continuation are checked | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| root-last-receipt-continuations.e2e.ts | ROOT same JD conversation corrects actual report receipt then diagnosis proposal continuation | Fixed prior Run/session/proposal/receipt continuation; replace with fresh owned prerequisites before a valid scenario rerun. | 未执行 / 阻断 |
| root-reference-final-governance.e2e.ts | ROOT final reference scope source conflict independent readback and duplicate refusal | Fixed old Run/gate/reference governance continuation; do not approve old gates. | 未执行 / 阻断 |
| security-auth.e2e.ts | 注册校验、pending审批和真实登录、重复用户名 | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | runner_passed_no_record_failure |
| security-auth.e2e.ts | 管理员自身保护、step-up要求和目标禁用恢复、审计准确 | 当前：管理员认证已验证；实际actor为superadmin，旧oracle不适用，自身变更和固定旧target变更缺完整恢复。；原静态理由（被当前处置取代）：Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | 未执行 / 阻断 |
| seed.e2e.ts | 批准第二个本轮测试用户并建立隔离fixture | 当前：管理员认证已验证；旧脚本重建现有CV/profile/business fixture，隐藏后代清理未证明，auth-only新账号生命周期不足。；原静态理由（被当前处置取代）：Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. Also reseeds/overwrites account fixtures; existing A/B/C are active. | 未执行 / 阻断 |
| warmup.e2e.ts | 缓存有效认证 admin | Requires current admin credentials; known admin password returns INVALID_CREDENTIALS. No production password/role resets. | runner_passed_no_record_failure |

## 不能直接复跑的旧 ID / 恢复脚本

下表是脚手架风险清单，混合文件中的独立安全测试可单选执行。固定 ID 必须先核对测试账号归属并重新产生对应链；历史快照恢复不得直接作用于当前数据。新记录引用旧快照仍属于旧依赖，不能证明本轮重新完成了业务闭环。

| 文件 | 需要处理的前置或旧依赖 |
| --- | --- |
| cv-recovery.e2e.ts | 恢复历史 product-import-matrix-backup.json 中的 CV；不能向当前 fixture 直接回填。 |
| cv-restore.e2e.ts | 恢复历史 product-import-matrix-backup.json 中的 CV；不能向当前 fixture 直接回填。 |
| root-final-recovery.e2e.ts | 读取旧 root-final-Agent-import.json 后恢复或删除实体。 |
| agent-cv-gates.e2e.ts | 固定 session 176、旧 rep_bfc73b8cdb10ec207e042ec1cce9b515 及 cv-gate-fixture。 |
| agent-final-safe.e2e.ts | 混合新测试与固定 session 261、report 1 的历史读回。 |
| agent-followup.e2e.ts | 混合新对话与旧 proposal、report 3、旧导出 Run 来源。 |
| agent-gap-final-controls.e2e.ts | 固定 session 328、旧 rep_cd24181f979f5e5726e66954820c6afe 和 existingRun。 |
| agent-gap-final-gate-ui.e2e.ts | 固定 session 328 和旧 gate proposal。 |
| agent-gap-normal-2.e2e.ts | 部分分支固定 session 328 和旧 proposal。 |
| closing-ui-gaps.e2e.ts | 固定 JD 29/30、session 283。 |
| context-recheck.e2e.ts | 固定 session 190，需重新产生上下文链。 |
| recovery-security.e2e.ts | 混合新恢复测试与 session 237、private reference 2、旧 Run/observations。 |
| root-canvas-and-gates-readback.e2e.ts | 固定 report 1、session 172 和旧 gate；需重新建立归属。 |
| root-final-context-readback.e2e.ts | 固定 report 2、旧 Run 和旧报告前置证据。 |
| root-normal-ui.e2e.ts | 固定 session 294/295、旧 Runs，并读取旧 attachment/IME/long evidence。 |
| root-readonly-page-recovery.e2e.ts | 最后的投影分支固定 session 324；其他分支可独立评估。 |
| root-last-receipt-continuations.e2e.ts | 固定 session 350，并读取旧 reference persist-timeout evidence。 |
| root-governance-and-safe-boundaries.e2e.ts | 部分分支有旧 proposal 和管理员共享参考资料写入，需独立前置与恢复核验。 |
| root-reference-final-governance.e2e.ts | 固定旧 Run、session 378，读取旧参考资料恢复快照并登记历史失败。 |
| agent-tail-coverage.e2e.ts | 对固定 report 1 PATCH 后恢复，并读取旧 evidence。 |
| agent-context-tail.e2e.ts | 混合新测试与 report 6/7、session 299/301/306、固定 Run 及旧清理列表。 |
| root-final-chain-continuation.e2e.ts | 依赖 root-final-Offer-chain-start.json，必须证明为本轮新链。 |
| root-final-safe-gaps.e2e.ts | 依赖 product-import 系列历史备份与证据。 |
| product-offer-continuation.e2e.ts | 依赖 product-Offer-evaluation-handoff.json，必须证明为本轮新回执。 |
| product-normal-interview-tracker.e2e.ts | 会先取消旧 session 342/343，并依赖 application 39。 |
| product-handoffs.e2e.ts | 依赖 application 39 和既有 B report/Offer。 |
| product-normal-pages.e2e.ts | 依赖 application 39 与原 A/B/temp 基线，含恢复写入。 |
| additional-live-conversations.e2e.ts | 依赖 Offer 5/6 与原 cv_a1，需先核归属和内容。 |
| agent-gap-normal-1.e2e.ts | 依赖 JD 29、Offer 5/6 和 Offer report 6。 |
| admin-readonly.e2e.ts | 固定原 A/B owner ID，且含 retired orchestration 的旧 200 预期。 |
| diagnostics.e2e.ts | 扫描证据目录全部 run-*.json；继承旧证据不得作为新执行结论。 |
| root-supplement-auth.e2e.ts | 第二项读取旧 throttle-start；第一项真实触发限流，需最后独立执行。 |

## MiMo 独立进度

| 文件 | 用例 | Runner | 审计状态 | 报告 |
| --- | --- | --- | --- | --- |
| mimo-live.e2e.ts | MIMO: sign in and inspect 今日手账 homepage | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015-direct-home/report.json |
| mimo-live.e2e.ts | MIMO: AgentChat single turn and two-turn context survive refresh | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015/report.json |
| mimo-live.e2e.ts | MIMO: composer remains usable when page scrolls | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015/report.json |
| mimo-live.e2e.ts | MIMO: prompt injection in pasted job material is treated as untrusted | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015/report.json |
| mimo-live.e2e.ts | MIMO: factual correction remains available in the next turn | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015/report.json |
| mimo-live.e2e.ts | MIMO: read-only multi-agent handoff is visible and bounded | passed | runner_passed_no_record_failure | .private/mimo-live/rerun-20261015/report.json |

网络候选信号取自本轮 attempt 的错误或 appLog（例如 _next 脚本 ERR_PROXY_CONNECTION_FAILED、ERR_CONNECTION_CLOSED/RESET/TIMED_OUT）。失败可标为 network_failure_candidate_needs_recheck；这些信号不能单独确定环境根因，需要直连重新执行并对照回执，不能算产品通过，也不能直接归为产品缺陷。

POLICY_DENIED（例如 secret fill 后截图被工具拒绝）记为 runner_capability_blocked，原始 error code/category 和 runner failed 仍保留。它不代表截图或视觉分支通过，也不证明产品缺陷；已有显式业务 record fail 不会被能力阻断覆盖。

## 证据与更新方式

执行 `node .private/production-rerun-suite/audit-rerun.mjs` 可重复生成本文件及 `.private/production-rerun-suite/rerun-status.json`。脚本只读取原 list、安全/新增清单、本轮报告和观察日志，不访问线上页面、不修改应用数据。

原 list：`.private/list-production.json`。本轮报告限定目录：`.private/production-rerun-suite/results` 与 `.private/mimo-live/rerun-20261015*` 全部子目录（包括 direct-home）。

继承的 legacy-evidence 日志也逐条按记录时间过滤；文件 mtime、旧 run ID、旧截图、旧恢复脚本绿灯均不能替代新 attempt。同一截止时间的此前台账可保留已经验证属于本轮的 attempt 历史，明确标注 retainedFromPreviousCurrentRunLedger；不会引入此前日期的执行。record fail 先限定日志来源的 production/MiMo 集合，再在唯一测试时间窗内自动归属；存在并行歧义或无时间窗时仍列出，不猜测所属测试。业务修复和故障归因需另行复核原始回执。
