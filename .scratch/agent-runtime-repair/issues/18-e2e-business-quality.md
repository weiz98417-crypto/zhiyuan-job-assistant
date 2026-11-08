# E2E 业务与内容质量清零

Type: grilling
Status: open
Blocked by: 16

## Question

在测试基线恢复后，处理既有 E2E 报告中的业务/体验问题，并给每条一个明确结论：

- E2E-001 ASR 把 SQL 识别为 SKU：术语纠错/上下文偏置方案。
- E2E-002 会话标题与状态徽标合并：可访问性/交互定位修复。
- E2E-003 已投递筛选 9 条但不渲染卡片：先区分 fixture 污染与真实渲染回归，再决定修复。
- E2E-004 CV 读回混入 writeToken/reservedVersionIds：投影字段白名单。
- E2E-005 面试 run 实际 waiting_user 与测试契约不一致：修产品还是修契约。
- E2E-006 memory 隔离构建 panic + 安全升级门禁：构建/安全门禁修复。
- E2E-012/013/014 定位内容质量：无来源薪资、未提供经历断言、自动裁判漏判；定义验收阈值和 judge rubric。
- 每条以 fixed / accepted-risk / out-of-scope 关闭；需要真实模型和浏览器回归的，记录证据路径。
- 验收：E2E 业务观察全部有结论；内容质量回归有可重复用例。

## Answer

<!-- 决议 + 每条 E2E 的归属和结论 + 复测证据 -->
