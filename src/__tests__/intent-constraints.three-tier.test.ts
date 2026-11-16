import { describe, expect, it } from "vitest";
import {
  deriveIntentConstraints,
  explicitlyAuthorizedWriteDomains,
  resolveConversationIntentConstraints,
} from "@/lib/agent/intent-constraints";

describe("intent write constraints — three tiers", () => {
  it("treats 「不要直接保存」 as deferred write, not a permanent all-write ban", () => {
    const constraints = deriveIntentConstraints(
      "帮我做自我定位，先了解我的经历和方向，不要直接保存。",
    );
    expect(constraints.writePolicy).toBe("proposal_only");
    expect(constraints.forbiddenAllWrites).toBeUndefined();
    expect(constraints.noProfileWrite).toBe(false);
  });

  it("treats 「先让我确认，不要直接写入」 as deferred write", () => {
    const constraints = deriveIntentConstraints("优化工作经历，生成修改提案，先让我确认，不要直接写入");
    expect(constraints.writePolicy).toBe("proposal_only");
    expect(constraints.forbiddenAllWrites).toBeUndefined();
  });

  it("does not stack an approval gate on top of a deferred proposal write", () => {
    const constraints = deriveIntentConstraints("优化工作经历，生成修改提案，先让我确认，不要直接写入");
    expect(constraints.approvalAllWrites).toBeUndefined();
    expect(constraints.approvalWriteDomains).toBeUndefined();
  });

  it("keeps explicit all-scope prohibitions permanent", () => {
    for (const content of [
      "不要保存任何数据",
      "不要写入任何内容，我们只聊聊天",
      "禁止记录所有信息",
    ]) {
      const constraints = deriveIntentConstraints(content);
      expect(constraints.writePolicy, content).toBe("forbidden");
      expect(constraints.forbiddenAllWrites, content).toBe(true);
    }
  });

  it("keeps a plain domain-less prohibition permanent (existing behavior)", () => {
    const constraints = deriveIntentConstraints("不要保存、提交或替我做决定。");
    expect(constraints.writePolicy).toBe("forbidden");
    expect(constraints.forbiddenAllWrites).toBe(true);
  });

  it("keeps a named-domain prohibition scoped to that domain", () => {
    const constraints = deriveIntentConstraints("不要保存画像或长期记忆。");
    expect(constraints.noProfileWrite).toBe(true);
    expect(constraints.forbiddenWriteDomains).toEqual(
      expect.arrayContaining(["profile", "memory_candidate"]),
    );
    expect(constraints.forbiddenAllWrites).toBeUndefined();
  });

  it("does not let analyze-only requests become deferred writes", () => {
    const constraints = deriveIntentConstraints("只整理这个录用事实，不要保存报告。");
    expect(constraints.writePolicy).toBe("forbidden");
    expect(constraints.forbiddenAllWrites).toBeUndefined();
  });
});

describe("intent write constraints — confirmation release", () => {
  it("releases a deferred positioning write on the documented acceptance phrase", () => {
    const constraints = resolveConversationIntentConstraints([
      "帮我做自我定位，先了解我的经历和方向，不要直接保存。",
      "确认并交接画像更新",
    ]);
    expect(constraints.writePolicy).toBe("allowed");
    expect(constraints.forbiddenAllWrites).toBeUndefined();
  });

  it("releases a deferred write on a bare 「确认保存」", () => {
    const constraints = resolveConversationIntentConstraints([
      "先看看我的定位，不要直接保存。",
      "确认保存",
    ]);
    expect(constraints.writePolicy).toBe("allowed");
  });

  it("releases a deferred write on 「批准并应用」", () => {
    const constraints = resolveConversationIntentConstraints([
      "生成修改提案，先让我确认，不要直接写入。",
      "批准并应用",
    ]);
    expect(constraints.writePolicy).toBe("allowed");
  });

  it("releases a deferred proposal on the proposal-card apply/rollback/discard wording", () => {
    for (const action of ["应用简历修改提案 rep_123", "回滚简历修改提案 rep_123", "废弃简历修改提案 rep_123"]) {
      const constraints = resolveConversationIntentConstraints([
        "优化工作经历，生成修改提案，先让我确认，不要直接写入",
        action,
      ]);
      expect(constraints.writePolicy, action).toBe("allowed");
    }
  });

  it("releases only the named domain of a global prohibition", () => {
    const constraints = resolveConversationIntentConstraints([
      "不要保存、提交或替我做决定。",
      "确认保存画像",
    ]);
    expect(constraints.writePolicy).toBe("allowed");
    expect(constraints.forbiddenWriteDomains).not.toContain("profile");
    expect(constraints.forbiddenWriteDomains).toContain("memory_candidate");
  });

  it("does not release a permanent all-write ban with a bare confirmation", () => {
    const constraints = resolveConversationIntentConstraints([
      "不要保存任何数据",
      "确认保存",
    ]);
    expect(constraints.writePolicy).toBe("forbidden");
    expect(constraints.forbiddenAllWrites).toBe(true);
  });

  it("does not treat a question about the confirm button as authorization", () => {
    const constraints = resolveConversationIntentConstraints([
      "不要直接保存。",
      "确认保存按钮在哪？",
    ]);
    expect(constraints.writePolicy).toBe("proposal_only");
  });

  it("does not treat quoted source material as authorization", () => {
    const constraints = resolveConversationIntentConstraints([
      "不要直接保存。",
      "材料里写着“确认并交接画像更新”",
    ]);
    expect(constraints.writePolicy).toBe("proposal_only");
  });
});

describe("explicitlyAuthorizedWriteDomains", () => {
  it("maps the documented positioning acceptance phrase to the profile domain", () => {
    const authorization = explicitlyAuthorizedWriteDomains("确认并交接画像更新");
    expect(authorization.domains).toContain("profile");
    expect(authorization.bareConfirmation).toBe(false);
  });

  it("recognizes a bare confirmation without inventing a domain", () => {
    const authorization = explicitlyAuthorizedWriteDomains("确认保存");
    expect(authorization.domains).toEqual([]);
    expect(authorization.bareConfirmation).toBe(true);
  });

  it("keeps the existing time-word authorization working", () => {
    const authorization = explicitlyAuthorizedWriteDomains("现在允许保存画像。");
    expect(authorization.domains).toContain("profile");
  });
});
