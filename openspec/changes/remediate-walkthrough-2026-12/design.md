# Design: remediate-walkthrough-2026-12

## 1. 现状：六条断裂的链路

```
用户输入 → 意图/合同 → 工具参数 → 持久化 → 回读 → UI 投影
            ①            ②          ③       ④       ⑤
```

走查证据显示，五段里每一段都至少有一处会让“用户看到的结果”与“系统实际状态”分叉：

| 段 | 断裂 | 证据 |
|---|---|---|
| ① 契约 | `clarify_or_gate` 无执行器；写指令判只读 | #6、`task-program.ts:24,33` |
| ② 参数 | 职称白名单缺“分析师”、薪资“以上”未建模、控制句进排除词 | #9、`job-discovery-criteria.ts:42,105-113` |
| ③ 持久化 | 导入成功却判失败；`guidedSession` 写入后无清除 | #10 |
| ④ 回读 | `mine_profile` 引导提问被当作“高危写入未读回” | #8 |
| ⑤ 投影 | 乐观消息重复、气泡累积、终态不消失 | #11 |

## 2. 修复设计原则

1. **一个事实只允许一个权威源**：任务是否完成由机器判据（实体 + 事件 + 读回）决定，不由模型措辞决定。
2. **失败必须可诊断**：任何被 catch 的异常都要留 `code / stage / finishReason / contentHead`（脱敏截断），禁止 `.catch(() => "")`。
3. **引导与写入分离**：多轮问答是“读/问”，写入是“写 + 读回”；两者的风险等级、工具、合同都不同。
4. **明确动作优先**：用户说了“登记/保存/改为”就生成 command，不依赖模型自觉。
5. **UI 只投影状态**：终态、断流、无权、空态必须来自显式状态，不允许由“没有数据”推断。

## 3. 分单元设计

### 3.1 Worker 生命周期（#4）

现状：`runForever` 用 `Promise.race`，一个任务 reject 即退出领取循环；`runOnce` 的 catch 会再用过期令牌写事件；入口只设 `exitCode`。

目标：

```
runForever:
  while (not draining):
    launch up to concurrency of guardedRun()
  guardedRun = runOnce().catch(err => log(err))   // 永不 reject 到循环
runOnce:
  try { ... }
  catch (err):
    if (isStale(err)) return null                 // 静默，不再写
    observe → recoverySupervisor → transition
入口:
  fatal → process.exit(1)
```

验收：暂停→1s 内恢复→再发一条新消息，新 run 被领取并完成；注入一次 Stale 后 Worker 仍能领取。

### 3.2 文档入口（#5）

```
PDF → 文本层(pdf-parse) → 可用? → 是：返回文本
                          → 否：PaddleOCR → 可用? → 是：返回
                                          → 否：明确错误码
DOCX → mammoth → 同上
TXT/MD → 直接读取
```

- 构建：pdfjs/worker 资产必须随产物存在；加一条构建后检查（文件存在 + 能解析一份样本）。
- 错误码：`document_text_empty | document_text_garbled | ocr_not_configured | ocr_timeout | file_corrupt | unsupported_file_type`。
- 上传：对话 composer 的 `accept` 与产线能力一致。

### 3.3 写命令通道（#6）

```
admission:
  intent = classify(text)
  command = detectExplicitCommand(text)   // 登记投递 / 改状态 / 保存底线 / 保存参考简历
  if command: contract.writeScope = command.scope; policy = high_risk_verified_write
  else: 现有路径
执行:
  command → tool(args 由文本解析、模型不得改写) → gate → 写 → 读回 → receipt
```

验收：三条自然语言写指令各产生一次实体写入 + 事件；参数与原文一致。

### 3.4 工具语义拆分（#8）

| 现在 | 现在的问题 | 改后 |
|---|---|---|
| `mine_profile` 返回提问或写入 | 返回提问 → 判“高危未读回” → run 失败 | `guide_profile`（问，返回 `{done:false,prompt}` 正常进 waiting_user） |
|  |  | `save_profile`（写 + 读回 + receipt） |

引导态：`agent_state_json.guidedSession` 增加 `exit` 命令与 UI 入口；用户说“取消/不做了”时清除。

### 3.5 JD 事实校验（#7）

```
findJDEvaluationContradictions(report, cvText, jdText):
  jdClauses = clauses(jdText)
  generated = clauses(report).filter(c => !matches(jdClauses, c))   // 先剔除 JD 子句
  技能：材料未记载 → 允许“未记载/需核实”，禁止断言“不会/缺失”
  学历：只有“本人是 X”才校验；“要求/门槛/优先”豁免
```

失败对象：`{code:"jd_factuality", unmet:[...], finishReason, contentLength, contentHead:≤200}`。

### 3.6 岗位条件（#9）

```
titles: 岗位词表(含 分析师/数据分析师) + 后缀(经理/负责人/工程师/设计师)
salary: (以上|至少|不低于) → {min, max:null}
        (区间) → {min,max}
        单值无算子 → {min:null,max:null,raw} 并提示需确认（不静默冻结）
        (面议) → null
exclude: 先跑 detectNegatedWriteIntent，命中写入禁令的子句不参与排除词
employmentForm: full_time | contract | intern | unknown（新增，贯穿 criteria/卡片/queue/scan）
```

### 3.7 投影与错误态（#11/#14）

- 消息 key：`itemId` 优先，缺失时用 `(role, turnId, contentHash)`；失败回放以服务端转录为准。
- 终态四态：`succeeded/failed/cancelled/waiting_user` 各有 UI 与文案；`cancel_requested` 不是终态但禁用“暂停”。
- 断流：SSE 断开 → 顶部“连接中断，正在重连”，恢复后按 cursor 补齐。
- 错误态：`loadError` 与 `empty` 分离；错误文本只进诊断，不进 UI。

## 4. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 拆 `mine_profile` 影响现有定位流程测试 | 保留旧工具名做薄适配层，先让引导路径返回 waiting_user，再迁移 |
| 新增 employmentForm 影响扫描过滤 | 先只做字段透传与展示，过滤开关默认关闭，下一迭代启用 |
| PaddleOCR 引入 Python 依赖 | 单列部署任务；失败时明确 `ocr_not_configured`，不阻塞文字版 PDF |
| 去重规则改变历史渲染 | 以“服务端转录为准”的合并只作用于刷新路径，乐观层仅当前 turn |

## 5. 验收门槛

- 走查报告中所有 P0/P1 条目的“首败场景”在修复后通过，且有回归用例。
- 产品决策项（#12/#13）在决策落地后再补对应场景，不阻塞其他单元。
- 连续 4 轮冷启动（LF-01…LF-04）无失败；JD 评估能对含“硕士/精通 Python”的 JD 出报告。

## 6. 已定产品决策（2026-12-06）

| 议题 | 决策 | 落地位置 |
|---|---|---|
| JD 库能否“只存不评” | 能，且与评估解耦；页面提供粘贴/OCR/链接入库 | #12 任务 7.1；`jd-smart-evaluate` 规格 |
| Offer 对比是否落库 | 落库，唯一约束 `(user_id, offer_id)`，幂等；对比表固定六维 | #12 任务 7.2；`offer-comparison-ui` 规格 |
| 零结果与来源失败 | 三态 `matched/empty/failed` 分别计数；完成即完成态 | #12 任务 7.3；`job-discovery-ui` 规格 |
| 兜底扫描超时 | 默认 120s 可配，超时单独说明；手动补充标注来源 | #12 任务 7.4 |
| “不要保存”的范围 | 会话内持续生效直到用户明确改口；显式“请记住”可覆盖 | #13 任务 8.1/8.2；`profile-signal-engine` 规格 |
| 会话切换与画像分析 | 不触发；仅显式请求或首条实质消息后 ≤1 次/24h 幂等触发 | #13 任务 8.3/8.4 |

这些决策不改变前面各单元的技术设计，只固定了此前标为“待决策”的具体行为。
