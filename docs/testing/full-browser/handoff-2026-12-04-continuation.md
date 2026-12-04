---
status: in-progress
branch: fix/agent-runtime-reliability
timestamp: 2026-12-04T23:40:00+08:00
supersedes: handoff-2026-11-30-continuation.md
---

# Handoff — 纸鸢求职全量浏览器续测（2026-12-04）

## 当前状态

- 分支 `fix/agent-runtime-reliability`；测试基础设施提交 `75265a0` 与本批 harness/文档修复均已推送。
- 公开 fixture：batch `continuation_b23`，数据库 `qa_pg_f1_continuation_b23`，业务日期 2026-11-30。
- 覆盖账本：926 ID = 57 pass / 13 fail / 151 blocked / 705 not_run。同一 ID 任一 variant fail/blocked 即按 fail/blocked 记，不代表测试条数。
- 本批报告：`docs/testing/full-browser/continuation-report-b22-b23-2026-12-04.md`。
- batch 23 已被测试改写（CV、session、interview rounds、reminders 等），下一轮必须重新 seed，禁止直接复用。

## 环境

- PostgreSQL：`127.0.0.1:45441`（禁止 5432）
- Redis：`127.0.0.1:16379`
- PG-F1 Web：`127.0.0.1:38086`
- Chrome CDP：`127.0.0.1:39285`，profile `C:/Users/Admin/Documents/求职/qa-chrome-profile`
- Worker：`node scripts/run-pg-f1-app.mjs worker`
- 启动 Web/Worker/Chrome 用 PowerShell `Start-Process` 脱离会话；普通后台任务 10 分钟会被回收。

## 本批已关闭的 harness 问题

- CV 保存反馈遮蔽第二次保存、版本菜单动画竞态、删除后菜单关闭、dirty 对话框 `alertdialog`。
- JD PDF CDP 下载取消：改为 UI href + 同源 fetch 字节；服务器缺 `chromium_headless_shell`，已从 npmmirror 补装。
- Interview 跨文件会话污染、Agent 首屏未就绪、旧空态文案、计划流 composer 等待。
- Tracker 庆祝在模态 Sheet 背后不可达：按真实用户先关 Sheet；该可达性缺陷仍 open。
- Offer 确定年现金只含保证奖金；测试期望改为 420K/384K，奖金保证能力缺口仍 open。
- A11y label 名称把 select 选项拼入；改为剥离控件节点后的 label 文本。
- PG-AUTH 后 auth-reset 密码被改；跑 session-lifecycle 前恢复 fixture 密码。
- smoke 旧账号改为 `authAdmin` / `pgF1R`。
- Agent handoff `persistInConversation=false`：改断言 Run、agent、持久化会话标题、刷新单 Run、URL 参数清空。
- Performance admin/users 是客户端筛选，移除不存在的 `?status=pending` 网络等待。

## 仍开放的产品缺陷

- P0：CONT-CV-XSS-001、CONT-AUTH-RACE-001、CONT-JD-IDENTITY-001、CONT-SET-EXPORT-001。
- P1：CONT-JD-XSS-001、CONT-JD-HANDOFF-DUP-001（saved-JD handoff 先判 jdText，忽略 jdId，重复创建 JD/报告/投递）。
- 空库并发首注册本批再次复现两个 active superadmin。
- PG-AUTH-008 已真实等待 903 秒通过，限流窗口未被测试删除。
- P2：CONT-SEC-HEADERS-001、CONT-A11Y-LABELS-001、CONT-A11Y-COMPARE-001、CONT-TRACK-FOCUS-001、CONT-TRACK-CELEBRATION-001、CONT-PERF-SESSIONS-001、CONT-PROFILE-RESET-001、CONT-OFFER-BONUS-001。
- reduced-motion 仍因 CDP target 所有权 blocked；不得 mock `matchMedia`。

## 下一步顺序

1. 先修 4 个 P0 + 2 个 P1，再补浏览器回归；当前 57 pass 不能折算全量。
2. 修 fixture 可重复性：Tracker `evaluated 2` 重跑会保留旧轮次，状态从 evaluated 加同轮次不会迁移 interview（CONT-TRACK-STATE-001）。
3. 为 saved-JD handoff 增加“JD 数量不变、报告绑定原 JD、无隐式投递”的回归，防止 CONT-JD-HANDOFF-DUP-001 复发。
4. 扩充 W3 附件/12×16/Run Gate；W4/W5 独立 fixture、W6 LIVE/DEVICE/FAULT 仍需单独授权与预算。
5. 下一轮重新 seed batch 24，不复用 batch 23。

## 常用命令

```bash
npm run test:e2e:browser:pg-f1 -- --files=tests/browser/pages/cv-matrix.e2e.ts --trace on --output .private/full-browser-20261130/<new>
node scripts/run-empty-auth-parameters.mjs --only=auth-session-lifecycle --output .private/full-browser-20261130/<new>
E2E_EMPTY_AUTH_CDP_ENDPOINT=http://127.0.0.1:39285 node scripts/run-empty-auth-browser.mjs --mode=concurrent --output .private/full-browser-20261130/<new>
node scripts/backfill-browser-coverage.mjs <run-dir> [...]
npx tsc --noEmit
npx eslint src tests/browser scripts --quiet
```

## 安全边界

- 不使用生产、不访问真实用户、不向外部平台投递或发送消息、不接受外部 Offer。
- `.scratch/` 含部署私钥，禁止读取、stage、输出或迁移。
- `.private/` 禁止入库；凭证/secret/key 不写入文档与日志。
- 首失败目录不覆盖；后续通过只标 flaky/已修正。
