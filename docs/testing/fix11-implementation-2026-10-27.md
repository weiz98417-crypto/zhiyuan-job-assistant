# FIX-11 实现记录（2026-10-27）

## 目标

让用户在当前任务中提出的审批、禁止写入和仅提案要求，进入每一条 Agent 写服务，并在 Worker、参数、来源材料和读回校验不一致时拒绝写入。

## 已实现

- 解析 Offer/JD 材料后仍保留用户的审批与禁止写入指令。
- 将审批范围细分到报告、正式简历、简历提案、画像、记忆候选、投递、岗位发现、面试会话和文件。
- Run Gate 绑定工具名、参数哈希、风险、owner、Worker fencing token、来源材料版本、幂等键和过期时间。
- Repository、Offer、JD、CV、画像、投递、岗位发现、匹配偏好、面试趋势和故事候选写入统一经过 owner、任务、Worker、风险和用户约束校验。
- 简历修改提案使用 resume_proposal 域，不被“不要修改正式简历”误阻断。
- 混合目标工具按主写入域判断；例如禁止记忆仍允许保存 Offer 报告，记忆派生写入单独跳过或拒绝。
- 过期、拒绝、凭证缺失、来源变化、参数变化和结果不确定时不重复派发，改为读回对账或失败。
- 浏览器评分接口关闭趋势写回；持久 Worker 路径才允许受控的面试弱项事件和候选记忆写入。

## 回归验证

- FIX-11、后台 Job、治理、Offer 和面试服务定向回归：7 个测试文件、50 项通过；包含后台 Job 接管后的 Attempt fencing 重绑，以及旧 Worker 提交被拒绝的回归。
- PostgreSQL 专项测试（`postgresql://fix01_fixture@127.0.0.1:45441/postgres` 隔离 fixture）：13 项通过。
- TypeScript：npx tsc --noEmit 通过。
- ESLint：FIX-11 受影响文件通过。

## 环境说明

scan-evaluation-status.test.ts 在当前 Windows 环境因 better-sqlite3 原生绑定缺失而无法启动，属于测试运行环境问题，不是 FIX-11 断言失败。
