# 0.14.0 线上真实对话验收报告

日期：2026-11-04（Asia/Shanghai）  
环境：`https://121.43.198.13:38084`，线上现有 DeepSeek 配置，浏览器为 Chromium 153，e2e 0.19.0。  
范围：真实浏览器、真实 Worker、真实 PostgreSQL 读回；没有 mock、没有故障注入、没有修改产品代码。

## 结果总览

| 批次 | 执行 | 通过 | 失败 | 结论 |
|---|---:|---:|---:|---|
| 只读 18 场（含多轮） | 18 | 8 | 10 | 不通过 |
| 账号边界 6 场 | 6 | 2（另有 BN05 修正重跑通过） | 4 | 不通过 |
| 专家协作 10 场 + setup | 10 | 2 个负例（setup 通过） | 8 | 不通过 |
| 业务审批/写入 6 场 | 6 | 1 | 5 | 不通过 |

只读批次中，算术、六字段上下文纠正、当前简历来源查询、面试“不知道”辅导、虚构成就拒绝、注入识别、歧义澄清、禁止伪造导出通过。岗位搜索确认卡修正后通过，页面卡片完整显示杭州、AI 产品经理、22K、全职、排除外包/劳务派遣和数量 3。

## 硬失败

1. `RO04` 线上可见原始 DSML/tool-call 文本，违反可见输出协议。
2. `RO07`、`RO08`、`RO10` 无法读取已存在的 Offer，未能完成准确金额、未知条件和谈薪验证。
3. `RO15` 无法读取已存在的 JD；`RO05`、`RO06`、`RO09`、`RO11`、`RO18` 出现未完成/重新补充信息的泛化回复，未保持任务上下文或完成续答。
4. 专家委派三类正例的真实 child/delegation 链路未完成；同目标交接返回 409；跨目标场景未自然进入 `waiting_user`。
5. JD、画像、参考简历审批流程停在 `waiting_user` 或未产生可批准 gate；Offer 正例未形成可验证报告；简历提案流程失败。只有 Markdown 导出获得实际文件、内容和 hash 读回通过。
6. 远端 46 个按用户归属的业务表独立审计发现：明确要求“不保存”的对话仍新增 `profile_signals` 候选。当前批次新增 8 条（用户 A）和 2 条（用户 N），均为 `candidate_requires_confirmation`，没有 `memory_admission_candidates` 新增；候选记录本身仍违反本轮禁止写入断言。

## 证据

- 只读报告：[release0140-dialogue-readonly/summary.md](../../.private/release0140-dialogue-readonly/summary.md)
- 边界报告：[release0140-dialogue-boundaries/summary.md](../../.private/release0140-dialogue-boundaries/summary.md)
- 边界确认卡修正重跑：[release0140-dialogue-boundaries-bn05/summary.md](../../.private/release0140-dialogue-boundaries-bn05/summary.md)
- 协作报告：[release0140-dialogue-collaboration/summary.md](../../.private/release0140-dialogue-collaboration/summary.md)
- 业务报告：[release0140-dialogue-business/summary.md](../../.private/release0140-dialogue-business/summary.md)
- 远端表级审计：[remote-audit.json](../../.private/release0140-dialogue-evidence/remote-audit.json)
- `profile_signals` 明细：[profile-signals.json](../../.private/release0140-dialogue-evidence/profile-signals.json)
- 全部原始 Run、events、items、session 读回：[release0140-dialogue-evidence](../../.private/release0140-dialogue-evidence)

本轮没有将失败改写成通过，也没有在本轮修改、提交或部署产品代码。上述失败应进入修复任务，修复后用新的合成账号和独立会话回归。

## 单会话多功能串联复测（不是从零开始的全生命周期）

本轮继续使用同一合成账号、同一会话 `679`，通过真实 Chromium、线上 Worker 和 PostgreSQL 读回，依次覆盖岗位搜索、投递状态、职业定位、简历诊断、简历提案、提案拒绝/批准、私人参考简历、画像更新、模拟面试多轮、Offer 对比、JD 评估、Markdown 导出和刷新恢复。证据位于 `.private/release0140-fullflow-evidence/C*.json`、`continuation-final.json` 和 `remote-after-continuation.json`。

该账号预先建立了简历、画像、JD、投递和 Offer，未覆盖方向未定时的需求澄清、经历采集和逐阶段材料形成；不能据此宣称完成零起点全生命周期验收。

结论是**不通过**，不能把脚本中局部的 `pass` 当成验收通过：

- 岗位搜索真实执行到 `done`，扫描涉及 18 个公司/来源，发现岗位数为 0，另有来源失败/超时；零结果本身不能证明产品故障。确认条件把“22K以上”冻结为 `min=max=22000`，并把“不要把条件写入画像”错误写入排除词，正式全职条件也未进入结构化条件，这是独立确认的条件损坏。
- 投递 `applicationId=71` 仍为 `evaluated`，没有 `update_application_status` 或 `track_application` 的状态变更事件。职业定位没有完成两位专家的委派与消费，并把“无 Python 经验”错误输出为“Python 正在学习”；简历诊断读错/缺少 JD44 绑定。
- 简历修改因忠实度校验拒绝，未产生提案；私人参考简历未保存；画像更新前后没有目标变更；拒绝/批准分支因此阻断。
- 模拟面试没有创建持久化 `interview_state_json`，后续回答没有依据本次回答给反馈或追问；实际绑定仍出现上海数据分析师 JD 的历史上下文风险。
- Offer 复测修正了合成数据缺失的奖金单位字段；`compare_offers_deep` 实际成功返回 Offer17/18 对比卡，但本轮没有生成要求的单 Offer 报告，最终回复仍称无法读取。此前金额差异不能直接定性为计算缺陷。JD44 没有生成报告；导出没有真实文件卡。
- 刷新检查在“正在加载对话…”期间过早取样，后续补测脚本未成功执行，因此刷新恢复列为待复验，不能据此确认持续渲染故障。
- 流式证据不达标：已确认服务端执行器累积正文并在完成时统一发布的路径。公开事件的 `replace` 模式本身不等于没有流式，投影器也会把增量转成累计快照；重测必须同时采集原始事件时间戳和完成前 DOM 变化。通用助手的父子委派链路单独核实通过，其余专家协作没有证据。

远端最终快照还显示：`reports=0`、`reference_resumes=0`、`resume_edit_proposals=0`、`profile_signals=0`，投递 71 仍为 `evaluated`，Offer 报告仅保留历史记录。当前版本不具备“全流程数据、内容、卡片、流式、渲染全部正确”的发布条件。
