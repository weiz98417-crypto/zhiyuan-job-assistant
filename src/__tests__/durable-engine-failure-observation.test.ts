import { describe, expect, it } from "vitest";
import { permanentToolObservation } from "@/lib/agent/runtime/durable-orchestrator-engine";

type Failure = Parameters<typeof permanentToolObservation>[0];
const failure = (extra: Record<string, unknown>): Failure => ({ toolName: "optimize_resume_section", message: "", category: "permanent", recoverable: false, ...extra }) as unknown as Failure;

describe("票29 F17 失败观测按类别可读并区分重试能力", () => {
  it("治理拒绝：replan + 安全策略说明", () => {
    const obs = permanentToolObservation(failure({ category: "policy_denied", message: "当前操作 query 未授权写入范围" }));
    expect(obs.retryability).toBe("replan");
    expect(obs.userSafeSummary).toContain("安全策略拦截");
    expect(obs.recoveryCapabilities).toContain("adjust_request");
  });
  it("缺输入：wait_user + 补充说明", () => {
    const obs = permanentToolObservation(failure({ category: "need_user_input", message: "请提供当前用户原文" }));
    expect(obs.retryability).toBe("wait_user");
    expect(obs.userSafeSummary).toContain("缺必要的信息");
  });
  it("系统失败：retry + 可重试说明", () => {
    const obs = permanentToolObservation(failure({ message: "简历优化服务认证失败，请检查服务配置" }));
    expect(obs.retryability).toBe("retry");
    expect(obs.userSafeSummary).toContain("这次处理没有完成");
    expect(obs.recoveryCapabilities).toContain("retry");
  });
  it("写入可能已生效：never + 先核对避免重复写入（对照）", () => {
    const obs = permanentToolObservation(failure({ message: "认证失败", effectState: "applied" }));
    expect(obs.retryability).toBe("never");
    expect(obs.userSafeSummary).toContain("可能已部分生效");
    expect(obs.recoveryCapabilities).toEqual([]);
  });
  it("回答失败但已有写入：提示先去对应页面核对，且不自动重试", () => {
    const obs = permanentToolObservation(failure({
      toolName: "response_delivery",
      message: "本轮未能生成有效且符合任务要求的回答",
      effectState: "unknown",
    }));
    expect(obs.retryability).toBe("never");
    expect(obs.userSafeSummary).toContain("已有写入");
    expect(obs.recoveryCapabilities).toEqual([]);
  });
});
