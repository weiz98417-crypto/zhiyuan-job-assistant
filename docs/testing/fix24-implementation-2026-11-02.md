# FIX-24：交接、研究委派与父子 Run 交付

日期：2026-11-02；发布进展更新至 2026-11-03。代码修复、隔离验证、真实模型质量与 38084 浏览器验收分别记录；0.14.0 已部署，FIX-24 的完整外部验收仍未完成。

## 实现

- 投递追踪中的谈薪、询问 HR 入口绑定精确 applicationId，并固定先读取该申请、事件、关联 JD/报告及按 application_id 关联的 Offer/报告。公司名相同不能代替关联关系；其他申请和其他账号的 Offer 不进入模型请求。
- 两个入口采用只读契约，完成标准为正确来源绑定和实际回答生成，不再误要求新增 Offer 评估或保存报告。缺失待遇保持未知；谈薪和 HR 问题使用已知条件、备注及报告缺项。
- 跨目标交接冻结目标、当前用户授权、材料 ID/版本/hash/正文、工具交集和读取范围，呈现明确确认卡。确认后经过 Run Admission，在同一 Conversation 创建独立 Run，不改写旧 Run 的目标与 Program。
- 旧任务暂停、新任务创建和审计/通知在同一 PostgreSQL 事务内执行，并校验已核验来源的 snapshotVersion。新建失败会回滚旧任务暂停；并发确认与断网重试复用同一 handoffId。
- 安全切换除 waiting_user/paused 状态外，还要求没有未处理高风险 Gate、未知或尚未验证的副作用、运行中或对账中的 Tool Attempt。旧审批卡不能绕过这些条件。
- 真实 transfer_to_agent 工具的“需要新目标确认”现在传递 wait_user，Tool Attempt 及重放保持等待，避免将可确认的交接错误终止为失败任务。
- 新 Run 保留 Admission 的任务类型、目标及权限；后续模型意图分类不能把它改成另一项任务。模型仅获得允许的冻结来源，旧对话正文不自动跨目标进入请求。
- 原任务撤回资料授权会使旧交接候选失效。新任务收紧权限或再次重置“本轮输入”边界后，冻结材料停止读取和注入；不调用模型，明确等待重新授权或说明新目标。权限集合原本为空时也按新的输入边界处理。
- 研究委派的取消携带父 Worker 的 fencing token，并在同一取消事务中验证。被接管的旧父 Worker 不能取消已交给后继 Worker 的子 Run。
- 观察端 SSE 断开不取消父子执行；重连及会话刷新可恢复相同 delegationId 的开始、完成、消费事件和父回答。

## 回归边界及首败

沿用已确认的 Runtime/AgentChat、持久化业务和浏览器页面三组 seam。本次集成使用专用本机 PostgreSQL 与合成账号，模型流为受控协议响应；不冒充真实模型语义验收。

- 新增 `fix24-application-followup.test.ts`：入口绑定、只读治理及引用/条件/否定/非法 ID 拒绝。
- 新增 `fix24-application-followup.postgres.test.ts`：真实 PostgreSQL、正常 Worker、真实注册工具、API 确认、刷新读回、完整业务表无额外写入、SSE 断开、重复委派、并发确认、事务失败回滚、安全切换拒绝、来源变更、账号隔离及两类后继读取撤回。
- 新增 `fix24-goal-handoff-card.test.tsx`：未经点击不执行、提交期间禁止重复、拒绝后保持可重试、相同冻结 ID 重试、读回未确认时不跳转。
- 加强既有 collaboration 回归：旧父 Worker 失效后子 Run 保留并由后继消费；跨目标候选不改变原目标/契约，允许追加审计事件。
- 首败依次暴露：PG JSON 可选字段使成功提交被误报；并发确认使用不同 createdAt 误报；二次分类改写新任务类型；新建失败遗留旧任务暂停；安全切换缺少 Gate/未知副作用检查；真实工具链错误终止等待；后继撤回权限及空集合等值重置仍使用冻结材料。对应行为均已保留为回归。
- PG 队列的正常空轮询不能作为成功领取；测试对必须领取的前置步骤有界等待，保留非法任务不能领取的负例，不改生产队列时间条件。

## 检查结果

截至 2026-11-03，8 处既有路由类型错误已修复，路由及 FIX-24 专项 149/149 通过，远端 Web 与 Worker 构建通过，0.14.0-r2 已部署。最终 r2 全量回归 2800 通过、0 失败、127 跳过，生产浏览器 canary 8/8 通过；完整交接及谈薪/HR 质量尚未验收，FIX-24 保持待验收。发布身份与独立读回见 [0.14.0 部署回执](../releases/0.14.0-deployment.md)，不同修订的结果不能相加。

| 检查 | 实际结果 | 证据与限制 |
| --- | --- | --- |
| FIX-24 与路由专项 | 149 通过、0 失败 | `.private/release0140-targeted-forks.json`；包含真实 PostgreSQL 隔离回归，不代替真实模型质量验收 |
| 首次 0.14.0 全量 Vitest | 2787 通过、0 失败、127 跳过，退出 0 | `.private/release0140-full.json`、`.private/release0140-full-exit.txt`；使用 forks、单 Worker；结果早于后续 capture 修复，127 项不能算通过 |
| capture 修复及相邻专项 | 64/64 通过 | `.private/release0140-capture-adjacent.json`；生产 canary 发现虚构算术输入中的“、不保存、”未阻止个人信号捕获，已补齐中文禁写及虚构算术识别，并保留跨轮与重新授权回归 |
| 最终 r2 全量 Vitest | 2800 通过、0 失败、127 跳过，退出 0 | `.private/release0140-r2-full.json`、`.private/release0140-r2-full-exit.txt`；389 文件通过、11 文件跳过；跳过项不算通过 |
| 类型检查 | 8 处路由错误修复后通过 | `.private/release0140-typecheck.log`、`.private/release0140-r2-typecheck.log`；4 个路由中 5 个 handler 改为必需 Request/context，3 处测试调用补齐参数 |
| 远端生产构建 | Web（Webpack）及 Worker 均通过 | 服务器 `shared/release-evidence/0.14.0/candidate-build-r2.json`；构建成功不代替完整业务验收 |
| 生产切换 | `2026-11-03T14:36:34.980Z` 切换至 `20261103-v0.14.0-r2` | 服务器 `shared/release-evidence/0.14.0/deployment-switch-r2.json`；应用版本为 0.14.0，发布来自工作区源码快照，不代表 GitHub 已同步 |
| 最终生产浏览器 canary | 8/8 通过；15 张业务表哈希不变；4 次真实 Run 的权威对话读回匹配 | `.private/release0140-browser-r2-final/report.json`、`.private/release0140-production/canary-authoritative-readback-r2.json`；本组验证多轮上下文、算术及页面安全，不替代完整 FIX-24 交接、谈薪/HR 质量和原 392 项验收 |

### 首败与中间修订历史

以下为权限恢复和路由修复之前的真实失败记录；相关阻断已解除，不代表当前部署状态。

| 检查 | 实际结果 | 证据与限制 |
| --- | --- | --- |
| 八文件专项（中间修订） | 145 项：144 通过、1 失败、0 跳过 | `.private/fix24-targeted-final.json`；失败为既有 collaboration PG 负例中的正常队列暂未领取，夹具已改为有界等待，后续聚合见上表 |
| 后续单项 | 真实 transfer 工具整链、后继权限收紧、空权限集合重新限定本轮输入分别通过 | 这些结果来自后续定向执行，不能代替最新聚合回归 |
| 全量 Vitest | 未完成；首次进程以 Windows 原生异常 0xC0000005 退出 | `.private/fix24-full-suite.log` 为空，没有有效 JSON；不能记为通过 |
| 类型检查 | 2026-11-03 重跑退出 1，共 8 处生成的路由类型错误 | 下列 4 个既有路由的可选参数不符合 Next 16.4.0 的声明；独立构建审查确认相关声明与 HEAD 相同 |
| Web 构建 | Turbopack 停滞后终止；Webpack 编译成功后类型检查失败 | `.private/fix24-production-build.log`、`.private/fix24-webpack-build.log`；Webpack 编译耗时 41 秒，不能称完整构建通过 |
| Worker 构建 / 最新测试启动 | 被当前执行权限阻断 | esbuild 子进程 `spawn EPERM`；没有执行完成的验证结果 |
| 专项 ESLint | 2026-11-03 扩大至本项 24 个源码/测试文件，退出 0：0 错误、68 个警告 | 警告集中在既有会话 Hook 的未使用导入/Hook 依赖，以及 `AgentToolCards`、`parseInterviewState`；该结果不代替最终测试与构建 |
| 补丁空白检查 | 2026-11-03 `git diff --check` 通过 | 不代表行为验收 |

### 既有路由构建阻断及后续修复

- `src/app/api/agent/runs/[id]/route.ts`：PATCH/DELETE 的 Request 与动态路由 context 为可选。
- `src/app/api/agent/runs/[id]/steps/route.ts`：POST 的 Request 与动态路由 context 为可选。
- `src/app/api/cv/data/route.ts`、`src/app/api/memory/candidates/route.ts`：GET 的 Request 为可选。

首败时这些声明与 HEAD 一致，不是新增交接路由引入。后续已按用户要求移除可选标记，并同步补齐测试调用参数；类型检查和远端生产构建均已通过。

### 测试环境阻断历史与后续恢复

本机专用 PostgreSQL 端口 45441、55440 在 2026-11-03 检查时均无响应。普通启动遇到 Windows restricted token 错误；申请提升权限启动已有隔离实例时，自动审批服务返回 HTTP 503（模型通道不可用），动作没有执行。这是审批服务故障，不是安全性否决；没有绕过审批，也没有改用生产数据库。

用户确认已恢复完全访问后再次检查：普通 Node 子进程可以启动，但 Vitest 的 esbuild 仍为 `spawn EPERM`；两个 PG 端口仍无响应，`pg_ctl` 仍报 restricted token 87，提权审批再次返回同一 503。类型检查仍为上述 8 处既有错误，补丁空白检查通过。执行端权限尚未实际恢复，最新专项和全量没有运行成功。

上述是权限恢复之前的检查记录。后续已恢复本地隔离 PostgreSQL 和测试执行，完成 149/149 专项及远端 Web/Worker 构建。生产 canary 发现的 capture 问题修复后，最终 r2 全量回归与浏览器 canary 已完成，结果见上表；完整外部验收证据补齐前，不关闭 FIX-24。

## 独立双轴审查与剩余验收

Standards 轴指出缺少安全切换守卫；Spec 轴指出真实工具链等待被错误终止，以及后继读取撤回/输入边界缺口。均以真实 PG 负例或整链 Worker 回归复现后修复。

2026-11-03 追加只读复核：PG 新旧任务切换事务、source snapshot CAS、安全守卫、研究父 Worker fencing 与后继读取边界未发现新增确定性阻断。该复核未运行测试，不构成最终验收。

0.14.0-r2 已于 `2026-11-03T14:36:34.980Z` 部署，最终全量和生产 canary 已通过各自已执行范围。完整 FIX-24 真实浏览器交接与刷新、真实模型谈薪/HR 内容质量、原 392 项和扩展规范尚未全部验收，因此 FIX-24 保持待验收。当前发布包含工作区先前 PostgreSQL-only/语音改动，源码快照部署不能代表这些改动已全部独立提交或推送。
