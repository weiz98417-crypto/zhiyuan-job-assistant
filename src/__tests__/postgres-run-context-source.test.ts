import { describe, expect, it, vi } from "vitest";
import { PostgresRunContextSource } from "@/lib/agent/runtime/postgres-run-context-source";

describe("Postgres Run Context source", () => {
  it("loads verified attempt summaries, gates, evidence summaries, and fact references", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM agent_tool_attempts")) {
        if (sql.includes("status <> 'succeeded'")) {
          return { rows: [{
            tool_name: "apply_resume_edit_proposal",
            status: "reconciling",
            effect_state: "unknown",
            error_json: {
              observation: {
                userSafeSummary: "工具执行结果尚未确认，需要先对账",
              },
              secret: "must not enter context",
            },
          }] };
        }
        return { rows: [{
          id: "attempt-1",
          tool_name: "read_file",
          args_hash: "args-hash",
          effect_state: "verified",
          result_json: {
            success: true,
            llmSummary: "已读取简历版本 v3",
            data: { fullResume: "候选人姓名：张三" },
          },
          updated_at: new Date("2026-08-24T10:00:00.000Z"),
        }] };
      }
      if (sql.includes("FROM agent_run_gates")) {
        return { rows: [{
          id: "gate-1",
          tool_name: "save_resume_section",
          status: "approved",
          scope_hash: "scope-1",
          request_json: { toolName: "save_resume_section", args: { section: "summary" } },
          resolved_at: new Date("2026-08-24T10:01:00.000Z"),
        }] };
      }
      if (sql.includes("FROM agent_run_events")) {
        return { rows: [
          { event_type: "run.model_output_complete", payload_json: { summary: "已完成上一轮回答" } },
          { event_type: "run.model_output_interrupted", payload_json: { charCount: 23 } },
        ] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const source = new PostgresRunContextSource(async (callback) => callback({ query } as never));

    const material = await source.load({ userId: "user-1" }, "run-1");

    expect(material).toEqual({
      completedToolFacts: [{ toolName: "read_file", summary: "已读取简历版本 v3", sourceRef: {
        type: "tool_attempt", id: "attempt-1", version: "verified", hash: "args-hash" } }],
      recoveryObservations: [{
        toolName: "apply_resume_edit_proposal",
        summary: "工具尝试状态为 reconciling/unknown：工具执行结果尚未确认，需要先对账",
      }],
      evidence: [
        { type: "model.output_complete", content: "已完成上一轮回答" },
        { type: "model.output_interrupted", content: "charCount=23" },
      ],
      gates: [{
        gateId: "gate-1",
        toolName: "save_resume_section",
        status: "approved",
        scopeHash: "scope-1",
        request: { toolName: "save_resume_section", args: { section: "summary" } },
        resolvedAt: "2026-08-24T10:01:00.000Z",
      }],
      factRefs: [{
        type: "tool_attempt",
        id: "attempt-1",
        version: "verified",
        hash: "args-hash",
      }],
    });
    expect(JSON.stringify(material)).not.toContain("张三");
    expect(JSON.stringify(material)).not.toContain("must not enter context");
  });

  it("retains complete saved Offer report facts across durable context reloads", async () => {
    const sentinel = "公积金比例未知；签字费无承诺；目标奖金仅为非保证假设。";
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM agent_tool_attempts")) {
        return { rows: sql.includes("status <> 'succeeded'") ? [] : [{
          id: "attempt-offer-3",
          tool_name: "read_offer_report",
          args_hash: "offer-args-hash",
          effect_state: "verified",
          result_json: {
            success: true,
            llmSummary: "已读取 Offer 报告 #3。",
            rawData: { id: 3, offerId: 2, modules: [{ id: "compensation", content: sentinel }] },
          },
          updated_at: new Date("2026-11-25T14:13:23.000Z"),
        }] };
      }
      if (sql.includes("FROM agent_run_gates") || sql.includes("FROM agent_run_events")) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    });
    const source = new PostgresRunContextSource(async (callback) => callback({ query } as never));

    const material = await source.load({ userId: "user-1" }, "run-offer-3");

    expect(material.completedToolFacts).toHaveLength(1);
    expect(material.completedToolFacts[0].summary).toContain(sentinel);
    expect(material.completedToolFacts[0].summary).toContain('"offerId":2');
  });

  it("keeps Gate recovery metadata available without widening restricted tool facts or evidence", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM agent_tool_attempts")) {
        if (sql.includes("status <> 'succeeded'") || sql.includes("contextReadScope")) return { rows: [] };
        return { rows: [{
          id: "attempt-private",
          tool_name: "read_file",
          args_hash: "private-args",
          effect_state: "verified",
          result_json: { success: true, llmSummary: "PRIVATE_TOOL_SENTINEL" },
        }] };
      }
      if (sql.includes("FROM agent_run_gates")) {
        return { rows: [{
          id: "gate-approved",
          tool_name: "record_offer_decision",
          status: "approved",
          scope_hash: "approved-scope",
          request_json: { toolName: "record_offer_decision", args: { offerId: 2, confirmed: true } },
          resolved_at: new Date("2026-11-26T08:46:16.000Z"),
        }] };
      }
      if (sql.includes("FROM agent_run_events")) {
        return { rows: [{ event_type: "run.model_output_complete", payload_json: { summary: "PRIVATE_EVIDENCE_SENTINEL" } }] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });
    const source = new PostgresRunContextSource(async (callback) => callback({ query } as never));

    const material = await source.load({ userId: "user-1" }, "run-restricted", {
      version: "context-read/v1",
      allowedSources: ["application", "offer_report"],
    });

    expect(material).toMatchObject({
      scopedFacts: true,
      completedToolFacts: [],
      recoveryObservations: [],
      evidence: [],
      factRefs: [],
      gates: [{
        gateId: "gate-approved",
        toolName: "record_offer_decision",
        status: "approved",
        scopeHash: "approved-scope",
        request: { toolName: "record_offer_decision", args: { offerId: 2, confirmed: true } },
      }],
    });
    expect(JSON.stringify(material)).not.toContain("PRIVATE_TOOL_SENTINEL");
    expect(JSON.stringify(material)).not.toContain("PRIVATE_EVIDENCE_SENTINEL");
  });
});
