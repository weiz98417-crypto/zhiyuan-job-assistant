# 认证参数补测交付证据（2026-11-30）

## 状态与边界

- 本轮只新增测试、测试 runner 和本证据记录；未修改 `src`、`package.json`、共享 fixture 或数据库，未提交、部署或启动浏览器。
- 静态验证：4 个 runner `node --check` 通过；新增 4 个测试文件经 e2e 收集为 **11 项**（未执行，不得记为通过）。
- 全仓 `npx tsc --noEmit` 仍有其他页面测试的既有错误；按新增 auth 文件过滤后无错误。默认 e2e 全量收集当前被其他文件重复生产 `pgF1R` session 阻断，因此 runner 会临时生成根目录窄范围配置并仅删除该自有文件，避开共享配置/其他套件。

## 覆盖映射

| ID | 新增覆盖 | 独立证据 |
| --- | --- | --- |
| PG-AUTH-005 | 顺序首注册（首位密码恰好 16 字符）、后续成员 pending；双标签屏障并发首注册、唯一 active superadmin | 隔离空库用户数量/角色/状态；并发 HTTP 状态；脱敏 JSON |
| PG-AUTH-008 | 6 次 401 后第 7 次 429、正数 `Retry-After`；真实等待广告窗口后正确登录 | UI、NET 状态/头部/时序、身份读回；测试不删 Redis 键 |
| PG-AUTH-011 | 两标签改密；禁用后暂停下载和 API 写入跨越撤销再放行；角色提升后旧 token/旧权限；各项恢复 | 旧 token 401、旧 admin API 403、下载无 `Content-Disposition`、写入 401、旧标签回登录、恢复身份 |
| PG-AUTH-002/003 | 登录身份与刷新读回；非法 JSON、数组、null、缺字段、字段类型错误 | HTTP code、身份 username/role |
| PG-AUTH-006 | 显示名空白/控制字符/65 字符拒绝、64 字符及 trim 接受；注册服务端类型/格式/重名参数 | UI、DB 唯一新增行、400/409 |
| PG-AUTH-007 | 成员密码 72 字节接受、73 字节拒绝、邮箱账号标识拒绝 | UI、DB 写入数；首位 admin 16 字符在 005 |
| PG-AUTH-009 | 找回 1/321 字符拒绝、pending 与不存在账号统一 202、trim、pending 不生成申请 | HTTP、DB 申请行数 |
| PG-AUTH-010 | 改密非法 JSON/body/缺字段/当前密码错误/常见新密码；失败不变 tokenVersion | HTTP code、DB 版本、会话仍有效 |

所有新增测试显式超时、`workers=1`、`retries=0`、`trace=off`、`video=off`；证据只记录状态、数量、角色和布尔值，不记录密码、JWT、cookie 或 CSRF 值。

## 环境与串行执行命令

依赖：Node 24、已安装依赖、Next 生产构建、PG `127.0.0.1:45441`、Redis `127.0.0.1:16379`、Chrome CDP `127.0.0.1:39285`、PG-F1 Web `38086`。空库测试另需空闲 `38087/38088`。**禁止 5432。**

```bash
cd "C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered"
# 先重建全新 PG-F1 batch；以下测试会改变 authReset 密码及临时用户状态
npm run e2e:pg-f1:seed -- --batch=<新batch>
node scripts/run-pg-f1-app.mjs web
node scripts/run-pg-f1-app.mjs worker

# 005：每个场景新建 qa_pg_empty_auth_* 库和独立 Web；保留旧库，绝不 DROP
node scripts/run-empty-auth-browser.mjs --output .private/full-browser-20261130/auth-empty-<新目录>
# 最小单场景验证：
node scripts/run-empty-auth-browser.mjs --mode=concurrent --output .private/full-browser-20261130/auth-empty-concurrent-<新目录>

# 008/011/参数：每个文件前仅清理专用 Redis 认证限流键，串行执行
node scripts/run-empty-auth-parameters.mjs --output .private/full-browser-20261130/auth-parameters-<新目录>
# 最小 008 验证（真实等待约 15 分钟，不能删键冒充恢复）：
node scripts/run-empty-auth-parameters.mjs --grep PG-AUTH-008 --output .private/full-browser-20261130/auth-008-<新目录>
```

runner 将脱敏证据写入对应输出目录的 `evidence/`；空库 seed 另写脱敏公开 manifest 到本目录。重跑空库默认使用新 batch；同名 batch 故意失败，绝不复用非空库。

## 主会话执行结果（2026-11-30 续测）

- PG-AUTH-005 顺序首注册：pass，证据 `.private/full-browser-20261130/continuation-auth-empty-b11-r3/sequential/`。
- PG-AUTH-005 并发首注册：**fail（P0）**，两个独立空库均出现两个 active superadmin；证据 `continuation-auth-empty-concurrent-b12-r5/` 与 `continuation-auth-empty-concurrent-b13-r6/`。
- PG-AUTH-008：pass，真实等待 `Retry-After` 903 秒后恢复登录；证据 `continuation-auth-parameters-b11-r2/auth-rate-limit/`。
- PG-AUTH-011：3/3 pass，覆盖改密旧标签、禁用后旧 token 重放、角色变更后旧 token 重放；真正在途下载/写入竞态仍未执行，证据 `continuation-auth-session-b13-r5/`。
- 请求参数 5/5 pass，证据 `continuation-auth-parameters-b11-r2/auth-parameters/`。
- 以上结果取代下文“未执行”状态；Redis 不可用 FAULT、自然过期、PG-AUTH-001 密码显隐仍 blocked/open。

## Blocker / 未执行项

- 主会话已执行上述项目；未执行项以本节和续测报告为准，不能把 blocked 折算为通过。
- PG-AUTH-008 的 Redis 不可用 FAULT 分支、PG-AUTH-011 自然过期、PG-AUTH-001 密码显隐入口仍未覆盖；不能用本轮结果折算完成。
- 若 38087/38088 被占用或生产构建缺失，005 阻塞；先释放端口/完成构建，再用上述单场景命令验证。

## 潜在产品风险（静态源码线索，待实测定性）

1. `src/app/api/auth/register/route.ts` 的“统计 active admin → 判首管理员 → 插入”无事务/锁；并发首注册可能出现多个 superadmin，005 并发用例按规格拒绝假通过。
2. 同路径重名竞争依赖唯一约束，可能返回 500 而非 409；非 active 账号在零管理员时还存在自动提升逻辑，需另行安全评估。
3. `src/middleware.ts` 仅信旧 JWT 的角色/版本，DB 版本校验在 API；旧标签可能短暂保留管理外壳，最终必须由 API 401/403 和前端跳转兜底。
4. `src/app/api/export-file/route.ts` 的 POST/GET 未见认证/owner 校验；本轮下载竞态使用受认证的报告 PDF 端点，该通用导出端点风险单独保留，不能因 PDF 用例通过而关闭。
