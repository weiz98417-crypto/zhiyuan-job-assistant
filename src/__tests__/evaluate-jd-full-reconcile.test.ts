import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolAttemptRecord } from "@/lib/agent/runtime/governed-tool-attempt";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";

const db = vi.hoisted(() => ({ reports: [] as Record<string, unknown>[], jds: [] as Record<string, unknown>[] }));

vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({
    reports: {
      list: async () => db.reports,
      get: async (num: number) => db.reports.find((row) => row.report_num === num),
    },
    jds: {
      list: async () => db.jds,
      get: async (id: number) => db.jds.find((row) => row.id === id),
    },
  }),
}));

import { evaluateJDFull } from "@/lib/agent/tools/action/evaluate-jd-full";
import { bindToolResult } from "@/lib/agent/runtime/tool-result-binding";
import { jdSourceHash } from "@/lib/server/jd-evaluation-persistence";

const jdText = "大模型产品经理（知识管理方向） 杭州 25-40K 岗位职责：负责企业知识库产品规划与设计，围绕 RAG 优化产品体验；拆解客户业务场景，定义知识抽取、审核、更新流程与指标体系。";
const context = { principal: { userId: "user-1" } } as unknown as ToolExecutionContext;

function seedReport(overrides: Record<string, unknown> = {}) {
  return {
    report_num: 7,
    date: "2026-11-13",
    company: "某公司",
    role: "大模型产品经理",
    archetype: "AI产品",
    overall_score: 3.6,
    legitimacy: "",
    blocks_json: JSON.stringify({ a: { content: "评估正文", score: 4 } }),
    keywords_json: JSON.stringify(["RAG"]),
    source_hash: jdSourceHash(jdText),
    created_at: "2026-11-13T06:00:00Z",
    ...overrides,
  };
}

function seedJd(overrides: Record<string, unknown> = {}) {
  return { id: 3, company: "某公司", role: "大模型产品经理", source_type: "jd", body: jdText, keywords_json: "[]", report_id: 7, ...overrides };
}

beforeEach(() => {
  db.reports = [];
  db.jds = [];
});

describe("票36 F9 evaluate_jd_full 读回适配器", () => {
  it("中断后按 source_hash 读回报告并通过绑定校验（恢复而非失败）", async () => {
    db.reports = [seedReport()];
    db.jds = [seedJd()];
    const outcome = await evaluateJDFull.reconcile!({ jd_text: jdText }, context, null);
    expect(outcome.state).toBe("verified");
    expect(outcome.result?.data).toMatchObject({ reportNum: 7, jdId: 3, reportReadBackVerified: true, jdReadBackVerified: true, reconciled: true });

    const attempt = {
      id: "a1", runId: "r1", userId: "user-1", sequence: 1, toolName: "evaluate_jd_full",
      args: { jd_text: jdText }, argsHash: "h", idempotencyKey: "k", capability: null,
      status: "reconciling", effectState: "unknown", result: null, observation: null,
      workerId: "w", fencingToken: 1, createdAt: "", updatedAt: "",
    } as unknown as ToolAttemptRecord;
    const bound = await bindToolResult(outcome.result!, attempt);
    expect(bound.success).toBe(true);
  });

  it("对照：没有报告 → not_executed，可安全重跑", async () => {
    const outcome = await evaluateJDFull.reconcile!({ jd_text: jdText }, context, null);
    expect(outcome.state).toBe("not_executed");
  });

  it("对照：缺 JD 文本无法重建 source_hash → unknown", async () => {
    const outcome = await evaluateJDFull.reconcile!({ images: ["data:image/png;base64,x"] }, context, null);
    expect(outcome.state).toBe("unknown");
  });

  it("报告存在但 JD 正文对不上 → unknown（不谎报 verified）", async () => {
    db.reports = [seedReport()];
    db.jds = [seedJd({ body: `${jdText} 改动过` })];
    const outcome = await evaluateJDFull.reconcile!({ jd_text: jdText }, context, null);
    expect(outcome.state).toBe("unknown");
  });
});
