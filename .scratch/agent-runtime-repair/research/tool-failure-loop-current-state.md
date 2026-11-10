# 票 14 研究：工具失败/参数错误/策略拒绝循环现状

日期：2026-11-09。主代理直接盘点（子代理额度受限），关键路径逐行核实。

## 1. 参数解析失败

- server-runner.ts:617 `try { params = JSON.parse(tc.arguments); } catch { continue; }` —— **静默跳过**：模型收不到任何反馈、不计失败、可能下一轮重发同样坏调用（无进展空转）。
- 注册表 parameters 仅是 OpenAI tool schema 元数据（registry.ts:49,102-125），execute 不做 schema 校验；坏类型由工具 handler 自行处理（常 throw→transient→autoRetry）。
- 无「validation error + 参数 schema 回灌」机制。

## 2. policy_denied

- 三条拒绝路径：JD 阻塞工具（:625，仅 hint）、enforceToolPolicy（:786，TOOL_DENIED ctx+continue）、enforceToolGovernance（:796，同）。
- **均不计 consecutiveFailures/autoRetryCount**（:926 `else if (category !== "policy_denied")`）；ERROR_CATEGORY_ACTIONS.policy_denied = {autoRetry:false, degradeToUser:false}（:87）。
- 无专用拒绝计数 → 模型若反复调用被拒工具，可空转到 maxIterations=5。hint「改用安全能力」（:1006）是唯一引导。

## 3. 三个上限

- consecutiveFailures>=2（:1030）、autoRetryCount>MAX_AUTO_RETRY=2（:429,:1036）、maxIterations=5（types.ts:11,:1043）。
- **三者都 yield `error`+done** → engine pendingRecoverableFailure → recoverable → 整轮恢复（票 08 tool→replan），不是用户安全终态回复。
- 已有安全回复模式：degradeToUser（permanent/need_user_input，:980-987）push errorObs+forceTextOnly → 模型写用户解释。

## 4. readBackVerified/effectState/部分成功

- engine 已消费（票 07/08/11）：terminalToolFailure、completedEffectCriteria、effectState 透传、已写操作不重跑。
- 部分成功：成功工具留 ctx/completedCriteria；失败按 category 处理。loop 终态若改 text+done 仍走 finalize，不绕过 effectState 对账。

## 票 14 决策点

1. 坏参数：error+schema 回灌 + 计失败，禁静默 continue。
2. policy_denied：专用拒绝计数（不计工具失败但计无进展），达上限→安全解释/请求授权。
3. 三上限达限：text+done 用户安全终态，替代 error→整轮恢复。
4. readBackVerified/effectState 停止条件：维持 engine 现状（已正确），注明接受。