# Agent 失败在聊天列零解释（F17）

Type: task
Status: resolved
Blocked by: 无

> 已实现（2026-11-13）：`permanentToolObservation` 区分四类并给可读原因 + 重试能力——写入可能已生效(applied/unknown)→`never`+「先核对避免重复写入」；治理拒绝→`replan`+「安全策略拦截」；缺输入→`wait_user`+「补充信息」；系统失败→`retry`+「稍后重试」。回归 4 例（denied/need_input/system/effect-risk）全绿；现有引擎测试同步更新（permanent→retry）。前端失败重试按钮如未按 retryability 渲染，可作为后续 UI 小项。

## Question

run `failed` 后，聊天列最后一条只有「已读取文件」工具卡 + 通用「这次操作未能完成。」；`retryability=never`、`recoveryCapabilities=[]`，用户不知是不允许改写还是系统坏了，也没有重试入口。

## 证据

- 真实链路：[durable-orchestrator-engine.ts:1722-1735](file:///C:/Users/Admin/Documents/求职/zhiyuan-job-assistant-recovered/src/lib/agent/runtime/durable-orchestrator-engine.ts#L1722) 把 permanent 错误统一压成 `retryability:"never"` + 通用摘要；且因 F28（判官原始判定不落库），后台都没有具体判定内容可投影。
- 更正：早前「ADR-0036 把状态提示改成 toast」的归因是错的（ADR-0036 实为 transcript-single-writer）。findings.md F17。

## 影响

失败不可解释、不可重试，用户对 Agent 失去信任。

## 建议 / 验收

失败时投影可读原因并区分「治理拒绝 vs 系统故障」，给重试入口；回归：permanent 失败可见具体原因与重试。
