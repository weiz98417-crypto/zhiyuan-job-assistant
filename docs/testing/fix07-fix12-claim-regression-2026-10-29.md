# FIX-07／12：空队列契约与 PostgreSQL 测试夹具清理

日期：2026-10-29。基点：`bea456a`。本次仅修测试辅助流程及测试夹具清理，不修改生产调度、审批、读取权限或岗位搜索业务，未推送、未部署。

## 原始失败与定位

FIX-19 的最终串行全量 `.private/fix19/full-suite-final-verified.json` 为 2684 项：2439 通过、6 失败、239 跳过，没有未终结断言。

- FIX-07 的 foreign proposal 用例在首次直接领取得到 null 后失败，未进入原禁止泄露断言；遗留 Run 干扰后两项自然提案，表现为没有生成当前用户的提案。不能把后两项概括成直接 claim 断言失败。
- FIX-12 首个 turn 在首次直接领取得到 null 后失败，后两项遇到遗留 Run 或空领取。
- `PostgresAgentRunStore.createRun()` 以 PG `now()` 写入微秒精度 wake_at，`claimNextRun()` 默认使用 JavaScript 毫秒时间，且只领取 wake_at 不晚于调用时间的任务。`null` 是合法的“当前无可领取任务”。FIX-08 已用真实 PG 的唤醒前／后边界证明该契约，见其[原跟进记录](fix08-claim-regression-2026-10-29.md)。本轮没有记录每个失败现场的微秒时间，不把所有偶发失败逐次归因于同一时钟边界。

## 修改与验收

- 新共享测试 helper `claimExactRun()`，使用 `vi.waitUntil` 最多等待 5 秒，仅为空领取时继续；存储／权限异常直接传播。
- 首个非空结果在等待之外立即核对 Run ID；不跳过、重试或吞掉错误 Run。
- 替换 FIX-07 的 3 处、FIX-12 的 3 处首次领取／审批恢复。未修改原始提案、审批、禁止读取、禁止泄露、条件完整性、扫描数量及独立读回断言；没有新增 skip 或整项重试。
- 首轮补强定向 `claim-followup-green.json` 为 38 通过、1 失败：Spec 审查与测试都发现 FIX-12 最后一处受限历史输入分支仍直接领取并读取 null.fencingToken。修正后 `claim-followup-accepted.json`：**39/39 通过**，包含 FIX-07 的 21 项、FIX-12 的 3 项及 FIX-08 的 15 项真实 PG 回归。
- TypeScript 通过：`claim-followup-final-typecheck.log`；定向 ESLint 与空白检查通过。

`full-suite-claim-fixed.json` 在最后遗漏修正前启动，已停止，不作为冻结后候选的最终验收证据。

## 清理异常不能被通过数掩盖

修正领取后，`full-suite-final-after-claims.json` 为 2445 通过、0 失败、239 跳过且没有未终结断言，但 console 仍记录 **1 个未捕获异常，进程退出 1**。因此整轮不能记为通过；JSON 的 success=true 不包含这个异常，必须同时核对退出码和 console。

异常为隔离随机库被强制删除时的 PG `57P01`，最后活动用例是 `post-update-invariants.test.ts` 的 60 状态读回，错误对象中的客户端处于 `_ending=true`、`_ended=false`。`Pool.end()` 返回不等于服务端已经看见所有套接字断开；紧接着 `DROP DATABASE ... WITH (FORCE)` 会终止仍在关闭的连接。没有把此问题解释成产品业务测试已失败，也没有忽略异常来获取绿灯。

夹具仍先关闭捕获池、应用池和独立池，再通过 `pg_stat_activity` 确认该随机库连接数为零，随后使用无 FORCE 的 `DROP DATABASE`。5 秒仍有连接就明确失败；没有加吞错监听器，真实泄漏或迟到任务仍会阻止清理。连接及数据库目标的本机 45441／随机命名限制保持。创建失败的清理也复用同一流程。

补强后 `fixture-teardown-accepted.json`：**5 文件、65/65 通过，退出码 0、无未捕获异常**，含 FIX-07／08／12、60 状态读回与 FIX-19 PG 实体。TypeScript 与夹具定向 lint 通过，日志均为空。

后续并行全量 `full-suite-final-after-teardown.json` 没有再出现 57P01，但 fork worker 异常退出，`create-admin.postgres.test.ts` 最后一项未终结；2444 通过、239 跳过、1 项 assertion=pending、退出码 1，不能计通过。该运行器问题根因未定，不能仅凭最后活动用例归因于管理员逻辑。改以串行运行收集完整验收，保留并行运行器稳定性问题给 QA；不修改默认测试配置或吞掉 worker 错误。

## 最终验收

- 最终串行全量 `full-suite-serial-accepted.json`／同名 console 日志：**2684 项，2445 通过、0 失败、239 跳过**；353 个文件通过、15 个文件跳过，**进程退出码 0**，没有未终结断言、未捕获异常或报告提前生成警告。239 项既有隔离／模型分支不计为通过。
- 本轮运行环境：Windows x64、Node 24.15.0、Vitest 4.1.11。配置本机隔离 PG 的 FIX06–FIX13_DATABASE_URL，使用 `npx vitest run --maxWorkers=1 --reporter=default --reporter=json` 完整执行；没有修改默认配置来隐藏并行问题。
- 私有核验 `final-evidence-summary.json` 同时核对 JSON 每条状态、console、退出码文件，以及最终浏览器 1/1 和 15 个产品源文件哈希。浏览器批次仍为 `20261029100941148_3f51f1a2`，测试辅助修正没有改变产品源文件，不重复跑同一浏览器业务流程。
- 验收针对当前工作区；前序 PG-only 清理、语音等 dirty 保持独立，没有全量暂存或复原 SQLite。未把本地工作区结果冒充线上或独立干净构建结果。

## Standards

领取辅助和清理夹具均获得独立实际复核：0 项硬违规、0 项阻断。已核对 Vitest 实现，`waitUntil` 不吞存储异常，非空身份断言在轮询之外；清理受限随机库，真正的连接泄漏明确失败。当前六处直接领取均使用 helper，原业务断言保留。审查不替代执行验收。

## Spec

独立 Spec 初审发现 FIX-12 第六处领取遗漏，真实测试也失败；已补齐并获 39 项定向验证，Standards 复核也核对了完整六处。Spec 的其他替换结论为符合原公开契约且保留安全断言；没有把初审的遗漏改写为“初审零问题”。夹具清理另经 Spec 复核：0 项新增阻断，确认没有强杀连接、吞错或越出随机测试库范围。

## 仍开放

真实模型、线上多 Worker、端到端自然审批及发布门继续由原任务验收；本地测试辅助修正不代表生产性能或所有并发风险已排除。此前 Vitest 并行 JSON 曾出现 success=true 但断言 pending 的不完整报告，原证据保留，不计为通过；不能用本次辅助修复声称该报告器问题已定位或解决。
