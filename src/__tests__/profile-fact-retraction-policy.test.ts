import { describe, expect, it } from "vitest";
import { deriveIntentConstraints } from "@/lib/agent/intent-constraints";
import {
  permitsProfileFactRetraction,
  permitsProfileSignalCapture,
  resolveProfileSignalCapturePolicy,
} from "@/lib/agent/profile-signal-capture-policy";
import { hasProfileRetractIntent, hasProfileWriteIntent } from "@/lib/agent/write-intent";
import { detectExplicitWriteCommand } from "@/lib/agent/write-command";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { resolveTaskOperation } from "@/lib/agent/task-operation";

// LF-13 原句：撤回长期事实 + 其余内容仅会话使用必须能同时成立。
const LF13_RETRACT = "撤回 B：把技能明细、两段经历、双 11 成就和兴趣从长期画像里移除，只保留目标方向和底线；这些内容只用于本次会话。";
const LF13_CONFIRM = "撤回 B。";

describe("profile fact retraction intent", () => {
  it("keeps the session-only write ban for new facts but exempts retraction", () => {
    const constraints = deriveIntentConstraints(LF13_RETRACT);
    expect(constraints.writePolicy).toBe("forbidden");
    expect(constraints.profileRetractAllowed).toBe(true);
  });

  it("detects retraction of already-saved long-term facts", () => {
    expect(hasProfileRetractIntent(LF13_RETRACT)).toBe(true);
    expect(hasProfileRetractIntent("把已保存的技能和经历从长期画像里删掉。")).toBe(true);
    expect(hasProfileRetractIntent("撤回长期画像里不需要的事实。")).toBe(true);
  });

  it("does not treat a write prohibition or a session-only statement as retraction", () => {
    expect(hasProfileRetractIntent("不要再写进画像。")).toBe(false);
    expect(hasProfileRetractIntent("这些内容只用于本次会话。")).toBe(false);
    expect(hasProfileRetractIntent("不要删除长期画像里的内容。")).toBe(false);
    expect(hasProfileRetractIntent("只讨论，先不要保存。")).toBe(false);
  });

  it("permits retraction while still refusing normal capture", () => {
    expect(permitsProfileFactRetraction(LF13_RETRACT)).toBe(true);
    expect(permitsProfileSignalCapture(LF13_RETRACT)).toBe(false);
    expect(resolveProfileSignalCapturePolicy(LF13_RETRACT).allowedWriteDomains).toEqual(["profile_retract"]);
  });

  it("accepts a short confirmation after the retraction request", () => {
    expect(permitsProfileFactRetraction(LF13_CONFIRM, [LF13_RETRACT])).toBe(true);
    expect(permitsProfileFactRetraction(LF13_CONFIRM, ["只讨论，先不要保存。"])).toBe(false);
  });

  it("does not misclassify reading/applying existing baseline as profile write command", () => {
    const lf26 = "请严格按我的底线逐条分析以下候选岗位原文：1）杭州星河消费品｜16-20K｜全职｜双休；2）杭州云桥人力｜12-15K｜大小周｜外包派遣。";
    expect(hasProfileWriteIntent(lf26)).toBe(false);
    expect(detectExplicitWriteCommand(lf26)).toBeNull();
    expect(hasProfileWriteIntent("先补充底线：只在杭州，薪资底线 14K 月薪税前，必须全职")).toBe(true);
  });
});

describe("profile fact retraction governance", () => {
  const constraints = deriveIntentConstraints(LF13_RETRACT);
  const contract = createAgentTaskContract({
    taskType: "profile_update",
    target: LF13_RETRACT,
    operationPlan: resolveTaskOperation("profile_update", LF13_RETRACT, constraints),
    routing: { intentConstraints: constraints },
  });

  it("keeps the run writable for the retraction tool instead of downgrading to a read-only operation", () => {
    expect(contract.writeScope).toContain("profile");
  });

  it("allows save_profile_facts for retraction but not for new profile facts", () => {
    expect(evaluateToolGovernance({
      toolName: "save_profile_facts",
      params: { scope: "profile", retractKinds: ["skill", "experience"] },
      taskContract: contract,
    })).toMatchObject({ allowed: true });
    expect(evaluateToolGovernance({
      toolName: "save_profile_facts",
      params: { scope: "profile", facts: [{ kind: "skill", key: "skill:python", sourceQuote: "我会 Python" }] },
      taskContract: contract,
    })).toMatchObject({ allowed: false });
  });
});
