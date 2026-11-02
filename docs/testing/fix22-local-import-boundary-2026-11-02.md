# FIX-22 本地导入与云端权威边界

`/api/data/import` 是用户主动点击“从 CLI 导入”后调用的旧材料恢复入口。管理员先核验来源账号、文件清单和 SHA-256，维护 `config/cli-import-manifest.json`；接口仍须验证当前账号、清单 owner、精确文件哈希和目录边界。未建立可信归属时保留原文件并拒绝读取，不能把当前登录账号当作旧文件归属证明。

普通画像、DNA 与 Agent 画像上下文均从当前账号的 PostgreSQL 数据读取。可信恢复清单不构成正常业务读取全局文件的授权，也不会触发 GET 偷写画像或云端业务记录。

设置中的 CLI 与 Markdown 文件导入目前仅恢复当前账号的浏览器资料。应用和报告以 IndexedDB 事务保存；画像按账号存储，失败时恢复之前的值；回执分别说明新增、重复与非法条数。界面明确提示本地导入不会写入云端，不能将其描述为 PostgreSQL 持久化、跨设备同步或正式云端迁移。

后续若需要把已核验的旧材料迁入云端，应独立实现经认证的写入接口、应用与报告及画像的事务和 ID 映射、来源哈希、幂等冲突策略以及独立 PostgreSQL 读回。FIX-22 的本地边界回归完成不代表该任务完成，也不关闭全量 PostgreSQL cutover 或完整 E2E 发布门禁。

本轮嵌套 YAML 回归通过真实签名 Cookie 和隔离 PostgreSQL 调用导入 HTTP 接口，再将真实响应交给设置页面完成导入，独立读回浏览器画像，并核实 PostgreSQL `profiles` 集合仍为空。`candidate.full_name`、`compensation.target_monthly_salary_min/max`、目标岗位数组和 archetype 不再因手写 YAML 解析丢失。缺失薪资或非法结构明确列为无效画像，不静默变成 0；显式 0 边界可保存。
