import { describe, expect, it } from "vitest";
import {
  createAgentTaskContract,
  inferCompletedCriteriaFromToolResult,
  resolveTaskContractRunOutcome,
} from "@/lib/agent/task-contract";
import { buildRequiredResumeReadToolCall } from "@/lib/agent/loop/server-runner";
import { isActiveRunCancelIntent, isExplicitGuidedTaskCancel } from "@/lib/agent/guided-session-state";

describe("Resume import counts as a verified resume write", () => {
  it("satisfies every resume_edit criterion from the persisted entity + read-back", () => {
    const contract = createAgentTaskContract({ taskType: "resume_edit", target: "导入我的简历" });
    const completed = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "import_resume",
      toolSuccess: true,
      data: {
        sections: { summary: "五年产品经理经验", experience: "负责求职助手产品" },
        integrity: { status: "valid" },
        persisted: { versionId: "version-1", status: "active", readBackVerified: true },
      },
    });

    expect(completed).toEqual(expect.arrayContaining(contract.successCriteria));
    const outcome = resolveTaskContractRunOutcome(contract, completed, {
      hasAssistantResponse: true,
      hasUserVisibleArtifact: true,
    });
    expect(outcome.status).toBe("succeeded");
  });

  it("does not credit an import without a read-back", () => {
    const contract = createAgentTaskContract({ taskType: "resume_edit", target: "导入我的简历" });
    const completed = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "import_resume",
      toolSuccess: true,
      data: { persisted: { versionId: "version-1", status: "active" } },
    });

    expect(completed).not.toContain("version snapshot created");
  });
});

describe("Resume query reads the saved active version", () => {
  const contract = createAgentTaskContract({ taskType: "resume_query", target: "看看我现在的简历" });

  it("forces a read_file of the current resume when the model skipped tools", () => {
    const call = buildRequiredResumeReadToolCall({
      contract,
      successfulTools: new Set(),
      allowedTools: ["read_file", "get_profile"],
    });

    expect(call?.name).toBe("read_file");
    expect(JSON.parse(call!.arguments)).toMatchObject({ path: "我的简历" });
  });

  it("does not force a second read after the resume was read", () => {
    expect(buildRequiredResumeReadToolCall({
      contract,
      successfulTools: new Set(["read_file"]),
      allowedTools: ["read_file"],
    })).toBeNull();
  });

  it("leaves non-query tasks alone", () => {
    const diagnosis = createAgentTaskContract({ taskType: "resume_diagnosis", target: "诊断这份简历" });
    expect(buildRequiredResumeReadToolCall({
      contract: diagnosis,
      successfulTools: new Set(),
      allowedTools: ["read_file"],
    })).toBeNull();
  });
});

describe("Guided session cancel is explicit", () => {
  it.each(["取消", "不做了", "退出自我定位", "结束当前流程"])("recognizes %s", (text) => {
    expect(isExplicitGuidedTaskCancel(text)).toBe(true);
  });

  it("does not treat an ordinary answer as exit", () => {
    expect(isExplicitGuidedTaskCancel("我做过三年产品运营")).toBe(false);
  });

  it("cancels an active run for a short stop phrase but not a domain command", () => {
    expect(isActiveRunCancelIntent("取消")).toBe(true);
    expect(isActiveRunCancelIntent("不做了")).toBe(true);
    expect(isActiveRunCancelIntent("取消这个投递")).toBe(false);
    expect(isActiveRunCancelIntent("取消面试提醒")).toBe(false);
  });
});
