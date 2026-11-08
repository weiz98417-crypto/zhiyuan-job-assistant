# 工作区基线与未提交改动归组

Type: task
Status: resolved
Blocked by:

## Question

在开始修复前，把当前工作区的大量未提交改动整理成可解释的基线，避免后续每张票的 diff 混入半成品契约改动：

- 盘点当前未提交文件（本轮修复前的 105 处 + 本轮变更），按主题分组：浏览器 loop 清理、定位交付、intent 约束、handoff 白名单、offer/CV、文档/配置等。
- 找出“测试已改、源码未跟上”或“源码已改、测试未跟上”的成对文件，列出每个半成品的状态与风险。
- 提出 commit/stash 分组方案；所有提交/回退/分支操作先给用户确认，禁止 `git reset --hard`、`git checkout --`、`git clean`。
- 建议建立 `fix/agent-runtime-reliability` 分支并在干净基线上实施；保留可追溯的原始改动。
- 输出：`.scratch/agent-runtime-repair/research/worktree-baseline.md`，包含 `git status` 分类表和建议提交顺序。

## Answer

交付：[research/worktree-baseline.md](../research/worktree-baseline.md)。用户确认「按 12 主题提交 + .scratch 跟踪保留」后已执行。

- **基线分支**：`fix/agent-runtime-reliability`，从 `master@9fb5aa5` 携改动建分支，master 不动；未用 reset/checkout/clean。
- **12 个主题提交**（a986127..e516f80）：C1 chore(git) ignore .e2e · C2 fix(agent) loop 清理+前端边界 · C3 feat(agent) intent 约束 · C4 fix(agent) 定位接地 · C5 fix(agent) interview · C6 fix(agent) offer · C7 feat(agent) 求职扫描（scan-worker+discovery-criteria 同提交）· C8 fix(ai) 网关/JSON · C9 fix(runtime) 终态受众/投影 · C10 docs(test) 报告+e2e 配置 · C11 chore(config) tsconfig · C12 chore(tracker) 地图/票据。
- **基线验证**：`git status` 干净（.e2e 已 ignore）；`tsc --noEmit` exit 0；`npm run build:worker` exit 0。
- **全量保留**：83 改 + 46 未跟踪全部纳入主题提交，无回退；混合文件整文件归组（禁交互式 add -p）。
- **仍需后续票决定的契约项**：handoff 白名单扩/收 ×4 → 票 15；lifecycle 失败回复断言 ×5 + manifest 标记 ×1 + evaluate_jd 只读管线 ×1 → 票 16（evaluate-jd.ts:32 源码未跟上，联动 18）。11 个真实失败在基线后仍存在，按规划由 15/16/18 修复。
- **解锁**：票 05（模型流策略）/06（提供商链路策略）的前置 02 已满足。
