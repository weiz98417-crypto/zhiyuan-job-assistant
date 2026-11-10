# E2E 业务与内容质量清零

Type: grilling
Status: resolved
Blocked by: 16（已解除）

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

2026-11-09 grilling，用户确认：实现产品/内容修复；E2E-001 out-of-scope、E2E-003 accepted-risk；E2E-004 投影白名单。评估见 [e2e-business-quality-assessment.md](../research/e2e-business-quality-assessment.md)。

### 逐条结论

| 编号 | 结论 | 处置/证据 |
|---|---|---|
| E2E-001 ASR SQL→SKU | **out-of-scope** | 外部 ASR 服务返回错误，非 Agent 运行时（map 排除非运行时业务模块）；转 ASR owner。下游「未确认标未知」由 grounding 覆盖。证据 `.private/fix14/.../voice-recording-evidence.json` |
| E2E-002 标题+徽标合并 | **fixed** | SessionList.tsx 标题与「已完结」徽标拆独立节点 + data-testid（session-title/session-status-badge）。回归 ticket18 源码契约 |
| E2E-003 applied 筛选无卡片 | **accepted-risk** | tracker 筛选逻辑正确（page.tsx:104-105）；报告自述总数含全状态、fixture 污染嫌疑。需干净 DB 复测证据 `.private/fix19/.../trace.md` |
| E2E-004 CV 并发元数据 | **fixed** | cv-storage.ts `projectCvBusinessDocument` 剥 writeToken/reservedVersionIds，业务比较稳定、元数据单独验证。回归 ticket18 |
| E2E-005 面试 waiting_user | **fixed（测试契约）** | interview-worker.e2e.ts turn() 默认接受 succeeded/waiting_user（交付题目合法终态），内容/读回断言守护真实失败。产品状态正确（票 14/19） |
| E2E-006 memory 构建 panic | **fixed-by-current-build** | 本会话 Next build 通过；隔离构建 hash 固定需复测 `.private/spec40/memory-browser/build-*.log` |
| E2E-007 Chromium spawn | **fixed（票 01）** | Playwright Chromium 156 就绪（票 01 测试环境基线） |
| E2E-008 fixture 用户名污染 | **accepted-risk** | 测试数据基础设施，干净 DB 通过；建议 fixture 唯一化。证据 `.private/lifecycle-repair/fix22-registration-fresh.log` |
| E2E-009 字体 ORB | **accepted-risk** | 隔离浏览器网络策略，视觉保真阻断、非功能；视觉验收记录字体状态 |
| E2E-010 新闻摘要缺 key | **fixed** | 本会话已配 .env.local DEEPSEEK_API_KEY；摘要质量需真实模型复测 |
| E2E-011 Vitest 报告竞争 | **fixed** | 本会话全量干净退出（2929 通过/0 失败/exit0），退出码与摘要一致 |
| E2E-012 无来源薪资/市场 | **fixed** | grounding prompt 增无来源薪资/市场硬规则 + career-positioning-result 确定性硬规则（无来源薪资区间/岗位密度比较）。回归 ticket18 |
| E2E-013 未提供经历断言不存在 | **fixed** | grounding prompt + 确定性硬规则（未提供→断言没有/没做过 判 unsupported，用户明确说过除外）。回归 ticket18 |
| E2E-014 裁判漏判 | **fixed** | 确定性硬规则先于 LLM judge（hasUnsupportedPositioningClaims 经 isUsableCareerPositioningResponse 门禁），硬失败不可被绿灯覆盖；run-review 确定性结论不被 LLM 降级。回归 ticket18 |

### 内容质量 judge rubric（E2E-012–014 验收阈值）

确定性硬失败（任一即 fail，LLM 裁判不可覆盖）：①无工具来源/用户依据的具体薪资数字或区间当成事实；②无依据的岗位密度/供给比较或「都够得着」绝对判断；③把用户未提供的经历/技能/工具断言为「没有/没做过」；④要求一个问题却列多个独立追问。 hedged（待验证/假设/如需）或用户已提供则放行。LLM grounding 仅补充语义核验，不能推翻确定性硬失败。

### 验证（2026-11-09）

- 新增 8 回归全绿（CV 投影×2、定位硬规则×5、标题分离×1）；定位/career/lifecycle 套件 83 测试绿（新硬规则无误报）。
- 门禁：tsc 0 错、eslint 0 error、build:worker + Next build 通过。
- 需真实模型/浏览器复测项（E2E-003/006/010 及定位七轮内容）已记录证据路径，留待发布前 canary 重跑。
