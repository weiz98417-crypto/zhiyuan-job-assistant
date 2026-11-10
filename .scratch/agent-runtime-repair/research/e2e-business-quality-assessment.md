# 票 18 研究：E2E 观察逐条现状评估

日期：2026-11-09。来源 docs/testing/full-test-report-2026-11-05.md（14 条 E2E-001–014）。主代理对照当前代码核查。

## 产品/内容缺陷（运行时 map 范围内）

- **E2E-002 标题+徽标合并**：SessionList.tsx:113-114 单一文本节点渲染 `{title}{archived?"（已完结）":""}` → 精确标题定位失败。修：标题与状态徽标拆独立语义节点 + 稳定 test id。**可修**。
- **E2E-004 CV 读回混入并发元数据**：agent-read-service.ts:157-158 向 CV data 加 writeToken/reservedVersionIds；严格业务比较失败。修：业务读回投影剥并发元数据（白名单），元数据单独验证。**可修**（与票 11 audience 投影同源）。
- **E2E-012/013 定位无来源薪资/未提供经历断言**：positioning-grounding.ts 已有 verifyPositioningGrounding（grounded/unsupported），但 prompt 聚焦履历事实，未显式覆盖无来源薪资/市场判断与「未提供→断言不存在」。修：扩展 grounding 硬规则 + 回归。**可修**。
- **E2E-014 自动裁判漏判**：run-review judge 缺确定性硬规则前置（无来源数字薪资/无依据经历/绝对上限/一问多答）。修：deterministic pre-check 先于 LLM judge，硬失败不可被绿灯覆盖。**可修**。

## 测试契约（产品状态本身正确）

- **E2E-005 面试 waiting_user vs 期望 succeeded**：票 14/19 已确立 waiting_user 为合法终态（交付题目等待回答）。修 turn() 契约：交付题目允许 waiting_user、控制动作允许 succeeded，核对题目/轮次/读回。**修测试契约**。

## 已由先前工作/当前状态解决

- **E2E-007 Chromium spawn UNKNOWN**：票 01 已建 Playwright Chromium 156 就绪。→ fixed（票 01）。
- **E2E-010 新闻摘要缺 key**：本会话已配 .env.local DEEPSEEK_API_KEY。→ fixed（需复测摘要质量）。
- **E2E-011 Vitest 报告时序竞争 exit1**：本会话全量 run 干净退出（2929 通过/0 失败/exit0）。→ fixed（当前退出码/摘要一致）。
- **E2E-006 memory 构建 panic + Next 安全门禁**：本会话 Next build 通过。→ fixed-by-current-build（需复测隔离构建 hash 固定）。

## 接受风险 / 超出范围（环境/外部/测试基础设施）

- **E2E-001 ASR SQL→SKU**：外部 ASR 服务返回错误，非 Agent 运行时；map 明确排除非运行时业务模块。→ **out-of-scope**（转 ASR 服务 owner；grounding「未确认标未知」原则已覆盖下游）。
- **E2E-003 applied 筛选无卡片**：tracker 筛选逻辑正确（page.tsx:104-105 statusFilter 校验）；报告自述总数含全部状态、fixture 可能被污染。→ **accepted-risk**（fixture 污染嫌疑，需干净 DB 复测证据）。
- **E2E-008 fixture 用户名污染**：测试数据基础设施，干净 DB 通过。→ **accepted-risk**（或修 fixture 唯一化）。
- **E2E-009 字体 ORB 阻断**：隔离浏览器网络策略，视觉保真阻断、非功能。→ **accepted-risk**（视觉验收记录字体状态）。

## 决策点

1. E2E-001 是否 out-of-scope（外部 ASR）？
2. E2E-003 accepted-risk（fixture 污染）还是深入查？
3. E2E-004 投影白名单修复 vs 仅改测试契约？
4. E2E-012–014 内容质量硬规则 rubric 阈值定义。
5. 本轮实现范围：产品/内容修复（002/004/012/013/014）+ 测试契约（005）现在落地？