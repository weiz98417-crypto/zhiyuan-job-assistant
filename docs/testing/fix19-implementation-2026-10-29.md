# FIX-19：投递、面试轮次、跟进提醒与 Offer 对比

日期：2026-10-29。基点：`3c51fa5`。本轮实现与验收使用本机 45441 的隔离随机 PostgreSQL 数据库，没有操作线上 38084，未推送或部署。原线上问题仍待发布后复验。

## 实现范围

| 原问题 | 本地行为与验收 |
| --- | --- |
| ISS-004 | 八个状态由 URL 驱动；控件、精确结果集合、刷新、前后退一致；非法值移除并回到全部。原型属性名不能作为合法状态。 |
| ISS-005 | 面试独立持久化轮次、总轮次、带时区时间、联系人、地点及备注；支持完整编辑、多轮和重放，子实体不能跨申请或账号。旧 notes 原样保留，不猜测迁移。 |
| ISS-018 | 稳定投递编号与报告编号分开；缺编号由 owner 锁下分配，越过 PostgreSQL INTEGER 范围返回 4xx；并发、重放及编号碰撞不串记录。申请和事件在同一事务中提交，事件失败回滚申请。 |
| ISS-037 | 独立提醒实体与事件记录目标、时间、内容及状态；创建和取消幂等，不以同状态更新冒充提醒，不改变申请阶段。无效时间及取消表单不产生写入。 |
| ISS-038 | 重复追踪或关联报告保留已有阶段和稳定编号；评估保存的另一入口也不能把 interview 降回 evaluated。报告只从明确路径关联，不以投递编号猜报告。 |
| ISS-061 | “添加到 Offer 对比”先持久创建唯一成员，成功才进入工作台；失败可见且可重试。已有 Offer 精确关联，缺失 Offer 引导录入，刷新保留。不会自动评估或改变申请阶段。 |

新增 `application_interviews`、`application_reminders`、`offer_comparison_members`，子实体使用 owner 复合外键及相应唯一约束。批量读取面试和提醒，避免每个申请重复查询。实体 mutation 回包包含完整子实体，阶段更新不会清空页面已有轮次或提醒。

Offer 补录的公司／岗位固定为目标申请；服务端检查所属账号及申请身份。已有绑定不能改绑；省略申请 ID 更新条款会保留旧关联。首次把未绑定 Offer 加入对比时，在同一用户锁事务内固定归属，后续编辑不能使 A 的比较成员指向 B 的 Offer。新进入的第五个成员优先放入最多四项的当前比较选择。

Offer 未提供的福利、公积金、奖金等继续为未知；浏览器补录 28K × 13 后独立核对金额、成员关联和未知字段，没有生成评估报告。审批检查在借用事务连接前完成，事务内仍校验 owner，单连接池也能执行经批准的投递写入。

## 验收边界及证据

沿用已确认的 UI、HTTP／Agent 工具、持久化独立读回三个边界。HTTP 测试替换认证身份，浏览器测试走真实登录；二者均不调用真实模型，不替代线上验收。私有证据位于 `.private/fix19/`，凭据和完整 fixture 不进入版本库。

| 验证 | 证据与结果 |
| --- | --- |
| 最终定向 | `targeted-accepted.json`：5 文件、34/34 通过，含真实 PG／HTTP、页面交互和审批。 |
| 最终真实浏览器 | `browser-final-verified.log`：1/1 通过；批次 `20261029100941148_3f51f1a2`。逐状态集合／刷新、非法 URL、前后退、提醒取消／保存／刷新／取消持久提醒、完整面试保存／第二轮／编辑／刷新、对比受控 503／重试／重放、已有及缺失 Offer、取消与补录、数据库独立读回均验证。 |
| 浏览器版本绑定 | `browser-evidence.json` 包含 15 个相关产品源文件 SHA-256；不以旧构建的截图证明新候选通过。 |
| TypeScript | `typecheck-final-accepted.log`：通过。 |
| ESLint | `eslint-accepted.log`：0 errors、13 warnings；含既有 unused、导航、文本转义及页面 effect 建议，不称为零告警。 |
| 补丁格式 | `diff-check.log`，以及提交前 staged 空白检查。 |

本切片最后一次完整全量为 `full-suite-final-verified.json`：**2684 项，2439 通过、6 失败、239 跳过，success=false**，console 与 JSON 一致，没有未终结断言；不能称全量通过。FIX-07 首个直接领取为空后，遗留 Run 又影响两项自然提案的产物断言；FIX-12 为领取为空或拿到此前遗留 Run。FIX-19 定向与浏览器保持通过。该领取契约问题另作跟进提交，保留此处真实失败统计，后续结果见[领取回归跟进](fix07-fix12-claim-regression-2026-10-29.md)。跳过不计为通过。

后续修正首次领取／恢复及隔离 PG 连接关闭后，最终串行全量为 **2445 通过、0 失败、239 跳过，退出码 0**，没有未终结断言或未捕获异常，见上述跟进记录。并行 fork worker 异常仍作为 QA 开放项；没有用串行绿灯改写原始失败或声称并行稳定性已解决。

## 红绿与异常记录

- 编号、实体、页面及回滚的原始反例见 `validation-red.json`、`interview-red.json`、`reminder-red.json`、`comparison-red.json`、`page-actions-red.json`、`transaction-entities-red.json`，对应 green 文件保留。
- 审查补强复现报告编号混用、空路径错关联、第五成员丢失及阶段事件并发问题，见 `review-boundaries-red.json`、`identity-product-red.json` 等；修复后保留独立读回断言。
- 历史 `Evaluated`／`Applied` 状态导致面试保存未进入 interview，`legacy-stage-red.json` → `legacy-stage-green.json`；兼容规范化后不解析旧备注。
- 已绑定 Offer 被改绑其他申请：`offer-rebind-red.json` → `offer-binding-guard-green.json`。漏传申请 ID 清关联：`offer-omission-red-ready.json` 真实复现 → 后续定向通过。前两次 omission 运行遇到 PG 未启动／恢复中，属于测试环境失败，不当作产品反例。
- 未绑定 Offer 加入 A 比较后可经 PUT 改到 B：`unbound-offer-red.json` 真实返回 200，修复后 `targeted-accepted.json` 断言两种非法改动均为 409，Offer／成员精确不变。
- 单连接池审批首次测试使用只读合同，按策略正确失败，记录在 `last-boundaries-green.json`；补齐 execute/application 合同后 `last-boundaries-accepted.json` 15/15 通过。审批前零申请，批准后真实工具写入与重放仅一个申请和一个 tracked 事件，没有 mock 授权或持久化成功。
- 第一次浏览器流程错误地在没有对比按钮的 interview 行找按钮，属于测试目标错误；改用缺 Offer 条件的 offer 行，没有放宽业务断言。补强前两轮完整浏览器均已通过。
- 最终候选第一次浏览器登录遇到开发环境冷编译超过登录请求超时，`browser-release-candidate.log` 失败，页面显示明确超时；app 日志为编译中连接中断。将测试应用就绪探针改为真实 `/api/auth/login` 路由，先完成其编译（GET 返回 405），仍通过 UI 填写、提交并验证登录，未绕过认证或延长产品请求超时；`browser-final-verified.log` 通过。浏览器与应用有字体外网／开发模式日志，不称为无日志问题。
- `full-suite-final.json` 原为 2432 通过、3 失败、241 pending；三项旧 Offer 页面 fixture 未提供新导航 mock，已修正 fixture 并保留原金额和未知条件断言。该次报告另有未终结断言，不能算通过。
- `full-suite-accepted.json`（最后归属补强前）为 2683 项：2444 通过、0 失败、239 跳过，结果完整。最后归属补强后的 `full-suite-release-candidate.json` 虽写 success=true，却含两个 assertion=pending，且 Vitest 提示生成报告时仍有测试运行；不接受该报告为通过，改用串行且同时输出 console／JSON，逐项核终态。此类报告不完整现象保留给 QA 跟进，不用重跑绿灯覆盖原证据。

## Standards

最终实际复核：0 项文档硬违规、0 项阻断。PostgreSQL、owner 查询／复合外键、用户→申请锁顺序、审批预授权及 Offer 关联保护符合现有约束；重复事务骨架不足以要求本轮新增通用抽象。审查不替代执行验收。

## Spec

初审发现稳定编号与报告号混用、空路径猜报告、第五成员及并发阶段事件问题，均已补回归。末轮审查发现未绑定 Offer 成员的改绑漏洞，真实复现并修复；独立增量复核已确认该阻断关闭。ISS-054 的拒信候选／跨 Agent 交付仍由 FIX-04／24 协作，不能由本轮投递实体测试宣告完成。

## 保留开放

- 线上 38084 的原问题逐条复验、真实模型和多 Agent 策略交付，以及原 392+279 验收的其他未完成分支。
- 历史空报告路径不按稳定投递编号补造关联；旧面试 notes 不自动解析。历史用户数据只读排查与逐条确认仍属于 DATA-01，本轮没有改历史线上记录。
- 正式 Web／Worker 构建、迁移兼容和部署／回滚回执；Next.js 16.4.0 的既有安全门禁未解除，本轮未升级依赖或绕过门禁，不能据本地通过声称可发布。
- 前序 PostgreSQL-only 清理和语音等工作区修改仍单独保留；本提交仅选择 FIX-19 所需改动及直接依赖。完整测试针对当前工作区，不把它冒充独立干净提交或线上构建的验收。

下一项为 FIX-20：当前阶段分布、历史事件漏斗、拒因来源和周报时间窗，继续按独立事实数值对账。
