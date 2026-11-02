# FIX-22：认证、账号归属、旧缓存与设置回执

日期：2026-11-02。固定审查基点：`0547935`。沿用 UI、HTTP/Agent、持久化独立读回三个已确认边界。仅使用 loopback 专用 PostgreSQL/Redis、合成账号和隔离复制的应用，不操作生产历史、不推送部署。

## 修复行为

| 范围 | 当前行为 |
| --- | --- |
| 注册 | JSON 对象及字符串类型明确校验；显示名 trim 后 1–64 个 Unicode code points，拒绝控制字符、孤立 surrogate 和仅不可见内容，允许中文、重音字符、emoji/ZWJ。非法输入 400 且用户表零变化。界面复用相同显示名和现有密码策略，首位管理员的服务端回执如实展示。 |
| 认证 | 登录、找回及改密不再因 null、数组、畸形 JSON 或对象型密码返回 500。`getCurrentUser` 统一校验真实用户存在、active 状态与 token_version，关闭既有只读入口的撤销令牌缺口。认证错误回执保持 401，依赖失效不伪装为无数据。 |
| 画像与 DNA | 空画像 GET 返回 null，不创建记录，也不从无主 profile.yml 认领目标。普通 HTTP DNA、Agent get_profile 与编排读取只取本人 PostgreSQL，不把 CLI manifest 当成业务读取许可。PATCH 同时更新 data/goals 时一次 upsert，避免相互覆盖。 |
| CLI 来源 | 显式恢复入口要求管理员维护 version/owner/path/hash 清单，校验真实路径，默认拒绝无清单、异主、越根和变更内容。拒绝时源文件不删除、不改归属、不写服务器。 |
| 浏览器导入 | 捕获当前 owner，异步返回与事务提交复核 owner；应用与报告原子导入，profile 配额失败阻止写入、DB 失败补偿旧 owner 精确键；编号与公司/岗位去重，中文状态、加粗评分和报告链接可回导。新增/重复/非法分别计数，坏行不静默丢弃；报告保留真实正文。 |
| 手工薪资 | 0 保留为可见零值；负数及倒置区间显示未保存错误，存储仍保留上次合法值。合法范围及零范围保存后刷新一致，服务器数据不变。 |
| 导出与清理 | 旧页面/旧账号不能触发下载；hash 等待后再次核验 owner。清理当前账号声明的业务表/键，等待读回；取消和失败不宣告成功，其他账号及服务器数据保留。无主缓存隔离与可信 dry-run/恢复/回滚沿用既有机制。 |

设置中的 CLI/Markdown 导入仍是**当前浏览器工作副本**，界面明确不上传云端。它不证明云端持久化完成，也不替代 PostgreSQL 权威数据。批量云端导入需要另行实现认证、source proof、三类实体事务、ID 映射和独立读回；本轮不能把本地导入测试用于关闭该缺口。DATA_CONTRACT 对管理员证明归属且用户主动恢复的读取作了明确例外，普通业务读取仍禁止读旧文件。

## 回归与证据

原始 red/green、fixture、真实浏览器结果、SQL/Redis 读回和源 SHA-256 在 `.private/fix22/`；该目录不提交。可复现测试与合成 fixture 生成器随源码保留，不包含真实账号或密钥。

首次串行全量发生专用 Redis 中断：认证套件 ECONNREFUSED，清理 hook 超时并出现 worker 异常退出。该批不是通过，保留 `full-suite-first-environment-failure.*`。恢复 fixture 后才重新验证；不会把旧报告总数、跳过分支或短 PTTL 当作真实验收。

真实 TTL 验证分开记录：普通 route 集成测试只证明原 3600 秒计数器与 429；`fix22-auth-ttl.postgres.test.ts` 需显式 `FIX22_REAL_TTL=1`，在专用环境真正等待完整一小时，保留 Redis TIME/PTTL、到期前 route 回执 429、到期后 202、计数器新窗口及 PostgreSQL 凭据/申请读回。测试直接以 NextRequest 调用正式 route handler，不经过网络服务器或 middleware；真实网络及 Origin 另由浏览器测试验证，不能称为真实网络全链一小时。只有最终 status=passed 才可关闭真实 Redis 一小时窗口门禁。此前两次中断的 limiter 见证不计通过。

最终源码的第一次全量仍发生一次 forks Worker 意外退出：2731 项通过、132 项跳过，另有周报 7 项保持 pending，进程退出 1。JSON 顶层 success=true 没有反映这次异常，因此该批不认可。保留 full-suite-final.*，独立重跑周报 8/8 通过；后续全量必须另以进程退出码、断言终态与无未处理错误同时判定。

其后 full-suite-final-retry.* 曾完成 2738 通过/132 跳过/退出 0；补薪资回归后，full-suite-salary-final.* 又发生 forks Worker 异常退出，2733 通过、132 跳过、岗位召回 v4 六项 pending，退出 1。该批同样不认可。对应六项单独改用 threads 池全部通过，保留 worker-threads-probe.*；最终全量改用单 worker 的 threads 池，保留原异常和执行池差异，不修改产品来隐藏进程故障。

Redis 不可用回归使用未监听的专用 loopback 端口，证明拒绝连接时返回 503 且 PostgreSQL 零业务写入。新增连接时限及禁止自动重连不构成所有 Redis 故障的命令超时：TCP 已连接但服务端不回应握手或命令的黑洞分支未在本轮验证，仍需独立故障注入与命令期限设计。

复现入口（需事先启动专用 45441/postgres、用户 fix01_fixture 和 56342/0 Redis，guard 不接受其他目标）：

~~~powershell
New-Item -ItemType Directory -Force .private/fix22 | Out-Null
$env:FIX22_REDIS_URL = 'redis://127.0.0.1:56342/0'
node node_modules/vitest/vitest.mjs run src/__tests__/fix22-auth-flow.postgres.test.ts src/__tests__/fix22-auth-unavailable.postgres.test.ts
$env:FIX22_REAL_TTL = '1'
node node_modules/vitest/vitest.mjs run src/__tests__/fix22-auth-ttl.postgres.test.ts
Remove-Item Env:FIX22_REAL_TTL
node scripts/prepare-fix22-browser.mjs
npx e2e run --config e2e.fix22.config.ts --no-cache
node scripts/verify-fix22-browser.mjs
~~~

浏览器和 route 测试各自使用随机数据库、账号或 HMAC 命名空间，不清空共享 Redis。完整小时测试明确 opt-in，不能将默认 skip 当作它的通过证据。

真实 Redis 一小时 route 集成见证已通过：2026-11-02 07:26:17.056Z 至 08:26:17.764Z，实际 3,600,708ms。初始三次 202、第四次 429；到期前仍为 429，到期后 202，新窗口两类计数器均为 1 且 PTTL 3,599,939ms。凭据、token_version、状态及既有幂等申请独立读回不变，三份认证源码 SHA-256 与最终工作区一致。证据 http-full-hour.json、http-full-hour-vitest.json 及退出码 0；中断批次保留但不计通过。

手工薪资补测先在组件及真实浏览器复现 0 显示空白，修正两处空值回退后，设置组件 19/19 通过。真实浏览器另验证 30–40 的保存、负数与倒置零持久化、刷新恢复、0–0 刷新显示；导入首次新增 2、重复导入 2、非法 1、坏 Markdown/JSON 明确拒绝、刷新记录不变，PG 业务快照不变。salary-manual-red.log 与 salary-browser-red.log 保留原失败，不用重试覆盖。

双轴独立审查均无阻断：Standards 核对账号/数据契约、精确暂存范围、专用 fixture guard 与迟到响应；Spec 核对主表 FIX-22 与 ISS-021/033/046/047/048，指出的手工薪资、真实导入计数及 STAR 双向证明缺口纳入最终浏览器。类型检查通过，目标 ESLint 0 错误、3 个既有警告；暂存 diff 格式检查通过。

最终真实浏览器 5/5、0 失败/跳过/重试、退出 0：batch 20261102103342962_32576072，run 01a19bd2-821a-723d-9d5d-153c70013401。浏览器覆盖 A→B→A 草稿与双方实际创建的 STAR、真实落地下载、旧缓存隔离/核验/恢复/撤销、Unicode 注册与 pending 拒登、存在/不存在找回同回执、Origin 拒绝，以及多 tab、晚响应、手工薪资、导入计数和 13 表清理成功/取消/真实事务中止。独立 PostgreSQL 确认新用户 hash/status、本人 CV 不变、找回仅本人一条；Redis 真实计数为 1。browser-final-source-validation.json 的 accepted=true，整个产品 src 与五个执行 harness 共 673 个当前/冻结 SHA-256 全一致。报告 SHA-256 为 7bd4e88f8f2f3f9bfb0fc5bcbcf0cc3df880cdb5754c20d407ed846d94e1cd9b；原失败批次保留。

本轮新增回归文件共 81 条：注册 20、画像归属 16、认证输入 11、真实认证流程 4、Redis 拒连 1、浏览器下载 3、CLI 路由 6、设置交互 19、完整小时 1；真实浏览器五个场景另计。已有 owner、找回与 Markdown 回归同时加强，不能把默认跳过的完整小时用例重复算作普通全量执行。

最终单 worker、threads 池全量完成：376 文件通过、11 文件跳过，共 2739 条通过、0 失败、132 跳过、2871 总数，退出 0。逐断言终态仅 passed/skipped，总数一致，无 pending、未处理异常或仍运行警告；证据 full-suite-threads-final.*、final-acceptance-summary.json。132 跳过包含默认 opt-in 的完整小时 1 条（已另行真实执行通过）、未启用的其他专用数据库 fixture 与真实模型分支，不从本轮推导这些原始规范全部通过。

## 历史影响与剩余门禁

可能受影响的真实记录包括空白显示名、被全局 profile.yml 初始化的目标、无可信归属的 CLI 导入副本、错误评分/状态或空块报告。需只读提取 owner 别名、来源、hash、写入时间及可逆 patch 清单；本轮未扫描或修改生产记录。真实用户逐条确认，证据不足标记需复核；不自动认领、清空或重放。

本轮局部回归不等于原 392 项及扩展案例全部关闭。真实模型质量、38084 线上复验、真实设备、完整备份恢复、Next.js 安全门与前序 PG-only/语音未提交改动保持独立状态。本轮验证针对当前工作区，不能冒充独立干净发布构建。
