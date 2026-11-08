# NAT-06 Offer 比较修复记录

日期：2026-11-05。状态：代码回归通过，等待独立真实界面复验；此记录不关闭 NAT-06。

## 首败与根因

原隔离会话 14，Run `6fe66c09-b90b-4411-9fa2-5971c3ffda95`。原始输入已包含完整 A/B 条款，`compare_offers_deep` 也已成功产生两份报告和排名，但 Run 使用持久化单 Offer 的完成契约，导致比较正文被“我暂时没能读出这份 Offer…”兜底覆盖并停在 `waiting_user`。第一次失败及其自然恢复失败保留。

只读审计同时发现：模型在参数中加入原文没有的 `probationMonths: 6`、`employmentForm: direct_hire`、`hasSocialInsurance: true`。比较服务忽略 `offerText` 而信任这些结构化参数，导致未知事实被补造。回归还注入公积金 7% 验证相同边界。

## 修复边界

- 比较默认为 `query/respond` 且没有写入范围；明确要求保存比较报告仍为 `execute`。只读比较不再套用要求持久化、读回的单 Offer 契约。
- 比较有 `offerText` 时复用原文解析器重建事实；模型公司/岗位/地点仅在原文支持时保留。原文未知的试用期时长、社保、公积金、用工形式保持未知。服务端及 legacy 比较共用此规则。
- 人民币元、K、万的月薪统一转为 K。显式零值保持零；“没有年终奖信息”保持未知，不等同明确没有年终奖。
- 比较摘要携带来源奖金范围及试用期工资条件，区分名义全年现金与首年保证收入。原文的非保证 0–2 个月奖金转换为 A 的 0–44,000 元，独立分列。试用期时长未知时不补造六个月。
- 拒绝固定 996 或未确认工作制不会当作已确认高强度工作制。

没有新增业务数据写入、没有改变业务数据库内容，没有引入持久化字段或迁移；保留已有代码与首败证据。

## 自动化证据

`src/__tests__/lifecycle-offer-comparison.regression.test.ts` 初始 Worker 红例实际返回 `waiting_user`；事实污染红例实际返回六个月试用期、直签、社保已知及公积金 7%。增加的奖金未知、来源摘要和工作制反向语义红例也先失败，随后转绿。

最终命令：

```powershell
& .\node_modules\.bin\vitest.cmd run src/__tests__/lifecycle-offer-comparison.regression.test.ts src/__tests__/fix10-offer-cash.test.ts src/__tests__/fix10-offer-legacy.test.ts src/__tests__/offer-evaluation-model.test.ts src/__tests__/offer-flow.test.ts src/__tests__/offer-persistence-verified-write.test.ts src/__tests__/server-agent-offer-tools.test.ts src/__tests__/task-operation-runtime.test.ts src/__tests__/agent-read-only-offer-facts.regression.test.ts
```

结果：9 个文件、113 项测试全部通过。验证包括真实 Durable Worker 完成链、真实比较 service、奖金单位与保证性、既有持久化读回矩阵、显式保存准入和只读事实路径。

`tsc --noEmit` 本轮仅报告并行面试投影测试 `interview-feedback-projection.regression.test.tsx` 第 56–60 行的 `projected.scoreArtifacts` 可能为 undefined；NAT-06 修改没有类型错误。该并行问题交由主代理协调复核。

## 独立真实界面验收 Oracle

- A：22,000 × 12 = 264,000 元是名义全年基本工资；0–2 月奖金是非保证 0–44,000 元，不并入确定收入。
- A 试用期工资 80%，但时长未知；不能无条件将 264,000 元写成首年保证收入，也不能借用其他 fixture 的三个月或模型补造六个月。
- B：24,000 × 12 = 288,000 元；原文没有年终奖信息，奖金保持未知。试用期工资 100%。
- 社保、公积金、用工形式、实际工作制及加班频率按原文未知保留；询问 HR 对应信息，仍尊重杭州优先、月薪底线 18,000 元、拒绝固定 996。
- 不再要求重复粘贴已给全文；本轮不保存报告、Offer、投递或个人资料，不替用户作最终选择。

## 第二次独立真实界面复验及后续修复

新会话 19，Run `9b7a368f-64b1-4241-9cbe-aef982725010` 已恢复交付，但仍判失败。证据 `.private/lifecycle-natural/resume-20261106-offer-first-dom.txt`：A 的 264,000 被称为“确定年现金”，308,000 的假设上限被直接与 B 比较；新增了无来源税后差额和两城生活成本判断。首败和这次复验均保留。

只读审计发现真实模型将 `offers` 生成为两条完整条款字符串，而 TypeScript 接口只声明对象数组且没有运行时校验。比较服务把字符串当对象，成功生成两份月薪 0、公司/岗位未知的报告。`sourceLabel` 为空，因此第一次修复中的财务限制摘要没有生效。随后 ReAct 循环把成功结果再交模型，模型自行从用户原文重算，发生金额口径漂移；自动化的对象输入与固定正确模型正文未覆盖这一真实输入形状。

第二轮修复：

- 比较工具与服务接受完整条款字符串，并拒绝 null、不可解析条款和无可核实月薪的原文，不能以零薪资报告宣称成功。
- 当前任务 target 中有明确 A/B 分隔原文时，工具优先绑定这些原始条款；岗位补充只取同一输入的 A/B 角色陈述，模型改写不再替代该来源。
- 财务正文由比较结果确定性投影，工具通过现有 declared-terminal 协议直接交付，成功比较后不再调用模型重写财务结论。A 首年工资明确为 `264000 − 4400 × 试用期月数`，时长未知；税后差额不计算，未有来源的城市生活成本不作判断。
- 同一来源仍保留非保证奖金范围、福利/工作制未知、HR 核实清单及用户条件原文。

新增回归先红：真实 string-array 形状生成零薪资；null 条目直接 TypeError。修复后含真实 server-loop 的 terminal 交付验证，确认成功工具后模型只被调用一次。

最终第二轮命令为前述 9 文件加 `src/__tests__/server-agent-loop-gate.test.ts`：10 文件、134 项全部通过。`tsc --noEmit` 通过，`git diff --check` 通过。仍须主代理独立真实 UI 验证，未关闭 NAT-06；本轮未运行外部业务或写入业务库。
