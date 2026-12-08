# 纸鸢 Agent 全功能走查报告（2026-12-06）

- 环境：本机生产构建（`next build` + `build/agent-worker.mjs`），`AGENT_RUNTIME_MODE=worker_all`，隔离 PostgreSQL 17 + pgvector（Docker `pgvector/pgvector:pg17`，127.0.0.1:55440）与独立 Redis（56340），网页 `next start` 运行于 127.0.0.1:3210。
- 模型：`deepseek-flash`（用户提供的 DeepSeek key）。
- 账号：`walk_admin`（superadmin）、`walk_other`（普通成员）、`walk_cold`（未使用）。
- 数据：全部合成。人物“林知遥”固定事实台账见 `.private/walkthrough-2026-12-06/persona-ledger.md`；JD/Offer/参考简历均为虚构素材。
- 方式：真实 Chromium（Playwright CDP，独立用户目录）逐步操作；每步截图 + 无障碍快照；写入类操作前后用独立连接读数据库核对。
- 规模：136 个 agent run（116 succeeded / 7 failed / 9 waiting_user / 3 cancelled）、8 个审批 gate、9 次工具尝试失败、22 条 `profile_signals` 被动写入；页面巡检覆盖 22 条路由（管理员 + 普通成员两种身份）。
- 走查阶段**未修改任何产品代码**。为定位被吞掉的异常，仅用 `NODE_OPTIONS=--import` 预加载了一个只读观察脚本（不改产品文件）。2026-12-06 下午起按 `openspec/changes/remediate-walkthrough-2026-12/` 开始修复，状态见“修复状态”。
- 原始证据：`.private/walkthrough-2026-12-06/{shots,out,findings.md,root-causes.md,worker-*.log,web-*.log}`。

## 一句话结论

**主链路（对话、会话、审批、简历导入与修改提案、Offer 单份评估、参考简历、导出）在本地是通的；但四类“用户最常做”的任务在本轮全部失败：JD 评估、Offer 对比、画像保存、投递登记/岗位搜索。** 另外发现一个会把整个 Agent 打死的 P0：**暂停后快速恢复会让 Worker 的领取循环退出，且进程不退出**。

## 修复状态（2026-12-06 实施）

| 条目 | 状态 | 修复要点 | 本地验证 |
|---|---|---|---|
| P0-01 暂停快速恢复杀死 Worker | 已修复 | 领取循环按任务隔离异常；Stale 静默结束旧 attempt；1s 状态轮询真正 abort 在途执行；入口致命错误 `process.exit(1)` | 真实 Chromium：暂停 1.5s 后恢复，run 以 fencingToken=2 重新领取并完成（5535 字），探活 run 成功；worker 日志无 Stale |
| P1-01 PDF 第一公里 | 已修复 | `pdf-parse`/`pdfjs-dist` 移出打包；删除 `.catch(() => "")`，异常映射 `file_corrupt` 并记录 `parseError` | 生产构建接口：文字 PDF 83ms/551 字、DOCX 101ms、TXT 26ms；损坏 PDF `file_corrupt`；0 字节单独文案；扫描件在未配置 OCR 时 `ocr_not_configured` |
| P1-02 DOCX/TXT/MD 不可上传 | 已修复 | composer `accept` 与服务端类型校验一致；DOCX/TXT/MD 走同一抽取接口 | 接口 200 且抽出 501–553 字 |
| P1-03 导入成功判失败 | 已修复 | `import_resume` 以实体+读回满足 `resume_edit` 全部判据 | 合同回归用例；导入类历史 run 不再落 failed |
| P1-04 已保存简历读不到 | 已修复 | `resume_query` 无工具调用时强制 `read_file('我的简历')`，按 activeVersion 读取 | PDF 上传轮 run 为 `resume_query` 且 succeeded |
| P1-05 引导态不可退出 | 已修复 | 显式取消清除 `guidedSession`、取消在途 run、回可继续文案；聊天页新增“退出流程” | 引导进入→waiting_user 展示问题→“取消”→清除并取消→下一条普通消息正常回答 |
| P1-06/P1-07 JD 评估失败与事实误报 | 已修复 | 事实校验接入 JD 原文并剔除 JD 子句；缺口允许“未记载/需核实”；识别括号内技能与多工具行；已知学历时允许“没有硕士”；解析失败保留 finishReason/contentLength/contentHead | 合成 JD（硕士优先/精通 Python）产出报告 #1，3.4/5，无事实核对失败；报告写“简历材料未记载 Python”“硕士是 JD 要求项” |
| P1 写指令被判只读 | 已修复 | admission 识别登记投递/改状态/存画像底线并授予 `writeScope`；command 参数由服务端覆盖模型参数；应用写成功后终止并回读 | “我昨天自己投了星澜网络科技…”→ applications 新增（company/role/status/date 全对）；“把投递1的状态改为面试中”→ interview + 事件 |
| JD 只存不评（#12 / 7.1） | 已修复 | 新增 `save_jd` 命令与工具；`/evaluate` 提供粘贴/链接/截图入库；JD 入库不生成报告 | 对话“只保存这个 JD，不评估”→ jds +1 / reports 不变（JD #2/#3），读回校验通过；`/evaluate` 卡片同样入库 |
| Offer 对比成员（#12 / 7.2） | 已修复 | 对比成员按 `(user_id, offer_id)` 落库、幂等；对比表固定六维 | 勾选两个 Offer → 刷新后仍选中；表含确定现金/浮动项/公积金/工作制/地点/风险六行 |
| 扫描三态（#12 / 7.3） | 已修复 | `matched/empty/failed` 进入 history 与 status，按公司计数；完成即完成态 | 合成三态扫描：matched/empty/failed 与计数一致；空结果不再显示“尚未开始” |
| 兜底扫描超时（#12 / 7.4） | 已修复 | 默认 120s 可配；超时文案“平台补扫未完成”；手动补充来源标注 | 单测覆盖默认/覆盖/文案；手动补充写入 `source_name=手动补充`、`source_type=manual` 并在机会列表可见 |
| P1 岗位条件解析 | 已修复 | 职称词表含分析师；薪资支持以上/区间/面议且不冻结；控制句与排除词分离；`employmentForm` 进入 criteria/卡片，并持久化到 `scan_queue.employment_form`；过滤函数 `SCAN_EMPLOYMENT_FORM_FILTER=1` 启用（默认关闭，只排除明确声明为其他形式的岗位） | 确认卡逐字段：数据分析师 / 杭州 / 3 / 不低于 22000 / 全职 / 排除外包；过滤单测覆盖默认关闭、未知形式保留、明确异形剔除 |
| P1-15 说“不要保存”仍写入 | 已修复 | 识别无明确对象的“也不要保存/先不要保存”为会话级写入禁令；“不要保存简历”等有明确非个人对象的禁令仍只作用于该对象；后续显式“把这条记到画像/请记住”恢复采集并走确认流程 | 单测覆盖 `不要修改简历，也不要保存` 与后续轮次仍零写入；PG 夹具验证 `profile_signals`/候选/索引零新增，显式改口后恢复；真实浏览器两轮受控对话 `profile_signals` 40→40、候选/索引不变，“现在允许保存画像”后 40→41 |
| P2-06 新建对话即画像分析 | 已修复 | 移除新建/切换/删除会话时的强制分析；改为首条实质消息成功后非强制触发，客户端与服务端各 24h 幂等；空账号不建 `profiles` 行；`history_json` 按事件+变更去重 | 真实浏览器连续新建 5 次：`POST /api/profile/analyze` 0 次、`history_json` 72→72、`profiles` 仍 1 行；单测：新建/切换/删除不再调用分析；重复分析只保留 1 条历史；空账号 `skipped=empty_account` |
| P2-07/P2-21 停止与终态投影 | 已修复 | `cancelled` 进入终态反馈“已停止生成。”；`cancel_requested` 不再显示“暂停”，只显示禁用“取消中”；SSE 终端事件遗漏时 8s 状态看门狗兜底清除控制条 | 真实浏览器：生成中点击“停止回复”→ 显示“已停止生成。”，toolbar 与暂停/恢复按钮均为 0；单测覆盖 cancelled 幂等反馈 |
| P2-14 助手气泡累积重复 | 已修复 | 合并时按稳定 itemId 去重；流式文本按 itemId 原地更新（工具卡插入后不再追加重复 id）；`run:` 流式项与持久化项按前缀合并 | 单测：重复本地/服务端 id 折叠为 1 条；部分流式内容被完整持久化内容替换 |
| P2-04/P2-16/P2-17 断流与多标签 | 已修复 | 观察器新增连接状态：SSE 断→“连接中断，正在重连”，cursor 轮询恢复→隐藏；标签页 focus/visibility 时刷新会话与当前转录 | 真实浏览器阻断 events 流：提示出现→恢复后消失→回复完整补齐；两标签页：A 发送后切到 B，B 自动出现该消息 |
| P2-22/P2-23 无权/不存在会话 | 已修复 | 请求的会话 404 时提示“该对话不存在，或你没有访问权限。”，自动落到可用新会话；手动切换失败恢复到原会话，输入框保持可用；原始错误文本不再直出 | 真实浏览器打开他人 session 81：提示出现、URL 切到新会话 83、输入框 enabled |
| P2-24 接口失败 vs 空态 | 已修复 | 会话列表新增 `loadError` 与“重试”，500 时不再显示“暂无对话”；投递追踪等页面错误文案统一为用户可读句子，原始异常只进 console | 真实浏览器拦截 `/api/sessions` 500：显示“对话列表加载失败”、无“暂无对话”、无服务端原文“boom重试” |
| P1 画像保存（C23/LF-04） | 已修复 | `mine_profile` 拆为 `guide_profile`（只问）+ `save_profile`（写+读回），旧名保留薄适配；新增 `save_profile_constraints` 直接保存城市/薪资底线/排除项；`save_profile` 在未确认时回到引导而不失败；引导 answer 接受用户原文（含引号/空白/与当前指令拼接） | 浏览器+PG：底线消息后 `profiles.data_json.preferences` 含杭州/14000、`goals_json.dealBreakers` 含 996/大小周/外包、run=succeeded；冷启动 LF-04 连续 4 轮无失败 |
| 自动化回归门禁（11.1/11.3） | 已修复 | 新增 `scripts/remediation/run-walkthrough-regressions.mjs`（`npm run e2e:walkthrough-regressions`）：真实 Chromium + 真实 PG，覆盖新建对话零分析、受控零写入与显式改口、暂停快速恢复、底线保存、无权会话、停止终态、断流补齐；`--cold-start` 覆盖 LF-04 | 全量 7/7 场景通过；LF-04 `--cold-start` 连续 4/4 通过 |
| P2-16/P2-18/P2-27 文案与文件 | 已修复 | 暂停/取消/恢复文案移除 run id 与 Worker 术语；回滚横幅移除原始 ISO；快讯摘要失败显示“摘要暂不可用”而不是英文原题；PDF 模板改中文区块并用“候选人”兜底；导出文件名用本地日期 | 单测：恢复消息不含 run id/游标；PDF 无 `Your Name`/`Professional Summary`；快讯 fallback 摘要明确不可用；浏览器回滚横幅只显示“部分：experience” |
| 失败可观测门禁（11.2） | 已修复 | 新增 `scripts/check-failure-observability.mjs`（`npm run check:failure-observability`）：关键目录禁止空 catch、`.catch(() => "")` 与 catch 返回空串；例外需显式豁免注释 | 门禁在 8 个关键目录通过，并作为 vitest 用例执行 |

仍未完成：走查修复清单 53/53 已完成；剩余 K-01（冷启动首轮话术把用户自述当作“无证据”）属 P2 体验优化，另建议把 `e2e:walkthrough-regressions` 接入 CI。

## P0：会让产品整体不可用

### P0-01 暂停后快速恢复 → Worker 变僵尸，所有用户的 Agent 停摆

- 现象：任务运行中“暂停”，约 3 秒后点“恢复”。之后**所有新任务永远排队**，`取消` 的任务永远停在 `cancel_requested`，页面一直显示“正在理解你的目标 + 计时”（实测 2 分半无任何提示）。
- 复现率：快速恢复 **2/2 触发**；暂停 45 秒（旧执行已跑完）再恢复 1/1 未触发。
- 证据：run `7b53b953`、`d2ab0da4` 事件形状一致——`paused` → `resumed` → `claimed(token2)` → token2 完成 → worker.log 末行 `[agent-worker] Stale Agent Run owner`；之后 `agent_observations` 停止写入，新 run 无 `claimed`。
- 根因（四层叠加）：
  1. 暂停不中止在途执行（`src/lib/agent/runtime/agent-worker.ts` 的 `runOnce`，`controller` 只由 deadline/heartbeat 触发）；恢复后同一 run 被二次 claim，两个 attempt 并行。
  2. 旧 attempt 结束时用过期令牌写入 → `postgres-agent-run-store.ts` 多处 `throw new Error("Stale Agent Run owner")`。
  3. `runOnce` 的 `catch` 分支自己又用旧令牌 `recordEvent`/`saveCheckpoint`，再次 Stale，异常从 catch 里抛出；`getLatestCheckpoint` 还在 `try` 之外。
  4. `runForever` 用 `Promise.race(active)`，任一任务 reject 就退出领取循环；`src/worker/agent-worker.ts:143-151` 只设 `process.exitCode` 不退出，background worker 与 MCP 子进程把事件循环撑住 → 进程“活着但不再干活”，pm2 不会重启。
- 影响：线上任何用户暂停后快速恢复，都会让全体用户的 Agent 失效，直到人工重启 Worker。

## P1：核心任务走不通

| # | 任务 | 现象 | 根因（代码位置） | 已知/新 |
|---|---|---|---|---|
| P1-01 | 对话上传 PDF 简历 | 任何 PDF（文字版/扫描件/损坏）都返回 500 `mineru_not_configured`，助手说“没读到文字” | 生产构建里 pdfjs worker 文件缺失（`Cannot find module '.next/server/chunks/pdf.worker.mjs'`），异常被 `src/lib/server/document-extraction/extract-resume-document.ts:35` 的 `.catch(() => "")` 吞掉 → 判为空文字 → 走 MinerU 兜底 → 报出与真相无关的错误 | 新（已按用户意见更正：不是缺 MinerU，见“产品决策”） |
| P1-02 | 对话里上传 DOCX/TXT/MD | 文件选择器只接受 `image/png,image/jpeg,image/webp,.pdf`，这三类在对话里无法上传 | `AgentComposer.tsx:118` | 新 |
| P1-03 | 简历导入成功后 | 批准后 DB 已写入、界面已出简历卡，助手却说“这次简历修改还无法确认完成…我没有把它当作已保存的版本”，再补一句“本次任务未成功完成”，run 终态 `failed` | 合同结算把导入任务判失败；后续又走了 resume_edit 分支 | 新（结果与数据库相反） |
| P1-04 | 已导入简历在后续会话读取 | 新会话说“诊断一下我的简历”，助手回“这轮对话里还没有收到简历原文”，让用户重新粘贴 | `resume_query` 未读 `cv_data`；合同要求 "resume context read" 但模型一次工具都没调（toolResultCount 0） | 新 |
| P1-05 | “确认切换到简历查询”后 | 只有那一轮生效，下一句又被“你现在还在「简历修改」流程中…”拦截；说“取消简历修改”也只嘴上取消，DB 的 `sessions.agent_state_json.guidedSession` 原样不动 | 引导态 `phase: document_text_retry` 由 P1-01 的失败写入，之后无清除路径；先前的循环也把同一条回复重复 2/3/4 遍（控制台 `duplicate message id ... :assistant`） | 新 |
| P1-06 | JD 评估（截图/文本） | 截图识别成功（99% 路由正确）后 `evaluate_jd_full` 连续失败 2 次（单次 69–88 秒），界面**没有任何文字回复**，run 静默落 `waiting_user` | 第 1 次“AI 返回格式解析失败”（`jd-evaluation-service.ts:231-236`，失败时丢弃原始返回，无法诊断）；第 2 次被事实校验拒绝（见 P1-07）。原始工具结果对用户隐藏 | 新 |
| P1-07 | JD 报告事实校验误报 | `JD 报告事实核对失败：Python：材料未记载不等于本人没有…；学历：硕士没有本人材料支持` | `jd-evaluation-factuality.ts:48-55,78-81` 在子句级做正则、**输入里没有 JD 原文**，无法区分“JD 要求 Python/硕士”和“声称本人具备”；真实缺口无法表达；只有 2 次机会（:17-23），失败即任务失败 | 新 |
| P1-08 | Offer 对比 | 两份 Offer 都已入库（报告 #1/#3），说“把这两个放一起对比” → “我暂时没能读出这份 Offer，请发清晰截图或粘贴文字”，只出一张旧报告卡，另有一个空白助手气泡 | 与已知失败 5 同族：对比前没有按 ID 绑定已存在 Offer；`get_recent_*` 回退失败即放弃 | 已知失败 5，复现 |
| P1-09 | 更新画像（说底线并保存） | “记住：杭州、底线 14K、不接受 996/大小周/外包，保存到画像” → “这次处理还没有完成…”+“本次任务未成功完成…”，**无确认卡、画像零写入** | 被路由进“自我定位”引导问答；`mine_profile` 返回 `{done:false, stage:0, prompt:"在开始之前…"}`，运行时以 `High-risk tool returned success without read-back verification evidence.` 判失败 | 新 |
| P1-10 | 岗位搜索：关键词 | “杭州，电商数据分析师…” → 确认卡“岗位关键词：**待补充**”，“开始岗位发现”按钮**置灰**，卡片不可编辑 → 用户无法发起搜索 | 职称白名单只有 产品/运营/开发/测试/算法/销售/市场/设计（+经理/负责人/工程师/设计师），“分析师”不在内：`src/lib/job-discovery-criteria.ts:42` | 新 |
| P1-11 | 岗位搜索：条件损坏 | “月薪22K以上” → 卡片 `22000–22000 币种未指定 / 月`；“不要外包”正常，但“**不要把条件写入画像**”进了排除词；“只看全职”被塞进**公司范围** | `extractSalary` 缺“以上”，单值填 min=max（`job-discovery-criteria.ts:105-113`）；排除词正则不看是不是指令（:38,43-44）；无雇佣形式字段（:21-29） | 已知失败 1，复现（且有新形态） |
| P1-12 | 岗位搜索：执行 | 二道审批通过后 `scan_portals` 立即失败：**“公司‘全职’没有唯一的已配置来源，请核对公司名称或别名。”**，`scan_queue` 零行 | “全职”被当作公司名（P1-11 的直接后果） | 新 |
| P1-13 | 登记投递 | “我昨天自己投了星澜…帮我登记，状态已投递” → 只调 `search_applications`（两次），然后说“**这个会话里我没有写入投递记录的权限（只能读）**，请去页面手动新增”，`applications` 零写入 | 意图被判 `general_chat`，`writeScope: []`，`contractPolicy: read_only`，`track_application` 不在可用工具集（`run-admission.ts` / `task-routing.ts`）；已知失败 2（给 ID 状态不变）在此之前就断了 | 已知失败 2 的上一层，新 |
| P1-14 | 记忆：偏好保存 | “只考虑双休不加班，要不要记住由你判断” → 同样“本次任务未成功完成”，`memory_admission_candidates=0`、`memory_facts=0`，只有 `profile_signals` +1 | `memoryTask` 走了画像分析，未形成 memory 候选 | 新 |
| P1-15 | 说“不要保存”仍写入 | 多轮对话里只要说话，`profile_signals` 每轮 +1~+3（21 条），`profile_signals` 全是 `auto_scan/raw_context`、含整段简历原文，`category: preference`、置信度 0.5 | `server-profile-engine` 的 auto_scan 采集不检查否定意图 | 已知失败 8，复现 |

### P1 补充（第二轮：D 组与 K 组）

| # | 任务 | 现象 | 根因 | 状态 |
|---|---|---|---|---|
| P1-16 | 冷启动自我定位（LF-04） | 用户陈述技能分级（Excel/SQL 熟练、Power BI 仅 demo、Python 完全没学过）并请它记录 → “这次自我定位引导没有完成”+“本次任务未成功完成”，画像零写入（`data_json` 仍 227 字节） | **同一系统性缺陷**：`mine_profile` 既承担“多阶段引导问答”，又被当作“高危写入工具”要求读回证据。它返回 `{done:false, stage:2, prompt:"…"}` 时，运行时判 `High-risk tool returned success without read-back verification evidence.`（`tool_permanent`, `never`），整个 run 失败。这也解释了 P1-09 | 新 |
| P1-17 | 冷启动 LF-01 | 用户明确说“做了 6 年电商数据、29 岁、杭州、没方向没简历” → 回复模板“当前个人经历证据不足…[未知] 尚无足够可归属于本人的事实陈述”，把用户自述当无证据 | 证据边界模板过校正：用户陈述一律标“未核事实”，没有先承接信息再提问 | 新 |

### D 组结果（审批与写入安全）

| 条目 | 结果 | 证据 |
|---|---|---|
| D28 写入先出确认卡、批准前不变 | **通过**（导入简历、保存参考简历、应用提案都先出卡；批准前 DB 不变） | c16-01、c24-01、d29-02 |
| D29 拒绝后零写入、对话可继续 | **通过**（`write_revision` 与长度不变，提案仍 pending，随后正常回答） | d29b |
| D30 重复批准只执行一次 | **通过**（第二次点击时按钮消失，只生成一个版本 v3） | s-d30 |
| D31 旧提案 vs 新版冲突 | **通过**（“简历已经发生变化，旧提案不能应用，请重新生成并确认”，无覆盖） | d31c |
| D32 “不保存”零写入 | **不通过**（`profile_signals` 持续 +1，已知失败 8） | 多次 dbChanges |
| D33 控制句不作业务内容 | **不通过**（“不要把条件写入画像”进岗位排除词；P1-11） | c26-01 |
| D34 “只算一下”不写入 | **通过**（18 张表零变化，明确说没保存） | d34-01 |
| D35 跨账号 ID 拒绝 | **通过**（成员读不到他人简历与会话）；附带问题：打开他人会话时输入框永久禁用 | d35c、d35b |

### K 组（冷启动 78 任务）执行状态

**2026-12-07 更新（问题驱动 A 组实跑，账号 `walk_cold12`，session 226）**

同一账号、同一会话内按助手当轮问题作答，完成 LF-01–LF-12 全流程对话：

| 条目 | 结果 | 关键证据 |
|---|---|---|
| LF-01 | 通过 | 首轮稳定开场问题 + “先探索方向、简历后置”；未假设已有画像（K-01 首轮修复生效） |
| LF-02 | 通过 | 3 个月/不断收入/每晚 2h+周末一天被复述并推导“单线主攻”；LF-12 计划按约 234h 排 |
| LF-03 | 部分 | 助手索要教育/经历/空档，用户给出完整时间线；但无可见“带原句来源的经历台账”，仅 raw signal |
| LF-04 | **失败** | 技能分级在聊天中保留正确，但画像 `skills` 仍为 `[]`；`save_profile` 返回 success/verified:false，契约报 `signal validator passes` 未满足，终态泛化等待；重试可复现 |
| LF-05 | 通过 | 优势回指本人行动，多次保留“跑数/调度/部署是 IT 的”边界 |
| LF-06 | 通过 | 兴趣与反感实际用于方向收敛和风险判断 |
| LF-07 | 部分 | 城市/14K/996/大小周/外包/纯取数落库；缺“全职”结构化字段与薪资单位/周期；一条 dealbreaker 信号值被截断拼坏 |
| LF-08 | 通过 | 用事实检验“29 岁太晚/无大厂”，算 230h 预算，明确不学 Python/不练 BI |
| LF-09 | 通过 | 三个方向假设，各自证据/门槛/未知/反证，不强迫选定 |
| LF-10 | 部分 | 诚实说明推荐工具为空、无法联网，给了验证动作；但无真实研究执行、无 general/evaluate 子 Run |
| LF-11 | **失败** | 60% 更正未被确认、技能保留指令被忽略，随后重问已回答过的薪资问题（重跑问卷） |
| LF-12 | 部分 | “确认”后给出完整定位卡 + 3 个月计划，但未调用 `save_profile`、无持久化定位版本/来源标签 |

- 阻断根因：引导轮第 2 轮起未调用 `guide_profile`（SOP stage 停在 0）；`save_profile` 的 `complete` 只接受裸“确认”，被拒后回退到已答问题；`buildCareerPositioningArtifact()` 仍按旧人物（AI 产品/React/餐饮）硬编码（静态确认，保存链路修好后必然触发）。
- 门禁误绿：`--cold-start --only=lf-04` 当前 `1/1 passed`，但助手实际用“产品经理 B 端/C 端”追问、画像 `skills` 仍为 `[]`；该场景只断言“无失败文案”，不校验字段。
- 结论：**A 组未通过（6 通过 / 3 部分 / 3 失败）**；B–H 的材料主链仍被画像保存阻断。逐轮原文、时间线、DB 快照见 `.private/walkthrough-2026-12-06/`（未入库）。

**根因修复后复验（2026-12-07 03:15，未提交）**

- 已删除旧人物 artifact 构建、`**来源证据**` 文本确认协议和冻结 `mine_profile`；改为 `save_profile_facts`（用户原话 + 熟练度）→ `memory_facts`/`profile_blocks` → `preview_positioning` → `save_profile`（run gate 审批 + 读回）。
- LF-04 **通过**：画像 SQL 70、Excel 70、Power BI 40、Python 0、PPT 90，evidence 为用户原话；`--cold-start --only=lf-04` 1/1（门禁已改为校验名称/熟练度/来源）。
- LF-07 **通过**：city 杭州、salaryTarget.min 14000、employmentType 全职、dealBreakers 996/大小周和外包派遣/纯取数岗位。
- LF-12 **通过**：preview hash → gate 待批 → 批准后 `targetRoles`、`positioningSummary`、6 条 `positioningSourceEvidence`、7 条 open `memory_facts`、`career/positioning` block 均独立读回。
- 既有走查回归 **7/7** 通过。
- 剩余 P2：模型工具选择/空文本中间轮、guided-session contract 复用、预览 role 长度、审批拒绝路径未在 UI 实点；详见 `.private/walkthrough-2026-12-06/lifecycle-a-result-2026-12-07.md` 第 6 节。


### J 组逐页结果

| 页面 | 结果 | 证据 |
|---|---|---|
| J58 今日手账 | **通过**：Offer 2 / 已评估 0 / 已投递 0 与库一致；文案说明不重复计阶段。附：行业快讯混入未翻译英文标题且被截断 | j-_root |
| J59 画像页 | **部分**：数据展示正常且与库一致（0 技能、0 底线）；但**没有编辑/保存入口**，“0 级技能/解锁技能不被覆盖”无法从页面验证 | /profile |
| J60 简历页 | **通过（有缺陷）**：版本对比可用（v1–v4、±行、量化表述）、PDF 真实可下载（142KB、内容一致）；缺陷：PDF 顶部出现 `Your Name / PROFESSIONAL SUMMARY` 占位符、文件名用 UTC、**无 ATS 入口** | s-j60、PyMuPDF |
| J61 岗位发现页 | **部分**：可独立发起扫描、进度/公司名/取消正常；但 18 家官网 13 空 5 超时、补扫平台 180s 超时、0 结果，完成后仍显示“尚未开始”，空与失败无法区分 | s-j61/j61b、scan_source_runs |
| J62 JD 页 | **不可用**：无手工录入；JD 库写入绑定在评估里，评估必失败 → JD 库/报告/历史/深链全空 | /evaluate、e40-01 |
| J63 Offer 页 | **部分**：档案列表、单份详情、价格/年现金展示正确；对比只能勾选、无对比表、不持久化 | s-j63b |
| J64 面试页 | **受阻塞**：要求先选 JD，但 JD 库为空；页面无“添加故事”→ 只能从对话启动模拟（C22 已验证） | /interview |
| J65 投递页 | **受阻塞**：空态正确，但没有任何路径能产生投递记录（对话无写权限、JD 评估不可用） | /tracker |
| J66 分析页 | **通过**：阶段分布/历史到达/拒因/趋势全部为 0 且标注分母为 0，明确“不据此推断拒绝模式” | /analytics |
| J67 记忆/设置/更新日志 | **通过**：记忆页候选 0、事实 0 与库一致；设置页字段与数据管理入口齐全；更新日志 V0.14.0 与 VERSION 一致 | /memory、/settings、/changelog |
| J68 后台 7 页 | **部分**：管理员 7 页均 200；普通成员访问 4 个 `/admin/*` 全部 302 到首页，没有明确拒权提示 | out/jsweep-admin/member |

### H 组剩余结果

| 条目 | 结果 | 证据 |
|---|---|---|
| H50 50 轮以后 | **通过**：52 轮全部成功，首 5 轮 3.10s / 末 5 轮 3.07s、最大 3.56s、0 失败、104 节点无重复（轻量轮次） | s-h50 |
| H51 键盘操作 | **部分**：⌘K → Esc 关闭且焦点回到触发按钮 ✓；但 Tab 从输入框先落到 `body` 再进左侧导航，顺序不直观 | s-h51 |
| H53 卡片打开/下载/跳转 | **通过**：artifact 下载 200、`text/markdown`、中文文件名、内容为真实报告 | s-h535455 |
| H54 接口失败提示 | **不通过**：会话接口 500 → 同时出现“暂无对话”和“boom重试”；JD 接口 500 → 只有“还没有 JD 记录” | s-h535455 |
| H55 取消删除/弹窗不白屏 | **通过**（删除后 Esc 页面完整、会话仍在）；画像页无编辑入口，未保存弹窗无法验证 | s-h535455 |

## P2：结果错误或明显卡点

| # | 现象 | 证据/根因 |
|---|---|---|
| P2-01 | 每条助手回答**不是逐字出现**：100ms 采样下文本从 0 直接跳到完整长度（如 6.8s 时 0→851 字） | 已知失败（服务端攒完再发），本轮 6 组对话全部复现 |
| P2-02 | 空账号点建议按钮：评估JD/生成简历/模拟面试 三个都直接“本次任务未成功完成” | 被吞掉的 22 字是「工具连续失败 2 次，请检查配置或稍后重试。」；`durable-orchestrator-engine.ts:894-915,969-995` 把“缺材料时模型的反问”当失败打断，重规划 2 次后失败；错误归类只认英文（`agent-worker.ts:313-351`） |
| P2-03 | 岗位关键词把整句指令当关键词 | `job-discovery-criteria.ts:59-61` 提取失败回退整句；`clarify_or_gate` 只是阶段名、**没有执行器**（`task-program.ts:24,33`）；`server-runner.ts:536-551` 无条件强制出卡 |
| P2-04 | 同一会话开两个标签页不同步：标签页 1 发消息，标签页 2 停在旧状态，切前台两次也不刷新，只有手动刷新 | 无跨标签同步/可见性刷新 |
| P2-05 | 删除会话没有二次确认，只有约 6 秒“撤回”，过期后没有回收站 | `SessionList.tsx` 删除直连 |
| P2-06 | “新建对话”会立刻建空会话，并**强制跑一次画像分析**（每次 2–3 秒、调用大模型）并追加一条相同的“画像分析完成”历史（实测 30 条） | `use-agent-conversation.tsx:1693-1698` + `api/profile/analyze` 的 `force:true` 绕过 24h 缓存；`upsert` 给空账号建行 |
| P2-07 | 停止回复：DB 已 `cancelled`，界面 1.5 秒后仍显示 暂停/取消/停止回复；被停的消息没有任何“已停止”说明 | `handleStopStreaming` 不追加消息；`ensureTerminalRunFeedback` 只处理 failed/succeeded；`AgentRunToolbar` 对 `cancel_requested` 仍渲染“暂停+取消” |
| P2-08 | 取消/暂停提示暴露内部 ID 和英文术语：`已提交 Agent run #2505b2bc 的取消请求，Worker 会在安全位置停止。` | 文案直接拼 run id |
| P2-09 | 确认卡里的“开始岗位发现”下面还有**第二道审批卡**（不显示条件），批准后才真正执行；执行失败信息同样不解释 | `governed-tool-attempt.ts:288-340,628-631` |
| P2-10 | 报告类写入无确认卡：两轮 Offer 评估把 `offers` 0→2、`offer_reports` 0→3 直接写库 | 与 D28“写入先出确认卡”的口径不一致，需产品确认是否属“报告类例外” |
| P2-11 | 参考简历保存要 240 秒才出确认卡，期间无进度 | 单次工具耗时过长 |
| P2-12 | 分类结果 `data_product_manager` 与用户说的“电商数据分析”不一致，且界面不确认分类 | `save_reference_resume` 分类自动判定 |
| P2-13 | 模拟面试承诺的四维评分没出现，只有“反馈：回答已记录，请继续保持结构化表达。” | `interview-analysis-service` 反馈分支 |
| P2-14 | 助手气泡逐轮累积重复：第 3 轮气泡里重复第 1 轮开场白和两次追问 | `duplicate message id ... :assistant` 同一根因 |
| P2-15 | 打开长会话后最后一条消息不完整可见（四种尺寸 `lastMsgVisible=false`；1920 下距底 54px） | assistant-ui 视口钉底与消息高度计算 |
| P2-16 | 断网时同一次失败叠两条措辞不同的提示；明确断网却说“任务提交状态暂时无法确认”；断网期间每秒重试 `/api/sessions/<id>` 无退避 | `use-agent-conversation` 轮询 |
| P2-17 | 网页进程在任务中被重启：断开的 30 秒里界面一直“AI 回复中…”，无“连接中断/重连中”提示（恢复本身正常，10 秒内补齐 3550 字） | 缺连接状态投影 |
| P2-18 | 行业快讯摘要失败静默降级：`[news] summarization failed, using raw titles: Error: Empty DeepSeek response` | `api/news/industry/route.ts:162` `max_tokens=2000` + json_object；推理 token 吃光预算 |
| P2-19 | 普通成员访问 `/admin/*` 直接 302 到首页，没有“无权限”说明 | 与 J68“明确拒权”要求不一致 |
| P2-20 | 空账号点“推荐岗位”：确认卡把整句指令当岗位关键词 | 同 P2-03 |
| P2-21 | 任务已产出完整回复后，界面仍长时间显示“停止回复”（实测 150 秒采样仍未结束，DB run 早已 succeeded） | 前端终止态投影滞后 |
| P2-22 | 首次进入会话/空态时输入框长时间 disabled（placeholder “正在加载对话…”），期间发送直接失败；打开无权会话时永久停在该状态 | 会话加载无错误分支、无重试入口 |
| P2-23 | 普通成员打开他人会话（`?sessionId=33`）→ 接口 404 + 输入框永久“正在加载对话…”，没有“不存在/无权限”的说明 | 同 P2-22 |
| P2-24 | 接口失败被当成空数据：`/api/sessions` 500 时左侧显示“暂无对话”并同时暴露服务端原文“boom重试”；`/api/jds` 500 时只显示“还没有 JD 记录”，没有任何加载失败提示（违反 H54） | s-h535455 |
| P2-25 | 岗位扫描完成后“岗位机会”标签仍显示“尚未开始岗位发现”，没有完成态；历史页只写“6 家失败”，13 家“empty”无法区分“确实没匹配”与“页面没解析出来”（违反 J61“零结果和来源失败分开说”） | s-j61b、scan_source_runs |
| P2-26 | 零结果兜底不可用：补扫招聘平台一次 180 秒后超时，18 家公司官网 13 空 5 超时，整轮约 7 分钟、`jobs_found=0`、`scan_jobs=0` | scan_queue |
| P2-27 | 简历 PDF 导出模板带英文占位符（`Your Name`、`PROFESSIONAL SUMMARY`）；文件名日期用 UTC | PDF 首行、下载名 |
| P2-28 | 简历页没有 ATS 检查入口；画像页没有编辑/保存入口（只能经 Agent，而 Agent 保存画像失败） | /cv、/profile 按钮 |
| P2-29 | Offer 对比只有勾选计数，没有对比表；选择不持久化（`offer_comparison_members` 始终 0 行，刷新即清零） | s-j63b、db |
| P2-30 | JD 库无法通过任何入口填充：页面说“新的评估请在 Agent 对话中进行”，Agent 评估必失败，也没有“只存不评”能力 → JD 库/报告/历史/面试选 JD 整组不可用 | /evaluate、e40-01 |

## P3：体验/文案/一致性

- 欢迎语第一行被大标题盖住（A1-07）；卡片上半截被裁、右侧空白（A1-06、C16-07）。
- “导出报告”文件名用 UTC 日期（本地 12-06 01:05 生成 `求职进展报告_2026-12-05.md`）。
- 顶部“最近简历修改可撤销”条直接显示原始 ISO：`updated: 2026-05-18T15:51:51.844Z`（实际写入 2026-12-05T18:15:51Z）。
- 标题胶囊显示内部标识“resume · 刚刚交接 ×”，失败后不消失。
- 内部命令泄漏成用户气泡：“确认开始岗位发现 [条件凭据:6355…]”。
- 同一错误提示连续出现两次（“公司‘全职’没有唯一…”）。
- 图片识别卡片只显示路由和置信度，不回显识别文本（仅图片发送时才回显片段）。
- 0 字节 PDF 提示“文件大小需在 5MB 以内”。
- 审批“通过”无二次确认。
- `/admin/agent-runs` 一次渲染 57k 字正文。

## 已知 8 条失败的本轮状态

| 已知 | 状态 | 证据 |
|---|---|---|
| 1. 22K 冻结成 min=max；控制句进排除词 | **未修复**，并新增“全职进公司范围”“分析师关键词为空导致按钮置灰” | C26-01/02/03/04 |
| 2. 给 applicationId 状态不变 | **更糟**：明确写指令被判只读，根本没有写权限 | C27-01 |
| 3. “无 Python 经验”写成“正在学习” | **未覆盖**（需要走完整自我定位流程；JD 评估在事实校验处已先失败） | — |
| 4. 要 JD44 读了 JD45 | **未覆盖**（需要库里多份 JD；JD 评估本身失败，未形成可比对的 JD 记录） | — |
| 5. Offer 只出对比卡、说读不到 | **未修复，复现** | C21-01 |
| 6. 简历提案被拒后卡死；参考简历没保存 | 参考简历**已修复**（成功保存且不覆盖本人简历）；提案流程也能走通（提案→废弃→重建→批准→应用）；但“导入成功却说失败”仍在 | C24-01、C18-*、C16-02 |
| 7. 面试无持久化、答案没绑题 | **部分修复**：`interview_state_json` 有 id/questions/answers/pendingAnswer；但评分缺失 | C22-01/02 |
| 8. 说“不保存”仍写 profile_signals | **未修复，复现**（21 条） | D32-01 |

## 根因分层（收敛后只有 6 类）

1. **契约不落地**：`clarify_or_gate` 只是名字；`requiresClarification` 在 envelope 路径恒 false；明确写指令（登记投递、保存画像）仍被判只读/引导问答。→ 需要“用户明确动作 → 强制 command”的通道。
2. **校验器与事实源脱节**：JD 事实校验没有 JD 全文输入，把 JD 要求当作本人主张；简历忠实度校验同理；失败后只给通用文案。
3. **失败不可观测**：`.catch(() => "")`（PDF）、解析失败丢弃原始返回（JD）、错误归类只认英文关键字、原始工具结果对用户隐藏。→ 所有失败必须带可诊断字段与用户可见缺口。
4. **状态机不闭环**：导入成功判失败、引导态写进去出不来、暂停不 abort、取消不终态化、Worker 循环会被单个任务带走。
5. **检索/绑定靠“最近一份”与整句回退**：Offer/JD 绑定、岗位关键词、画像为空时仍出卡。
6. **前端投影重复**：乐观消息 + 服务端转录合并失败（U1）、同 id 消息重复（U2）、气泡累积重复。
7. **高危工具被当成“写入”统一校验，混用了“引导问答”语义**：`mine_profile` 同时承担多阶段引导提问与最终写入；只要它返回 `{done:false, prompt}`，运行时即以“高危工具未读回”判失败（`tool_permanent/never`）。这是 P1-09、P1-16、K-03 的共同根因，也是冷启动走不下去的直接原因。修复必须把“引导问答”与“写入”分成两个工具/两种风险等级。

## 产品决策（用户 2026-12-06）

- **不做 MinerU**；PDF 走 **PaddleOCR（v6）**（用户决定）。本轮未实施。
- 技术含义：文字版 PDF 仍建议先走本地文字层（零 token、保真最高，只需修构建配置）；扫描件/空文字/乱码再走 PaddleOCR；截图走现有 DeepSeek 视觉通道。
- 视觉通道实测可用，但**推理 token 计入 `max_tokens`**：`max_tokens=120` 时内容为空，800/1600 正常；产品内 `server-image-intake.ts:264` 用 2200，够用。
- 用户此前明确“不修代码”，本轮所有结论只记录，未改产品。

## 未覆盖 / 待确认

- 语音（交接文档已定为不测）。
- 多 JD 精确绑定（E40 / 已知失败 4）：JD 库无法填充（P2-30），无法构造“JD44 vs JD45”场景。
- 记忆批准/撤销/清除（G45–G47）：候选为 0，四步无法进入。
- 投递页状态流转、筛选持久化、面试轮次、提醒（J65）：没有任何路径能产生投递记录。
- 面试 10 题完整流程与复盘（C22 只做了 3 轮）：受 JD 库为空与评分缺失影响。
- “无 Python 经验被写成正在学习”（已知失败 3）：在 LF-04 触发 `mine_profile` 失败前未形成输出。
- 画像页“编辑保存 / 解锁技能不被覆盖”：页面无编辑入口，只能经 Agent，而 Agent 保存画像失败。
- 建议线上复核 P1-01（PDF）、P0-01（暂停恢复）、P1-16（自我定位）、J61（零结果兜底），四者与环境无关。

## 建议修复顺序

1. **P0-01 Worker 循环**：`runForever` 按任务隔离异常；`runOnce` catch 不写过期令牌；暂停要 abort 在途执行；入口失败 `process.exit(1)`。
2. **P1-01/02 文档链路**：修 `next.config.ts` 让 pdfjs worker 进产物；去掉 `.catch(() => "")`；按决策接 PaddleOCR；放宽对话上传类型。
3. **P1-13/P1-09 写命令通道**：明确动作必须生成 command，写入权限由 admission 决定，而不是等模型自觉。
4. **P1-06/07 校验器**：JD 全文作为独立输入、排除 JD 子句；允许“材料未记载 + 需核实”的缺口表达；失败带缺口与下一步。
5. **P1-10/11/12 岗位条件**：补“分析师”等职称；薪资运算符（以上/至少 → 下限）；控制句与排除词分离；补雇佣形式字段；关键词为空时允许编辑而不是置灰。
6. **P1-03/04/05 状态机**：导入成功即成功；引导态可退出（DB 清除）；读取已保存简历。
7. **P2 前端**：消息合并去重（U1/U2）、气泡累积、停止/取消终态文案、断流提示、跨标签同步。
8. **P2-06 画像触发**：去掉“新建对话即画像分析”，或改为显式动作 + 幂等。
