import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({ admitMemory: vi.fn() }));
vi.mock("@/lib/memory/admission", () => ({ admitMemory: boundaries.admitMemory }));
vi.mock("@/lib/postgres", () => ({ getDatabaseDriver: () => "postgres", isPostgresConfigured: () => true }));
vi.mock("@/lib/memory/erasure", () => ({ memoryContentHash: () => "hash-fixture" }));

import { rememberFact } from "@/lib/agent/tools/action/remember-fact";
import { getActionToolRisk } from "@/lib/agent/tools/action-tool-risk";
import { getToolGovernance, listToolNamesForTask, evaluateToolGovernance } from "@/lib/agent/tool-governance";
import { profileAgent } from "@/lib/agent/registry/agents/profile-agent";
import { buildContractForTask } from "@/lib/agent/run-admission";
import { inferAgentTaskType } from "@/lib/agent/task-routing";

const context = { principal: { userId: "user-1" }, runId: "run-1", conversationId: 9, allowlist: ["remember_fact"] };

describe("票22 F23 remember_fact 工具", () => {
  beforeEach(() => vi.clearAllMocks());

  it("把『请记住』事实写成 remember_request 候选，不启动挖掘", async () => {
    boundaries.admitMemory.mockResolvedValue({ outcome: "candidate", reason: "explicit_request_requires_exact_fact_confirmation", candidate: { id: 7 } });
    const result = await rememberFact.handler({
      facts: [{ subject: "用户", predicate: "expected_salary", canonicalText: "期望薪资下限25K" }],
      quote: "请记住：我期望薪资下限是25K",
    }, context);
    expect(result.success).toBe(true);
    expect(boundaries.admitMemory).toHaveBeenCalledOnce();
    expect(boundaries.admitMemory).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1", kind: "remember_request", sourceType: "user_explicit_memory",
      evidence: expect.objectContaining({ quote: "请记住：我期望薪资下限是25K" }),
    }));
    expect((result.data as { results: unknown[] }).results[0]).toMatchObject({ outcome: "candidate", candidateId: 7 });
    expect(String(result.llmSummary)).toContain("待确认记忆候选");
  });

  it("多事实逐条写入候选", async () => {
    boundaries.admitMemory
      .mockResolvedValueOnce({ outcome: "candidate", candidate: { id: 1 } })
      .mockResolvedValueOnce({ outcome: "candidate", candidate: { id: 2 } });
    const result = await rememberFact.handler({
      facts: [
        { subject: "用户", predicate: "job_location", canonicalText: "只考虑杭州" },
        { subject: "用户", predicate: "excluded_work", canonicalText: "不接受外包岗位" },
      ],
      quote: "请记住：只考虑杭州，不接受外包岗位",
    }, context);
    expect(boundaries.admitMemory).toHaveBeenCalledTimes(2);
    expect((result.data as { results: unknown[] }).results).toHaveLength(2);
  });

  it("缺少事实或原文需要用户补充", async () => {
    const result = await rememberFact.handler({ facts: [] }, context);
    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input", recoverable: true });
    expect(boundaries.admitMemory).not.toHaveBeenCalled();
  });

  it("没有 Worker 执行上下文时拒绝", async () => {
    const result = await rememberFact.handler({ facts: [{ subject: "用户", predicate: "p", canonicalText: "c" }], quote: "q" });
    expect(result).toMatchObject({ success: false, errorCategory: "policy_denied", recoverable: false });
    expect(boundaries.admitMemory).not.toHaveBeenCalled();
  });

  it("已注册且治理/风险声明齐全，profile_update 可用、profile agent 持有", () => {
    expect(listToolNamesForTask("profile_update")).toContain("remember_fact");
    expect(getToolGovernance("remember_fact")).toMatchObject({ writeDomain: "memory_candidate", effect: "write" });
    expect(getActionToolRisk("remember_fact")?.targets).toContain("memory");
    expect(profileAgent.toolNames).toContain("remember_fact");
  });

  it("profile_update 契约下治理放行 remember_fact", () => {
    const contract = buildContractForTask("profile_update", "请记住：我期望薪资下限25K");
    expect(evaluateToolGovernance({ toolName: "remember_fact", params: {}, taskContract: contract }).allowed).toBe(true);
  });

  it("profile 对话里的显式『请记住』路由到 profile_update（而非 general_chat）", () => {
    expect(inferAgentTaskType({ agentId: "profile", content: "请记住我喜欢做数据分析" })).toBe("profile_update");
  });
});
