# FIX-05 工具调用、结果与产物来源绑定实施记录

日期：2026-10-21。任务来源：`docs/testing/e2e-repair-task-plan-2026-10-20.md` 的 FIX-05；代码基点：`426dcdf`。

状态：本地实现、隔离受控回归、生产构建和两路审查完成。真实模型与线上 38084 尚未验收，FIX-05 的完整验收仍待完成。本轮不修改生产历史数据。

## 根因与实现范围

同一用户输入触发多个工具时，Server Loop 将相同 requestId 交给受治理工具运行时，旧执行器直接将其用作幂等键。存储层只按 runId 和该键返回旧 attempt，未核对工具名与参数，因此后续工具可能消费第一个工具的结果。另一个字符串缓存会丢失结构化结果、展示载荷及来源信息。

1. 新幂等键包含 owner、runId、requestId、工具名与规范化参数 hash。内存和 PostgreSQL 存储以及执行器均检查身份和持久化参数，阻止跨工具、跨输入、跨 owner 复用。参数 hash 与持久化后的常规 JSON 保持一致，字段顺序不影响结果。
2. 兼容旧幂等键：仅旧工具名、参数 hash、owner、runId 和持久化参数都匹配时复用；对账沿用原 attempt 的真实幂等键，已成功的旧写入不重复分发。不能证明身份完整的记录拒绝复用。
3. 前台、后台 Worker、恢复与对账统一绑定 attemptId、runId、owner、工具名及执行参数 hash。材料授权前的 requestedArgsHash 与授权后的 argsHash 分开保存，使模型请求和冻结材料执行输入都可核对。
4. 删除丢失结构化数据的 Loop 字符串缓存，工具执行统一经过持久化治理。tool_call 与 tool_result 携带 toolCallId，父任务检查当前调用、工具、owner、run、参数 hash 与绑定回执后才消费成功结果。用户事件投影只保留安全的调用与 attempt 标识，不暴露 owner。
5. PDF 工件持久化来源报告编号及内容快照 hash；消费端独立读取文件和报告，检查 owner、文件 hash、字节数、PDF 标识、下载路径、报告编号和来源快照。相同 owner 的另一份报告 PDF 也不能冒充当前目标。
6. 完整评估要求独立报告、有效正文、当前 JD 及两项明确为 true 的读回标记；再独立读取报告和 JD 校验关联及内容。报告卡展示字段必须与已核回执相同。出题要求真实非空题卡，原始材料 seed、公司、岗位、模式及展示字段均与当前输入一致。
7. 损坏或错源回执清除正文、展示载荷与模型摘要，只返回安全恢复信息。已分发且副作用不明的写入维持 reconciling/unknown，先对账，不将其记为未执行后盲重试。
8. PostgreSQL 恢复上下文再次核验已成功的绑定回执和关键产物。文件已删除或回执损坏的 attempt 不再进入 completedToolFacts 和 factRefs。先释放读取连接再验证产物，避免嵌套数据库访问占住连接。
9. 下载提示改为文件已生成、通过卡片获取，不再声称用户设备已自动下载。用户投影也拒绝三类关键工具的历史错误卡片类型。

旧 PDF 若没有可信来源元数据，恢复消费会安全失败；本轮没有自动补写其来源或改动历史记录。

## 回归与证据

测试 seam 沿用已确认的 Runtime / Worker / 工具 / 数据库外部闭环。先以失败回归确认同请求串结果、错误产物、恢复已删除工件及父任务误消费，再修复并验证。旧外部 orchestrator 测试夹具补齐调用和回执协议，拒收反例仍独立保留，没有放松生产校验来通过测试。

| 检查 | 结果 |
| --- | --- |
| 最终重点回归 | 15 个文件，210 项全部通过；包含真实 PostgreSQL 的 FIX-01/02/03/05 回归 |
| FIX-05 真实 PostgreSQL | 5 项通过；实际运行 registry、受治理运行时、后台 Worker、数据库、Chromium PDF 与正文解析 |
| 同名工具与并发 | 不同报告调用分别返回 SOURCE_ALPHA / SOURCE_BETA；PDF 正文无另一来源文本，hash 与真实字节一致 |
| 旧记录与恢复 | 旧 key 复用不增加报告数；持久参数被篡改时拒绝；文件删除后回放失败且不再作为完成事实 |
| 父任务消费 | 当前 callId/attemptId 对应结果实际进入后续模型输入；缺 binding、错参数、错 owner、错 call 均拒收 |
| 产物反例 | 下载返回 report_blocks、出题返回 resume_document、评估返回 recent_jd_context，以及同 owner 错报告 PDF、错正文卡片、错公司题卡均安全失败 |
| 类型检查 | `npx tsc --noEmit` 通过 |
| ESLint | 本轮全部源码及测试 0 errors；3 条既有 unused 警告，位于 server-runner 和 durable-orchestrator-engine |
| 全量测试 | 335 个文件，2316 项：1942 通过、103 失败、271 跳过；新增失败 0 |
| 生产构建 | `npm run build:production` 通过，包含 Web 和独立 Worker；保留既有 middleware 弃用与动态文件追踪警告 |
| 补丁检查 | `git diff --check` 通过 |

全量退出码为 1。23 个失败文件、103 项失败与 FIX-04 基线按规范化文件路径、完整用例名和重复次数逐项一致：100 项缺少 better-sqlite3 原生绑定、2 项 PostgreSQL 模式误用 SQLite、1 项 digest watermark 断言。本轮不修改这些基线问题，不将全量结果记为全绿。

真实 PostgreSQL 测试使用本机 55441 的隔离测试库，随机库只清理本次创建的目标；FIX-01 使用已有本机 fixture 库并按合成 owner 隔离。DeepSeek 响应边界受控，不能替代真实模型语义质量或线上浏览器验收。

私有证据：`.private/fix05-focused-final.log`、`.private/fix05-typecheck-final.log`、`.private/fix05-eslint-final.log`、`.private/fix05-fullsuite-final.json`、`.private/fix05-fullsuite-final.log`、`.private/fix05-baseline-comparison.json`、`.private/fix05-build-production-final.log`。基线：`.private/fix04-fullsuite-final.json`。验证产物不纳入提交。

## Standards

独立审查最终复核：无剩余阻断项。请求与执行参数身份分离、JSON 参数持久化一致性、未知副作用状态、PDF 来源快照及旧回执兼容均已核查；未发现新增硬标准违规或需要阻断本轮的判断型代码异味。审查只读，不替代全量测试。

## Spec

独立审查指出未知写入被误标未执行、PDF 来源不足、父任务未强核调用与参数、材料授权前后 hash 不同、评估卡片字段及题卡公司/岗位/模式错源风险。各项已修复并补回归，最终复核无剩余代码阻断项，未发现范围扩张。

两路审查最终剩余代码发现均为 0；真实模型与 38084 验收缺口继续保留。

## 剩余验收与下一步

- 本轮没有运行真实模型或线上 38084 浏览器验收，不能据此关闭 FIX-05 的全部验收、392 项规范或扩展 E2E。
- 未处理生产历史数据，也没有据受控模型结果宣称真实模型质量门已通过。
- 下一修复任务为 FIX-06：面试控制、状态与评分证据隔离；帮助、示例和控制消息不得污染答案与评分，结束及恢复需保持正确状态。
