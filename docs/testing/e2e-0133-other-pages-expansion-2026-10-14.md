# 0.13.3 其他页面与跨页 E2E 补充穷举清单

状态：`planned / not run`。这是对 `other-pages-e2e-spec.md` 原 170 个页面基础用例的补充。目标线上为 `https://121.43.198.13:38084`，生产版本 `0.13.3`，运行源码 `3897e092c2b0a28edec557fa2082a56ef8afab5c`。页面测试必须核对真实业务实体、计算、来源、刷新和权限；截图好看、按钮可点、HTTP 200、Toast 成功均不算通过。

`P` 表示生产合成账号的安全 CRUD/只读，`I` 表示隔离故障/数据库/上游代理，`D` 表示真实手机、软键盘、麦克风或视觉设备。不能在生产停 Worker、删真实用户、注入全局故障或改线上模型配置。

## 1. 首页、导航与视觉（XPG-HOME/NAV/VIS，25）

| ID | 页面操作/输入 | 正确输出与独立 oracle | 层级/风险 |
|---|---|---|---|
| XPG-HOME-001 | 空账号打开 `/` | 统计为真实空集合；CTA 进入真实 CV/Agent/发现路径 | P/P1 |
| XPG-HOME-002 | 完整 8/12 条投递 fixture | 当前阶段分布按权威状态统计；不把拒绝/放弃累加成 Offer | P/P0 |
| XPG-HOME-003 | 有阶段事件与无事件旧记录混合 | 当前阶段与历史到达两视图分开；无证据显示资料不足 | P/P0 |
| XPG-HOME-004 | 今日/未来/过去面试边界 | 冻结 Asia/Shanghai 日期，清单 ID、顺序、时区正确 | P/P1 |
| XPG-HOME-005 | 首页三张艺术图 | `paper-kite-hero`、`journal-empty`、`journal-complete` 按状态请求、比例、alt、对比度正确 | P/P1 |
| XPG-HOME-006 | 窄/矮/手机/dark/reduced-motion | 关键数字、行动按钮、节点、输入均可达；减少动效不损功能 | D/P1 |
| XPG-HOME-007 | 首页 API 慢、单失败、全失败、恢复 | loading/错误/空态分离；刷新不重复请求；恢复数据准确 | I/P0 |
| XPG-HOME-008 | 修改 tracker/report/offer 后回首页刷新 | 指标、队列和链接随实体变化，不显示 stale 成果 | P/P0 |
| XPG-HOME-009 | 新闻成功/空/失败/无目标公司 | 来源、空态、失败重试和目标公司设置均真实；不编新闻 | I/P1 |
| XPG-HOME-010 | 旧缓存/换账号首页 | 无 owner 缓存不接管；A/B 首页统计不串 | P/P0 |
| XPG-NAV-001 | 28 个 page route 深链、尾斜线、非法 query、刷新 | 目标页面/参数一致；404/403 不跳任意旧对象 | P/P0 |
| XPG-NAV-002 | 侧栏折叠/展开、刷新、跨页 | 偏好和可访问名称持久；正文不被遮 | P/P1 |
| XPG-NAV-003 | Ctrl/Cmd+K 搜字符串/数值 session ID | 当前账号正确会话；无匹配明确空态 | P/P1 |
| XPG-NAV-004 | mobile tab/menu/sheet/Esc/Tab | 授权入口可达，焦点回收，背景不可误点 | D/P1 |
| XPG-NAV-005 | light/dark 跨页 | 图表、错误、弹层和艺术资源对比度符合要求 | D/P1 |
| XPG-NAV-006 | Agent 长会话→长页面→返回 Agent | body/html 滚动锁释放；composer 固定、历史区独立滚动 | P/P0 |
| XPG-NAV-007 | 多 dialog/sheet/toast 叠加 | 关闭/取消无写；焦点和遮罩顺序正确 | P/P1 |
| XPG-NAV-008 | `/explore` 重定向 | 进入 `/agent?tab=explore` 且使用正确会话/任务，不只 URL 改变 | P/P1 |
| XPG-VIS-001 | 320×568/390×844/1280×600/1280×720/1920×1080 | 关键内容不溢出、不卡住、截图与 DOM rect 一致 | D/P1 |
| XPG-VIS-002 | 125%/200% 浏览器缩放、系统字体大 | 内容仍可读、操作可达，无重叠 | D/P1 |
| XPG-VIS-003 | prefers-reduced-motion | 动画停止/减弱而状态、焦点、按钮仍可用 | D/P1 |
| XPG-VIS-004 | 图片 404/慢载/缓存命中 | alt/占位/错误状态正确，不挤压关键输入 | I/P1 |
| XPG-VIS-005 | 键盘 tab/enter/space/escape | 顺序、焦点可见、操作等价鼠标；无 trap | D/P1 |
| XPG-VIS-006 | screen reader 名称/表格 headers/status | 表单、图表摘要、错误和动态消息有语义标签 | D/P1 |
| XPG-VIS-007 | Markdown/HTML/URL/脚本材料渲染 | HTML 安全投影，脚本不执行，合法代码/链接保留 | P/P0 |

## 2. 认证、CV、画像、记忆（XPG-AUTH/CV/PRO/MEM，24）

| ID | 场景 | 正确结果与 oracle | 层级/风险 |
|---|---|---|---|
| XPG-AUTH-001 | 登录空/错误/不存在/pending/rejected/disabled | 字段错误准确；不泄露账号存在性；无业务 session | P/P0 |
| XPG-AUTH-002 | 注册长度、重名、Unicode、并发首管理员 | 规则/唯一性/角色状态精确；无双首管理员 | I/P0 |
| XPG-AUTH-003 | 找回密码有效/不存在/重复/限流 | 外部文案统一，申请绑定正确账号；不假称已发邮件 | P/P1 |
| XPG-AUTH-004 | 改密、旧 token、强制改密、退出后退 | 旧 token 失效；未授权 API 401/403 | P/P0 |
| XPG-CV-001 | V1/V2 切换/新建/重命名/删除最后版本 | active/version/hash 精确；不能产生空 active | P/P0 |
| XPG-CV-002 | dirty 切换/刷新/放弃/继续保存 | 三分支内容和版本正确，无静默保存/丢稿 | P/P0 |
| XPG-CV-003 | 五栏编辑、清空、长中文、Markdown | 只改目标栏，刷新和 Agent 读回一致 | P/P0 |
| XPG-CV-004 | CV 文本/PDF/DOCX/图片坏文件导入 | 原文、来源、缺失和错误明确；不编造补全 | P/P1 |
| XPG-CV-005 | 导入低完整度→当前/稍后/取消 | pending 版本可找回；原 active 不被覆盖 | P/P0 |
| XPG-CV-006 | proposal 局部批准/拒绝/过期/回滚 | scoped diff/baseHash/gate/read-back 一致 | P/P0 |
| XPG-CV-007 | 两 tab/Agent 并发保存旧版本 | conflict 阻止覆盖，不丢新版本 | I/P0 |
| XPG-CV-008 | 参考简历 private/team pending/approve/reject/delete/reindex | ACL、主体、正文 hash、索引状态准确 | P/P0 |
| XPG-CV-009 | 参考简历优化本人 CV | 借结构不搬事实；本人 CV 版本不隐改 | P/P0 |
| XPG-CV-010 | 三模板预览/PDF/长内容分页 | PDF 可解析、姓名联系方式版本准确，无截断 | P/P1 |
| XPG-PRO-001 | 画像加载/空/失败/恢复 | loading/error/empty 区分；失败不当空 | I/P0 |
| XPG-PRO-002 | 用户陈述/推断/示例/学习计划/第三方 | 标签、source quote/evidence ID、主体准确 | P/P0 |
| XPG-PRO-003 | 画像确认/拒绝/改一项/刷新 | 只确认版本写入；拒绝不写旧结果 | P/P0 |
| XPG-PRO-004 | 画像与推荐/岗位搜索联动 | 只采用确认事实或当前会话明确约束 | P/P0 |
| XPG-MEM-001 | 候选/确认/撤回/删除/清除后召回 | source/partition/suppression 和召回一致 | P/P0 |
| XPG-MEM-002 | 敏感记忆用途确认/取消/过期授权 | 无用途不写；取消和过期不能读取 | P/P0 |
| XPG-MEM-003 | embedding 429/SQL fallback | 已确认事实可用或明确局限；不称不存在 | I/P1 |
| XPG-MEM-004 | A/B 同记忆、跨 session 清除 | owner/session/目标文本精确；B 不受影响 | P/P0 |
| XPG-MEM-005 | “清除全部”成功/部分失败/重试 | 业务表逐表 read-back；失败不可显示全清成功 | I/P0 |
| XPG-MEM-006 | 旧无归属浏览器缓存 | 隔离保留停止读取；可信证据才恢复可撤销 | P/P0 |

## 3. 岗位、报告、投递、Offer、面试、分析（XPG-JD/TRK/OFR/INT/AN，26）

| ID | 场景 | 正确结果与 oracle | 层级/风险 |
|---|---|---|---|
| XPG-JD-001 | JD 搜索公司/角色/正文/关键词/五来源 | 过滤集合精确，分页/排序不重复 | P/P1 |
| XPG-JD-002 | JD 编辑正文/公司/role/keyword，取消/失败 | 只改目标字段；失败回滚；刷新准确 | I/P1 |
| XPG-JD-003 | 删除确认/取消/已删/他人 ID | 精确删除或 403/404；关联策略可见 | P/P0 |
| XPG-JD-004 | report 四评分档、日期、排序、null | ID/分数/未知正确；null 不伪零 | P/P0 |
| XPG-JD-005 | report 指定 query/非法/不存在/B report | 目标报告真正打开；不回退第一条 | P/P0 |
| XPG-JD-006 | blocks 正常/string/object/坏 JSON/缺字段/999 分 | 可读或明确不可读；不崩溃、不补字段 | I/P1 |
| XPG-JD-007 | report PDF 中文长表格分页 | MIME、正文 A–G、来源、页图可解析 | P/P1 |
| XPG-JD-008 | JD→评估→report→tracker→面试 | JD/report/application/session 同源；状态真实收口 | P/P0 |
| XPG-TRK-001 | 8 状态各一/重复/非法状态 | 当前阶段分布准确；非法状态拒绝 | P/P0 |
| XPG-TRK-002 | 状态更新、拒信 pending candidate、原文 quote | 目标 application 精确；拒信不默认改状态 | P/P0 |
| XPG-TRK-003 | 日期/公司/role 筛选、分页、搜索 | 集合、计数、排序精确 | P/P1 |
| XPG-TRK-004 | API 500/503/429/恢复 | 错误不显示空数据；恢复重试真实 | I/P0 |
| XPG-TRK-005 | 添加到 Offer 对比一次/两次/刷新 | 幂等 compare member，application 不变 | P/P0 |
| XPG-OFR-001 | 20k×13+10k、22k×12、奖金未知 | 270k/264k 确定现金，未知独立显示 | P/P0 |
| XPG-OFR-002 | 福利/公积金/试用期缺失、显式零 | 未知不补默认，零保留 | P/P0 |
| XPG-OFR-003 | A1/A2 对比排序/删除/刷新 | 成员、来源、金额和未知准确 | P/P0 |
| XPG-OFR-004 | offer/report API 失败/空/他人 | 错误与空态分开；不取其他 Offer | I/P0 |
| XPG-INT-001 | 页面准备页与 Agent 入口启动同 JD/CV | 快照/题数/当前题一致；一次 bootstrap | P/P0 |
| XPG-INT-002 | Q1→答→追问→Q2→结束/取消/复盘 | parentId、答案、分数、复盘只来自真实题 | P/P0 |
| XPG-INT-003 | 暂停/刷新/SSE/Worker 恢复 | 当前题和计数不丢、不重复 | I/P0 |
| XPG-INT-004 | 0/5/边界分、无效分、无答案 | 统计准确；无效为未评分，不伪零 | P/P0 |
| XPG-INT-005 | 面试历史/日程/公司筛选 | 只显示本人，过去/未来边界正确 | P/P1 |
| XPG-AN-001 | 当前阶段分布与历史到达漏斗 | 两种口径分开；缺事件资料不足 | P/P0 |
| XPG-AN-002 | 周/全部/日期边界、拒绝原因缺失 | 时间和原因只依证据；不补原因 | P/P0 |
| XPG-AN-003 | 分析 503/空账号/恢复 | 错误、空、恢复三态准确 | I/P0 |
| XPG-AN-004 | AI 周报 8/70 天活动 | 业务周定义准确；旧记录不混本周 | P/P1 |

## 4. 岗位发现、设置、后台、安全、发布（XPG-DISC/SET/ADM/REL，23）

| ID | 场景 | 正确结果与 oracle | 层级/风险 |
|---|---|---|---|
| XPG-DISC-001 | 关键词/排除词/城市/maxResults 边界 | 请求参数与结果约束一致；空值阻止 | P/P1 |
| XPG-DISC-002 | pending/running/done、轮询停止 | scan/job 状态真实，数量去重准确 | P/P1 |
| XPG-DISC-003 | 双击/多 tab/刷新/409 | 一个合法 scan；进度恢复同 ID | P/P0 |
| XPG-DISC-004 | 取消成功/失败/完成竞争 | 终态、历史和新增机会真实 | I/P1 |
| XPG-DISC-005 | 验证码/登录墙/部分失败/零岗位 | 来源错误明确，不保存验证页/假岗位 | I/P1 |
| XPG-DISC-006 | dismiss/撤销/API 失败/刷新 | 状态服务端持久化；失败不假 Toast | I/P1 |
| XPG-DISC-007 | 保存/保存并评估→JD→report→tracker | 同一 jdId 全链；失败可诊断不悬挂 | P/P0 |
| XPG-SET-001 | 主题、时区、通知、音频偏好刷新 | 服务端或约定 local scope 一致；A/B 隔离 | P/P1 |
| XPG-SET-002 | 浏览器 localStorage/IndexedDB 清理 | 只清本账号可归属资料；旧无归属隔离保留 | P/P0 |
| XPG-SET-003 | MiMo 语音开关/不可用/权限拒绝 | 明确文字 fallback；不声称已录音/播放 | I/P1 |
| XPG-ADM-001 | 非 admin 访问所有 admin route/API | 403/重定向，无数据/写入 | P/P0 |
| XPG-ADM-002 | admin 批准/拒绝/停用/恢复成员 | 状态、审计、旧 token 正确 | P/P0 |
| XPG-ADM-003 | agent runs/traces/reviews/evals | 过滤、脱敏、详情 ID 正确；审核不自动改 Run | P/P1 |
| XPG-ADM-004 | admin memory/support access/撤销 | 授权期限、用途、审计和撤销真实 | P/P0 |
| XPG-ADM-005 | security events/insights 失败/分页 | 数据来源、过滤、错误状态准确 | I/P1 |
| XPG-SEC-001 | 缺/错 Origin、CSRF、JWT、越权 ID | 401/403/400 且无副作用 | P/P0 |
| XPG-SEC-002 | 资源 ID 变更/路径穿越/下载 B artifact | 拒绝，不泄露正文或文件 | P/P0 |
| XPG-SEC-003 | HTML/Markdown/URL/XSS 材料 | 安全渲染，脚本不执行 | P/P0 |
| XPG-REL-001 | 版本、changelog query、刷新/历史版本 | 显示真实 0.13.3 和对应正文；未知版本有状态 | P/P1 |
| XPG-REL-002 | `/login` 与三张首页艺术资源 | 公网 HTTP 200、资源内容非空、无错误缓存 | P/P1 |
| XPG-REL-003 | Web/Worker/current/源码/Build ID | 身份一致，worker_all，重启/claim 状态健康 | P/P0 |
| XPG-REL-004 | 严格记忆门/备份/隔离恢复回执 | 同一备份 hash、历史清除记录不变 | P/P0 |
| XPG-REL-005 | canary 两轮真实 Worker 上下文 | 第二轮使用第一轮事实，刷新仍在；七表零写 | P/P0 |

## 5. 跨页长链与组合矩阵（XPG-JNY，12）

| ID | 长链 | 每一段必须读回 |
|---|---|---|
| XPG-JNY-001 | 注册/批准→CV→画像→推荐→岗位发现 | owner、版本、确认事实、scan 条件、机会 ID |
| XPG-JNY-002 | JD 保存→评估→报告→投递→首页/分析 | jd/report/application 绑定、阶段口径、统计 |
| XPG-JNY-003 | CV proposal→gate→apply→PDF→Agent 读取 | baseHash、版本、PDF 正文、Agent 来源 |
| XPG-JNY-004 | 参考图→分类→private save→优化→B 访问 | source hash、ACL、主体、草稿事实、403 |
| XPG-JNY-005 | Offer 评估→对比→谈薪→HR 问题→导出 | 未知/保证/假设、成员、文件正文 |
| XPG-JNY-006 | 发现→抓 JD→保存→评估失败→恢复 | scan 状态、正文来源、失败诊断、恢复不重复 |
| XPG-JNY-007 | 投递→拒信原文→候选原因→分析 | quote、pending candidate、application 状态、统计 |
| XPG-JNY-008 | 面试页面启动→Agent 续答→复盘→分析 | snapshot、题图、评分 evidence、统计来源 |
| XPG-JNY-009 | A 长会话→B 登录→A 恢复 | 每页 owner、session、artifact、cache 隔离 |
| XPG-JNY-010 | 失败 API→错误态→重试→成功 | 原输入保留、一次 Run、读回准确 |
| XPG-JNY-011 | 删除/清除→刷新→管理员审计 | 目标数据清除、suppression、审计、无残留 |
| XPG-JNY-012 | 版本更新日志→公网 canary→回滚证据 | 版本/Build/Worker/资源/回滚路径一致 |

## 6. 新增数量与执行口径

- 新增模板：`110`（HOME/NAV/VIS 25 + AUTH/CV/PRO/MEM 24 + JD/TRK/OFR/INT/AN 26 + DISC/SET/ADM/REL/SEC 23 + JNY 12；按唯一 ID 计数，本文件实际 ID 为 **110**）。
- 任何 `I`/`D` 不具备对应环境时标记 `blocked`，不把页面存在替代真实验收；生产只跑 P 合成账号的安全范围。
- 页面结果必须同时满足 UI、网络/实体、刷新、权限和禁止副作用五类断言；每个 API 错误都要区分 error、empty、loading。
- 三张艺术图、首页阶段表、Offer 未知条件、滚动输入栏、会话上下文和跨页 ID 是本轮 P0 回归，不能只做视觉截图。

原页面规范欠展开的主要缺口：当前阶段与历史到达口径、首页三图全使用、API 失败不当空、Offer 比较真实动作、分析时间/拒信证据、旧缓存归属、管理员审计、跨页 ID 传递、移动键盘/缩放/可访问性和发布身份读回。本清单未宣称任何新增模板已执行。
