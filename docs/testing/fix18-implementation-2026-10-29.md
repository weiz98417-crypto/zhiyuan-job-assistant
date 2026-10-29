# FIX-18：精确报告入口、正文读取与 PDF 验证

日期：2026-10-29。基点：`32694df`。本轮为本地实现与隔离验收，未推送、未部署，原线上问题尚未关闭。

## 实现

- 报告详情从 URL 的规范报告编号独立读取，不依赖当前列表、公司名或最近报告。选择、关闭、刷新和浏览器前后退保持同一报告身份；旧详情请求不能覆盖新选择，回包编号不符时拒绝展示。
- HTTP 详情、元数据修改、删除和 PDF 入口统一校验正整数编号及 PostgreSQL `INTEGER` 上限。`12abc`、小数、前导零、负数和越界编号返回 400；鉴权失败 401，缺失或越权 404，正文不可读 422，未知内部故障返回安全 500。
- 正文读取统一兼容 legacy 字符串块与对象块。空正文、无效根类型、坏 JSON、非法 content 类型明确失败；部分正文标出缺失板块，不冒充完整报告。页面、Agent 摘要和 PDF 使用相同规则。
- PDF 在启动 Chromium 前验证正文，阻止只有封面的空报告工件。已有正文完整进入实际 PDF；部分报告附带不完整提示，保留总分及块评分的既有待复核规则。历史坏关键词不会使搜索或 PDF 导出崩溃。
- 投递工作流的新报告入口使用 `/evaluate/reports?report=N`。追踪页按存储路径中明确的编号转换既有 PDF/legacy Markdown 链接；外部、不合法或无法识别的路径明确提示，不能按公司或静态文件名猜另一份报告。
- `get_report_detail` 不再把缺省或非法编号当最近报告。空坏正文和编号不匹配不产生报告卡片；存储异常与 HTTP 5xx/429 保持可重试，错误不暴露内部 SQL，鉴权错误单独分类。

未改变业务数据归属、评分事实或用户报告正文，未引入服务端 SQLite。

## 验收边界与证据

延续已确认的外部闭环：真实 UI 交互、鉴权 HTTP/Agent 工具、持久化结果独立读回。数据库使用本机 45441 隔离随机库；HTTP handler 测试替换认证身份，真实浏览器另走实际登录。PDF 使用真实系统 Chrome 和 `pdf-parse`，不把模拟 PDF 字节的旧单测当真实导出证据。

| 层级 | 验证内容 | 结果与证据 |
| --- | --- | --- |
| PostgreSQL + HTTP | 非法编号的读/改/删/下载、无副作用；401/404/422/内部异常分类；空坏正文无工件；同公司精确正文 | `src/__tests__/fix18-report-access.postgres.test.ts` |
| 真实 PDF | 两份部分报告与一份完整 A–G 报告；全文独立标记、SQL 已记载/不会 Python、24000–42000 元/月及中位 33000、无串报告；字节 magic、SHA、工件回读和来源编号 | `.private/fix18/targeted-final.json`，初轮定向 31/31 通过；覆盖补强后结果见下文 |
| React 页面 | 列表为空仍读深链；A 晚响应不能覆盖 B；部分报告提示；精确下载 href；非法/缺失/不可读明确反馈与重试；坏关键词搜索 | `src/__tests__/fix18-report-page.test.tsx` |
| Agent 报告工具 | principal 直读，不相对 HTTP；空正文失败；存储异常可重试且不泄漏；HTTP 503 不误判不存在；编号错配不返回正文 | `src/__tests__/server-agent-report-tools.test.ts` |
| URL / 独立 JD | fetch 边界核对 exact URL 与返回来源；真实 PG 中按 reportNum/jdId 读对应 JD，不能落到较新无关 JD；无投递不等于无 JD，读取不创建投递；新旧报告入口转换 | `src/__tests__/fix18-source-read.postgres.test.ts` |
| 真实 Chrome + Next dev + PG | 同公司两报告的精确正文/SQL、刷新、卡片选择、关闭、前后退、精确下载 href；坏正文/非法编号/缺失；受控 HTTP 503 后重试恢复 | `.private/fix18/browser-reviewed.log`：1/1 通过，批次 `20261029075127792_b35641a1`；7 个产品源码 hash 与工作区一致 |

真实浏览器未启用模型/Worker，本项没有声称验证生成能力。原 URL 测试使用边界 fetch 替身，只证明请求的 URL 与提取逻辑；不能替代线上 Session614 的真实网络来源证据。

## 红绿、审查与覆盖补强

- 初轮产品失败到修复：`access-red.json` → `access-green.json`，`page-red.json` → `page-green.json`，`tool-red.json` → `tool-green.json`。
- `source-red.json` 最初缺少隔离 PG 配置且把 URL 对象按字符串比较；后一次样本正文少于有效长度。这些是测试配置/样本错误，不计产品缺陷。修正后 `source-links-green.json` 通过；源读取产品逻辑原本已工作，本轮没有为制造红绿而修改它。
- 第一次浏览器失败于两个 `alert` 的定位歧义，保留 `browser-first.log`。将断言限定到 `main` 中的报告错误后重跑通过，没有放宽正文或错误断言。
- 新增反例真实复现坏关键词搜索崩溃、HTTP 503 被归成永久失败、报告编号错配仍返回成功：`boundaries-red.json`；补强后 `boundaries-green.json` 通过。两份部分 PDF 的坏关键词也保留真实渲染验证。
- Spec 初审发现 PG `INTEGER` 范围缺口和完整 A–G PDF 全文证据不足。编号边界反例记录在 `id-range-red.json`，修复后通过；新增完整 PDF 的各块标记、正文事实和 SHA 断言。完整 PDF 初次回读使用错的 header 名称，属于测试错误；改为真实 `X-Agent-Artifact-Id`，并先断言回执存在。
- Standards 初审：0 项硬违规、1 项非阻断重复解析建议；已让共享读取函数返回校验后的原始块，供 Agent payload/PDF 评分复用。
- 最终 Spec 增量：0 项新增实现阻断，另发现 `{broken` 经种子辅助函数编码后未真正覆盖原始坏 JSON。已先验证正常 PG JSONB 拒绝坏 JSON（22P02），再只在一次性随机库临时将正文列变为文本、注入原始坏包，核对详情/PDF 均为 422 且没有工件，`finally` 清理坏值并恢复 JSONB。初次直接向 JSONB 写坏文本的失败是正常数据库保护，记录于 `targeted-hardened.json`，不当产品缺陷。
- 最终 Standards：0 项硬违规，提出真实 PDF 测试不应写死 Windows Chrome 路径。已优先读取 `FIX18_CHROMIUM_EXECUTABLE` / `FIX09_CHROMIUM_EXECUTABLE`，否则用项目 Chromium 定位；缺少浏览器明确失败，没有跳过或模拟实际 PDF 渲染。
- 最后独立增量复核确认两项测试建议均已处理，0 项新增阻断；实际执行由主流程完成，审查不代替测试。

## 最终验证

- 补强前全量：2661 项，2422 通过、0 失败、239 跳过，`success=true`；`.private/fix18/full-suite-final.json`。
- 最终定向：5 个文件、32/32 通过，`.private/fix18/targeted-hardened-final.json`。
- TypeScript 通过：`.private/fix18/typecheck-final.log` / `typecheck-hardened.log`。定向 ESLint 0 errors、9 warnings（既有 unused/导航/文本警告及报告页 effect 状态更新建议）；最后补强测试文件 lint 无问题。补丁空白检查通过。
- 补强后全量：**2662 项，2420 通过、3 失败、239 跳过，`success=false`**；`.private/fix18/full-suite-hardened-final.json`。3 项均为 FIX-08 的 `approvedProposalAction`：恢复领取为空后读取 fencingToken，以及后两项领取了遗留 Run。FIX-18 的报告定向项保持通过；该全量不能称为通过，继续独立定位并处理 FIX-08 调度测试契约。
- 全部结果针对当前工作区，不把尚未提交的前序 PG-only 清理当本次独立提交的内容。
- 上述 3 项全量失败的后续独立排查和测试契约修正见 [FIX-08 领取回归跟进](fix08-claim-regression-2026-10-29.md)。修正后最终全量为 **2663 项：2424 通过、0 失败、239 跳过**，`.private/fix08-recheck/full-suite-final.json`；保留此处原失败统计，不用后续绿灯改写历史证据。

## Standards

最终 0 项硬违规；重复解析和 Chrome 路径两项判断性建议均已处理并独立复核。

## Spec

最终 0 项新增实现阻断；PG 整数边界、完整 PDF 正文和原始坏 JSON 覆盖均已补齐并独立复核。线上与真实模型/来源验收仍按下节保持开放。

## 保留开放

- 线上 38084 的实际关联点击、正式构建、真实登录身份隔离及原报告下载复验；尤其 Session500 的 Agent 工件交付、Session614 的真实 exact URL 来源，不能被本地替身测试关闭。
- 既有隔离环境/真实模型分支的 skip 不计为通过；FIX-08 曾出现的 Run 领取/恢复偶发失败仍由 Runtime/QA 跟进，不因后续单次绿灯关闭。
- Next.js 16.4.0 安全漏洞门禁仍阻断正式构建，本轮未升级依赖或绕过门禁。
- FIX-19 起的实体闭环、统计、记忆、账号、协作与发布任务继续按主表推进。
