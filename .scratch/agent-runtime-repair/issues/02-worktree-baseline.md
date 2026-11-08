# 工作区基线与未提交改动归组

Type: task
Status: claimed
Blocked by:

## Question

在开始修复前，把当前工作区的大量未提交改动整理成可解释的基线，避免后续每张票的 diff 混入半成品契约改动：

- 盘点当前未提交文件（本轮修复前的 105 处 + 本轮变更），按主题分组：浏览器 loop 清理、定位交付、intent 约束、handoff 白名单、offer/CV、文档/配置等。
- 找出“测试已改、源码未跟上”或“源码已改、测试未跟上”的成对文件，列出每个半成品的状态与风险。
- 提出 commit/stash 分组方案；所有提交/回退/分支操作先给用户确认，禁止 `git reset --hard`、`git checkout --`、`git clean`。
- 建议建立 `fix/agent-runtime-reliability` 分支并在干净基线上实施；保留可追溯的原始改动。
- 输出：`.scratch/agent-runtime-repair/research/worktree-baseline.md`，包含 `git status` 分类表和建议提交顺序。

## Answer

<!-- 完成时填写：分组结果、已确认的基线 commit/branch、仍需用户决定的契约项 -->
