# 提案卡状态回填：历史卡失效操作仍可点击（F37）

Type: task
Status: resolved
Blocked by: 无（方向 (a) 已实现）

## Answer（2026-11-13，方向 (a) 父层查询下发）

- **数据源**：`AgentChat`（会话层）一次 `GET /api/cv/edit-proposals?status=all&limit=100` 拉全量提案，构造 `proposalId → status` 映射，经 `AgentShellActionsContext` 下发给所有卡片；在 `currentSessionId` 与 `streaming` 变化时刷新。**不新增每卡请求**。新增路由 `status=all` + repo `listAll`（additive，未改动既有 pending/applied 行为）。
- **卡片**：`ResumeEditProposalCard` 新增 `latestProposalStatuses`；若 `latestProposalStatuses[id]` 与卡片自身 `status` 不一致 → 判为旧卡，禁用「申请应用/废弃/回滚」并按最新状态标注「此提案已应用/已废弃/已回滚，这张是历史卡，操作已失效」。
- **未动服务端守卫**（前端回填仅体验层）。
- **门禁**：tsc 仅 2 既有错误、eslint 0 error；卡片 4 例（pending→applied / pending→discarded / applied→rolled_back / 对照可用）red→green 带对照；路由 `status=all` 1 例；相关批次 6 文件 74 例全绿。

## Question

Agent transcript 里同一提案的**旧 pending 卡**与**新 applied/rolled_back 卡**并存。旧卡的「申请应用」「废弃」按钮仍可点击，点击后服务端正确拒绝，但用户会反复点到失效按钮。

**服务端守卫是正确的**（票21 实测双证）：
- 点已 applied 的提案 → 「提案不是待审批状态，请重新核对」
- CV 变更后点旧提案 → 「简历已经发生变化，旧提案不能应用，请重新生成并确认」（baseHash 失配）

所以这是**纯前端状态回填缺失**，不是安全或数据问题。

## 现状约束（已核实）

`ResumeEditProposalCard`（`src/components/agent/AgentDomainCards.tsx:530`）只接三个 prop：
```ts
{ payload: Record<string, unknown>; success: boolean; onSend: (content: string) => Promise<void> }
```
**没有任何获取提案最新状态的通道**。卡片状态完全来自持久化事件里的 `payload.status`，而历史事件的 payload 不会随后续状态变化而更新。

## 候选方向（待裁定）

- **(a) 父层查询下发**：conversation 层拉一次提案状态表，按 proposalId 下发给卡片。一次查询覆盖所有卡片；需动 conversation 层数据流。
- **(b) 卡片自取**：卡片挂载时查 `/api/cv/edit-proposals`。改动局部，但请求数随 transcript 长度线性增长。
- **(c) 只禁用失效操作**：卡片检测自己不是该 proposal 的最新事件就禁用按钮。不需新数据源，但要在 transcript 里找同 id 后续事件，逻辑脆。

代理倾向 **(a)**：一次查询覆盖全部卡片，不给每张卡加请求；(c) 的「找后续事件」在流式增量与重连场景下易错。

## 验收

- 同一 proposalId 的多张卡中，只有最新状态那张可操作；旧卡按钮禁用并标注原因（如「此提案已应用」）。
- 不新增每卡请求；不破坏流式增量渲染与重连回放。
- 服务端既有守卫不得移除（前端回填是体验层，不是安全层）。
- 回归：red→green 带对照组；覆盖「pending→applied」「pending→discarded」「applied→rolled_back」三种转移。

## 证据

实测台账：`.scratch/e2e-lifecycle/findings.md` F37（未跟踪，本机有效）
上游：[票21](21-resume-fact-gate-veto-grilling.md)（F35 修复后暴露本问题）
