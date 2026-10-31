# FIX-21：记忆事务、召回降级与擦除治理

日期：2026-10-31。基点：`535ba79`。沿用已确认的 UI、HTTP/Agent、持久化独立读回三个边界；只使用本机合成账号和隔离 PostgreSQL。本轮不推送、不部署、不处理生产历史。

## 行为与根因

| 范围 | 本轮行为 |
| --- | --- |
| 确认与纠正 | 新谓词、同谓词替代和纠正保留来源、决策与替代关系；精确重放不新增记录，chunk 持久化故障全事务回滚。纠正目标及替代回执重新核对 owner、来源、用户读取 ACL、read gate 与擦除抑制。 |
| 写决策与可见读取 | `listOpenFacts` 对外过滤无源及完整擦除抑制；内部冲突处理保留仍占唯一键的同 owner 行，受抑制内容只供本地确定性处理，不送模型。精确谓词优先进入冲突窗口，避免被新近无关事实挤出。 |
| 敏感候选 | 原有自然/结构化薪资分类和私人分区规则保留；旧 `sensitivity=none` 候选被服务端重判时，页面展示原候选正文并要求明确求职用途确认。取消不重发，确认只为原候选增加用途同意。 |
| 候选终态 | 页面验证实际候选状态与事实读回；HTTP 边界拒绝与终态相反的动作，同动作重放保留幂等。未确认、过期、已拒绝候选不能激活事实。列表只过滤过期候选，不在读取时删除证据。 |
| 召回 | embedding 429 保留 SQL/词法/实体/结构化降级和 warnings；本人有效、有源、获授权且未抑制事实才可返回。未知字符串来源筛选维持原 deny/空集合契约；非字符串参数 400，认证失败 401，事实/画像/来源读取失效 503，内部错误不出现在正文或原文日志。 |
| 页面读取 | facts、candidates、discovery 独立请求、状态和重试；一组失败不能把另一组伪装为空。依赖的读取失败时禁用写操作；旧请求不能覆盖更新读取结果。写入成功但读回失败/不符时，明确待核对，不宣告完成。 |
| 擦除与摘要 | 已取消和未经确认的失败请求不能执行删除；已确认失败可重试，完成重放幂等。取消必须验证服务端回执和保留事实。写入与擦除共用摘要重建，排除异主、跨分区、失效、无源和被抑制事实。 |

本轮在隔离库观察到两个可复现的确认 500，日志保留 SQLSTATE `23505`：一是受抑制但仍占开放唯一键的历史行未参与写决策，二是精确谓词被十条新近无关事实挤出冲突窗口。分别记录 `suppressed-conflict-red.log` 和 `predicate-window-red.log`，修复后绿灯。它们不替代原 ISS-008 的历史根因：第四批已记录并修复的五参数/四绑定 `08P01` 仍按原证据保留。本轮另用 SQLSTATE `P0001` 注入确认/纠正持久化故障，证明旧事实、候选状态、来源、决策和派生表全回滚，不将该注入误称自然线上根因。

擦除取消重放的红灯证明 `cancelled` 曾被改成 `failed`，再次确认可执行删除；本轮在确认及执行边界保留终态，并要求失败请求已有确认时间。摘要红灯证明错误分区关联及已抑制/无源事实曾进入重建摘要。相关历史影响另记 [DATA-01](data01-memory-impact-2026-10-31.md)。

## 验收记录

所有私有 fixture、故障快照、原始日志、JSON 与浏览器材料位于 `.private/fix21/`，不提交凭据或用户明细。首轮测试脚本的快照使用不存在的 `id` 排序列，属于测试环境错误，保留 `transactions-first-red.log`；修正排序后才以 `transactions-product-red.log` 作为产品首败。

本机原 `55440` 未运行，使用已有 native PostgreSQL 17 和 pgvector 建立独立 loopback 实例，初始化 `spec40_memory` 与 `spec40_memory_retrieval`；保留原测试 hostname、端口、库名 guard，没有放宽到生产或复用其他目标。修复前五个既有套件 108/108 实际执行通过：ledger 39、admission 23、retrieval 15、release preflight 22、restore witnesses 9。修复过程中新的严格来源参数校验使原未知来源 deny 分支失败，已恢复兼容并保留 `root-targeted.*` 首败证据，没有改旧断言来通过。

新增四个 `fix21-*` 文件共 62 条回归：事务/治理 11、擦除/召回 27、UI/HTTP 24；既有三个纠正用途确认 UI 测试按独立读取契约更新并保留原断言。本轮未通过新增 skip 掩盖失败。Worker 既有 retention timer 默认每小时调用全 owner 到期清理，独立清理入口的新增回归核对到期 pending 删除、未到期及已确认记录保留、删除后确认不能激活。它不证明生产 Worker 定时器已实际运行。

真实浏览器最终批次 `20261031131642289_8649676b`，使用 e2e 0.19.0 与实际 Chromium、隔离复制的 Next 开发服务，1/1 通过、退出 0，无重试或模型调用。精确验证原 7 facts/2 candidates、旧薪资取消完整快照不变、同意后私人分区及用途/来源、纠正旧失效/新源、分别重命名候选/事实表触发真实 503、另一集合正常、恢复后 canonical/source/partition 不变、取消擦除后两次确认均 409 且 13 表不变，以及其他请求已拒绝后旧 UI 确认 409 刷新为零候选且不伪成功。11 个相关产品文件与冻结副本及最终工作区 SHA-256 完全一致。原始证据见 `browser-final.*`、`browser-final-source-validation.json` 和批次目录。早一批通过后候选冲突边界继续修改，保留 `browser-first.*`，没有拿旧批次冒充最终代码。

独立 TypeScript 检查退出 0。定向 ESLint 退出 0、0 错误、2 条 effect/ref 启发式警告；不宣称零警告。真实生产构建和上线验收未包含在本轮局部检查中。

Standards 审查：0 硬违规，1 个非阻断判断——四个 API 中 SQLSTATE 提取/脱敏形状重复，后续可共用小函数以防分类漂移，本轮保留清晰的路由错误映射。Spec 审查：0 阻断、0 越界。初审曾疑过期读取不再物理清理，核对现有 Worker 定时入口后撤回，并补清理边界回归。两轴均为静态审查，不能冒充额外测试执行。

最终串行全量 `full-suite-final.json/.log/-exit-code.txt`：378 个文件中 368 通过、10 整文件跳过；2787 项中 **2656 通过、0 失败、131 跳过**，退出 0。新增 62 条全部执行通过。`verify-final-evidence.cjs` 核对 JSON 与逐断言终态、总数、退出码、无未处理异常/仍运行提示、浏览器读回及当前/冻结副本 11 个 SHA-256；结果 `final-evidence-summary.json` 为 0 未终结断言。

相较 FIX-20 的 239 跳过，本轮实际启用五组记忆专项的 108 项，不把旧跳过直接改记通过。其余 131 项保留原条件：

| 仍未执行的分支 | 项数与条件 |
| --- | --- |
| `agent-llm-scored-judge.eval`、`interview-rubric-calibration.eval` | 各 1 项，真实模型显式验收条件未启用 |
| `durable-collaboration-postgres.integration`、`spec40-runtime-postgres.integration`、`legacy-run-migration-batch.postgres` | 9 / 7 / 29 项，运行时、协作与旧 Run 迁移各自的专用 PG fixture 未启用 |
| `fix02-capture-boundary.postgres`、`fix03-private-context.postgres`、`fix05-tool-binding.postgres` | 37 / 7 / 5 项，原保护性 fixture 条件未启用 |
| `interview-postgres-checkpoint.integration`、`positioning-source-confirmation.postgres`、`profile-signal-capture.postgres`、`resume-import-boundary.postgres` | 5 / 1 / 4 / 25 项，各自隔离 fixture 未启用 |

本轮未把所有受保护测试指向同一个库，也未放宽任何隔离目标。完整套件启用 `FIX06_DATABASE_URL` 至 `FIX13_DATABASE_URL` 的随机 45441 测试库、FIX09/FIX18 的已安装 Chromium 路径，以及两个原规范 55440 记忆库。源代码在定稿后只运行一次全量；之前有界定向首败均保留，不以失败后删断言获取绿灯。

## 保持开放

本轮局部确定性回归不等同于原 392 项及扩展 279 项完成，也不证明真实模型抽取、针对性和建议质量。真实 Worker/模型、原 38084 线上复验、真实设备、完整并发故障及跨存储备份恢复矩阵继续保留独立门禁。拒信候选 494 的实际 Agent 交付与动作权限仍需 FIX-04/FIX-24 闭环，不能由直接确认函数或 HTTP 通过冒充交付。召回读取 API 既有 tokenVersion 校验缺口登记 FIX-22，认证边界 mock 的 401 断言不作为真实撤销令牌验收。

历史只读清单及真实用户逐条确认尚未执行；未自动恢复旧失效事实、未重写真实摘要或删除真实数据。Next.js 16.4.0 既有安全门和并行 Vitest worker 报告完整性问题仍开放。前序 PG-only/语音 dirty 保留，本轮只提交 FIX-21 相关文件，验收针对当前工作区，不冒充独立干净发布构建。

下一项为 FIX-22：认证、本地 owner、旧缓存与设置回执。
