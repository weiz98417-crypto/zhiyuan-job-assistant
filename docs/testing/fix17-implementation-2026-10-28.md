# FIX-17 实现与验证记录（2026-10-28）

状态：只完成第一切片“会话可见性与错误映射”。FIX-17、ISS-020 和 ISS-052 保持开放，不能以本记录声称置顶、撤回或草稿验收已完成。未推送或部署。

## 本次实现

- 会话详情在读取 durable memory 前拒绝隐藏行，返回与不存在、他人会话一致的 404；公共会话读回层也先过滤隐藏行，避免 memory principal 异常成为详情 500。
- GET/PATCH 在数据库查询前验证规范正整数 ID 和 JavaScript 安全整数范围；非法 ID 返回 400，坏 JSON 返回 400。
- 普通标题、置顶等 PATCH 在操作前验证所属会话存在且可见；隐藏、不存在或他人会话返回 404。浏览器仍不能写入 messages，Worker 独占正文约束保留。
- 内部读写异常只返回固定安全文案，原始错误保留在服务端日志。
- 认证错误分类复用 `auth-guards.ts` 的既有明确错误集合。缺失或无效 Cookie 返回 401；有效 JWT 后的数据库就绪失败返回安全 500，避免服务故障被当成登录失效。

## 验证证据

`src/__tests__/fix17-session-visibility.postgres.test.ts` 在 45441 的随机独立 PostgreSQL 数据库调用真实 GET/PATCH、repository 和 memory reader，只有认证身份在该文件替换。覆盖隐藏行、非法 ID、他人/缺失会话、禁止写入后的原字段读回、正常正文、401，以及隔离库内临时重命名表触发的真实查询异常；表名在 finally 中恢复。

`src/__tests__/fix17-session-auth.postgres.test.ts` 仅替换 Next cookies 读取边界，保留真实 JWT 签发、验证及数据库就绪过程。缺失与无效 Cookie 为 401；有效签名 Cookie 下通过不存在的测试 schema 路径触发就绪故障，GET/PATCH 均为安全 500。

- 首个原反例真实返回 500，修复后返回 404：`.private/fix17/visibility-red.json`、`visibility-green.json`。
- ID、隐藏写入和错误映射先保留失败证据，再复跑：`validation-red.json`、`mutation-red.json`、`mutation-green.json`。
- 认证阶段故障先返回错误的 401，再修正为 500：`auth-red.json`、`checked-green.json`。
- 最终定向 5 文件 29 项全部通过；TypeScript、定向 ESLint 和补丁空白检查通过。
- 首轮全量 2614 项，2375 passed、0 failed、239 skipped；其后补入认证审查反例，最终全量 2615 项，2376 passed、0 failed、239 skipped，报告 `success=true`，证据为 `.private/fix17/full-suite-reviewed.json`。跳过分支保持专用数据库/真实模型隔离要求，不能计为通过。

所有 fixture 均为合成账户与独立本地数据库，没有访问生产数据。本轮没有浏览器或 38084 验收；HTTP handler 集成证据不能替代真实页面交互。

## 两轴审查

Standards 初审发现既有认证阶段数据库故障误映射 401 的缺口，已补真实认证边界反例并修正；增量复核 0 项新增问题。Spec 初审及增量复核均无本切片阻断项。两轴均只读审查，没有修改文件。

## 后续切片

- 置顶与取消置顶需要实际服务端写入、独立 GET、刷新及新浏览器读回；当前实现仍有只更新本地缓存的缺陷。
- 五秒撤回需要服务端恢复同一 ID 与正文，并完成失败回退、过期、重放、再次删除及并发验证；本切片没有开放隐藏行的普通 PATCH 来替代恢复协议。
- SPA 返回及 A/B 会话的文本、附件草稿需独立保存和恢复，按加载完成与 owner/session 代际核对输入锁；既有 readiness 窄测试不能替代本轮真实页面复现。
- 元数据检查与写入间的并发隐藏竞态随后续原子元数据/撤回切片一起验证。本轮的拒绝证据针对请求到达前已经隐藏的会话。
- FIX-16 记录的 Next.js 16.4.0 安全门禁继续阻断发布构建；本轮没有变更依赖版本，也没有据此宣称可部署。
