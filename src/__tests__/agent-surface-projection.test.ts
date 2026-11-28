import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@/types";
import {
  adaptLegacyAgentMessage,
  projectAgentMessages,
  projectToolResultForUser,
  sanitizeSafeReasoningSummary,
} from "@/lib/agent/surface-projection";
import { projectAssistantText } from "@/lib/agent/assistant-text-projection";

describe("agent user-safe surface projection", () => {
  it("preserves unscored status and actionable interview feedback", () => {
    const view = projectToolResultForUser({ toolName: "score_interview_answer", success: true,
      uiPayload: { type: "interview_score", scoringStatus: "unscored", suggestions: ["请补充你的实际行动"] } });
    expect(view.uiPayload).toMatchObject({ scoringStatus: "unscored", suggestions: ["请补充你的实际行动"] });
  });
  it("keeps the application row for an updated pipeline status card", () => {
    const view = projectToolResultForUser({
      toolName: "update_application_status",
      success: true,
      uiPayload: {
        type: "application_status_updated",
        readBackVerified: true,
        data: {
          id: 1,
          company: "云脉科技",
          role: "AI 产品经理",
          status: "responded",
          user_id: "owner-secret",
          report_path: "/evaluate/reports?report=1",
        },
        event: { id: 2, from_status: "applied", to_status: "responded" },
      },
    });
    expect(view.uiPayload).toMatchObject({
      type: "application_status_updated",
      data: { id: 1, company: "云脉科技", role: "AI 产品经理", status: "responded" },
    });
    expect(JSON.stringify(view.uiPayload)).not.toContain("owner-secret");
  });

  it("keeps interview and reminder details on the application card without leaking owner fields", () => {
    const view = projectToolResultForUser({
      toolName: "create_reminder",
      success: true,
      uiPayload: {
        type: "application_context",
        action: "create_reminder",
        readBackVerified: true,
        data: {
          id: 13,
          company: "合成公司",
          role: "运营支持专员",
          status: "interview",
          user_id: "owner-secret",
          interviews: [{ id: 7, round: 1, date: "2026-12-03T06:00:00.000Z", contact: "陈女士", location: "线上" }],
          reminders: [{ id: 8, title: "准备材料", dueAt: "2026-12-03T05:30:00.000Z", status: "pending" }],
        },
      },
    });
    expect(view.uiPayload).toMatchObject({
      action: "create_reminder",
      data: {
        interviews: [{ id: 7, round: 1, contact: "陈女士", location: "线上" }],
        reminders: [{ id: 8, title: "准备材料", dueAt: "2026-12-03T05:30:00.000Z", status: "pending" }],
      },
    });
    expect(JSON.stringify(view.uiPayload)).not.toContain("owner-secret");
  });

  it("keeps preview fields and follow-up plan on the safe application surface", () => {
    const view = projectToolResultForUser({
      toolName: "create_reminder",
      success: true,
      uiPayload: {
        type: "application_context", action: "preview_create_reminder", preview: true, readBackVerified: false,
        plan: "先确认链接，再确认结果和下一轮",
        data: { id: 13, dueAt: "2026-12-04T02:00:00.000Z", title: "确认首面链接、面试结果和下一轮安排" },
      },
    });
    expect(view.uiPayload).toMatchObject({
      action: "preview_create_reminder", preview: true, plan: "先确认链接，再确认结果和下一轮",
      data: { id: 13, dueAt: "2026-12-04T02:00:00.000Z", title: "确认首面链接、面试结果和下一轮安排" },
    });
  });

  it("keeps Offer decision version, conditions, and intent-only semantics on the safe surface", () => {
    const view = projectToolResultForUser({
      toolName: "record_offer_decision",
      success: true,
      uiPayload: {
        type: "offer_decision_recorded",
        decisionKey: "a".repeat(64),
        previewHash: "b".repeat(64),
        offerId: 2,
        applicationId: 2,
        company: "杭州澄川协作科技有限公司（虚构）",
        role: "业务流程产品助理",
        offerVersion: "v3",
        offerReportId: 6,
        applicationStatus: "interview",
        choice: "select",
        reason: "优先杭州和业务流程方向。",
        pendingConditions: ["社保基数", "加班补偿"],
        acceptedOffer: false,
        onboarded: false,
        externalContact: false,
        eventId: 20,
        readBackVerified: true,
        rawData: { secret: "must-not-leak" },
      },
    });
    expect(view.kind).toBe("card");
    expect(view.uiPayload).toMatchObject({
      type: "offer_decision_recorded",
      offerVersion: "v3",
      offerReportId: 6,
      applicationStatus: "interview",
      pendingConditions: ["社保基数", "加班补偿"],
      acceptedOffer: false,
      onboarded: false,
      externalContact: false,
      eventId: 20,
      readBackVerified: true,
    });
    expect(JSON.stringify(view.uiPayload)).not.toContain("must-not-leak");
  });

  it("keeps advisory flagged items on the approval gate card", () => {    const view = projectToolResultForUser({
      toolName: "apply_resume_edit_proposal",
      success: false,
      uiPayload: {
        type: "run_gate",
        runId: "run-1",
        status: "pending",
        request: {
          toolName: "apply_resume_edit_proposal",
          userVisibleName: "应用简历修改",
          args: { proposalId: "rep_1" },
          advisory: {
            advisoryReason: "编造判定：unsupported_claim",
            flaggedCount: 1,
            flagged: [{ item: "提升 30%", reason: "原文无此数字" }],
          },
        },
      },
    });
    expect(view.uiPayload).toMatchObject({
      type: "run_gate",
      request: {
        advisory: {
          advisoryReason: "编造判定：unsupported_claim",
          flaggedCount: 1,
          flagged: [{ item: "提升 30%", reason: "原文无此数字" }],
        },
      },
    });
  });
  it.each([["download_report_pdf", "report_blocks"], ["generate_interview_questions", "resume_document"],
    ["evaluate_jd_full", "recent_jd_context"]])("FIX-05 hides historical %s cards with the wrong %s artifact", (toolName, type) => {
    const view = projectToolResultForUser({ toolName, success: true, uiPayload: { type, content: "WRONG_SOURCE" } });
    expect(view.status).toBe("failed");
    expect(view.uiPayload).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain("WRONG_SOURCE");
  });
  it("hides internal skill text when a tool has no safe view", () => {
    const internal = "自我定位引导完成## 职业方向探索\n4 阶段引导框架已加载";
    const view = projectToolResultForUser({ toolName: "mine_profile", success: true });
    expect(view.kind).toBe("silent");
    expect(JSON.stringify(view)).not.toContain(internal);
  });

  it("keeps only registered structured payloads", () => {
    const view = projectToolResultForUser({
      toolName: "get_profile",
      success: true,
      uiPayload: {
        type: "profile_view_card",
        title: "画像摘要",
        internalPrompt: "system prompt must not pass",
        data: "raw secret",
      },
    });
    expect(view.kind).toBe("card");
    expect(view.uiPayload).toMatchObject({ type: "profile_view_card", title: "画像摘要" });
    expect(view.uiPayload).not.toHaveProperty("internalPrompt");
    expect(view.uiPayload).not.toHaveProperty("data");
  });

  it("preserves report block maps for the inline report card", () => {
    const view = projectToolResultForUser({
      toolName: "get_report_detail",
      success: true,
      uiPayload: {
        type: "report_blocks",
        reportNum: 17,
        blocks: {
          a: { content: "职位概览正文", score: 4 },
          g: { content: "职位合法性正文", score: 3 },
        },
        labels: { a: "A · 职位概览", g: "G · 职位合法性", internalNotes: "不可展示" },
      },
    });
    expect(view.uiPayload?.blocks).toMatchObject({
      a: { content: "职位概览正文", score: 4 },
      g: { content: "职位合法性正文", score: 3 },
    });
    expect(view.uiPayload?.labels).toMatchObject({ a: "A · 职位概览", g: "G · 职位合法性" });
    expect(view.uiPayload?.labels).not.toHaveProperty("internalNotes");
  });

  it("uses a field allowlist instead of passing innocuous-looking secrets", () => {
    const view = projectToolResultForUser({
      toolName: "get_profile",
      success: true,
      uiPayload: {
        type: "profile_view_card",
        title: "画像摘要",
        harmlessLookingField: "Bearer production-secret",
        nested: { note: "candidate private contact" },
      },
    });
    expect(view.kind).toBe("card");
    expect(view.uiPayload).toEqual({ type: "profile_view_card", title: "画像摘要" });
  });

  it("redacts credential-like nested strings under approved display fields", () => {
    const view = projectToolResultForUser({
      toolName: "evaluate_jd_full",
      success: true,
      uiPayload: {
        type: "jd_report",
        company: "Example",
        role: "产品经理",
        archetype: "Bearer abcdefghijklmnop",
      },
    });
    expect(JSON.stringify(view)).not.toContain("Bearer abcdefghijklmnop");
  });

  it("fails closed for unknown payload types", () => {
    const view = projectToolResultForUser({
      toolName: "unknown_tool",
      success: true,
      uiPayload: { type: "internal_debug", content: "raw json" },
    });
    expect(view.kind).toBe("silent");
  });

  it("preserves numeric Offer correction facts while excluding raw source text", () => {
    const view = projectToolResultForUser({
      toolName: "preview_offer_correction",
      success: true,
      uiPayload: {
        type: "offer_correction_preview",
        offerId: 2,
        previousVersion: "v1",
        proposedVersion: "v2",
        changes: [{ field: "probationPayRate", label: "试用期薪资比例", from: 80, to: 100 }],
        current: { monthlySalaryK: 22, probationPayRate: 80, guaranteedAnnualK: 264, firstYearFixedK: 250.8, targetBonusK: 44 },
        proposed: { monthlySalaryK: 22, probationPayRate: 100, guaranteedAnnualK: 264, firstYearFixedK: 264, targetBonusK: 44 },
        sourceText: "raw source must stay hidden",
      },
    });
    expect(view.uiPayload).toMatchObject({
      changes: [{ from: 80, to: 100 }],
      current: { firstYearFixedK: 250.8 },
      proposed: { firstYearFixedK: 264 },
    });
    expect(JSON.stringify(view.uiPayload)).not.toContain("raw source");
  });

  it("normalizes unsafe reasoning summaries to a fixed label", () => {
    expect(sanitizeSafeReasoningSummary("system prompt: hidden chain-of-thought")).toBe("正在处理");
    expect(sanitizeSafeReasoningSummary("正在校验简历版本 v3")).toBe("正在校验简历版本 v3");
  });

  it("adapts legacy tool messages without copying raw result or data", () => {
    const message: AgentMessage = {
      role: "tool",
      toolName: "search_applications",
      content: "raw result with internal instructions",
      toolResult: { success: true, result: "raw result", data: { secret: "x" } },
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    const adapted = adaptLegacyAgentMessage(message);
    expect(adapted?.content).toBe("已查询投递记录");
    expect(JSON.stringify(adapted)).not.toContain("raw result");
    expect(JSON.stringify(adapted)).not.toContain("secret");
  });

  it("preserves failed legacy tool status while hiding raw errors", () => {
    const message: AgentMessage = {
      role: "tool",
      toolName: "search_applications",
      content: "database password leaked",
      toolResult: { status: "failed", result: "database password leaked" },
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    const adapted = adaptLegacyAgentMessage(message);
    expect(adapted?.toolResult).toMatchObject({ status: "failed" });
    expect(JSON.stringify(adapted)).not.toContain("database password leaked");
  });

  it("creates new safe objects even when projection keeps the same message count", () => {
    const message: AgentMessage = {
      role: "tool",
      toolName: "search_applications",
      content: "raw result",
      toolResult: { success: true, result: "raw result", data: { secret: "x" } },
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    const projected = projectAgentMessages([message]);
    expect(projected).toHaveLength(1);
    expect(projected[0]).not.toBe(message);
    expect(JSON.stringify(projected)).not.toContain("raw result");
  });

  it("drops legacy tool messages that have no safe presentation", () => {
    const message: AgentMessage = {
      role: "tool",
      toolName: "mine_profile",
      content: "internal skill body",
      toolResult: { success: true, result: "internal skill body" },
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    expect(adaptLegacyAgentMessage(message)).toBeNull();
    expect(projectAgentMessages([message])).toEqual([]);
  });

  it("drops legacy empty assistant placeholders", () => {
    const message: AgentMessage = {
      role: "assistant",
      content: "   ",
      timestamp: "2026-01-01T00:00:00.000Z",
    };
    expect(projectAgentMessages([message])).toEqual([]);
  });

  it("removes pure DSML and reasoning protocol from historical assistant messages", () => {
    const raw = '<｜｜DSML｜｜tool_calls><invoke name="read_file"><parameter name="path">"resume.md"</parameter></invoke></｜｜DSML｜｜tool_calls>';
    expect(projectAssistantText(raw)).toMatchObject({ text: "", internalProtocolDetected: true });
    expect(projectAgentMessages([{
      role: "assistant",
      content: raw,
      timestamp: "2026-01-01T00:00:00.000Z",
    }])).toEqual([]);
  });

  it("keeps visible prose while removing embedded think and tool blocks", () => {
    const projected = projectAssistantText("结论先行。<think>内部推理与参数</think><tool_call>{\"name\":\"read_file\"}</tool_call>请查看附件。");
    expect(projected.text).toContain("结论先行。");
    expect(projected.text).toContain("请查看附件。");
    expect(projected.text).not.toContain("内部推理");
    expect(projected.text).not.toContain("read_file");
  });

  it("fails closed for truncated protocol and dummy credentials", () => {
    expect(projectAssistantText("<think>未闭合的内部推理").text).toBe("");
    expect(projectAssistantText("{\"name\":\"read_file\",\"arguments\":{\"path\":\"resume.md\"}}").text).toBe("");
    expect(projectAssistantText("Authorization: Bearer dummy-secret-123456789")).toMatchObject({
      text: "已隐藏内部内容",
      blockedSensitiveValue: true,
    });
  });

  it("preserves Markdown code and quoted XML/JSON that are not protocol output", () => {
    const answer = "示例：`<think>keep this inline</think>`\n```xml\n<tool_call>keep this code</tool_call>\n```\n引用：<note>普通正文</note>\nJSON：{\"name\":\"Alice\",\"role\":\"PM\"}";
    const projected = projectAssistantText(answer);
    expect(projected.text).toBe(answer);
  });

  it.each(['{"id":"call_1","name":"read_file","arguments":{"path":"FIX16_PRIVATE"}}', '{"type":"function","function_call":{"name":"read_file","arguments":{}}}',
    '{"id":"call_1","type":"function","function":{"name":"read_file","arguments":{"path":"FIX16_PRIVATE"}}}'])("hides tool JSON regardless of field order", (content) => {
    for (let length = 1; length <= content.length; length += 1) {
      expect(projectAssistantText(content.slice(0, length)).text).not.toContain("FIX16_PRIVATE");
    }
    expect(projectAssistantText(content).text).toBe("");
  });

  it.each(['    <think>ordinary indented code example</think>', '`line one\n<think>ordinary multiline code example</think>\nline three`'])("preserves CommonMark literal code", (content) => {
    expect(projectAssistantText(content).text).toBe(content);
  });

  it("keeps a safe tool card when the assistant protocol-only text is dropped", () => {
    const projected = projectAgentMessages([
      {
        role: "assistant",
        content: '<｜｜DSML｜｜tool_calls><invoke name="read_file"></invoke></｜｜DSML｜｜tool_calls>',
        timestamp: "2026-01-01T00:00:00.000Z",
      },
      {
        role: "tool",
        toolName: "read_file",
        content: "已读取文件",
        toolResult: { success: true, uiPayload: { type: "file_content", path: "resume.md", content: "正文" } },
        timestamp: "2026-01-01T00:00:01.000Z",
      },
    ]);
    expect(projected).toHaveLength(1);
    expect(projected[0]?.role).toBe("tool");
    expect(JSON.stringify(projected)).not.toContain("DSML");
  });

  it("filters protocol from approved tool display fields and preserves formatted source excerpts", () => {
    const view = projectToolResultForUser({ toolName: "read_file", success: true,
      uiPayload: { type: "file_content", path: "我的简历", content: "可见正文<think>FIX16_TOOL_PRIVATE</think>\n> <note>原文引用</note>" } });
    expect(view.uiPayload?.content).toBe("可见正文\n> <note>原文引用</note>");
    expect(JSON.stringify(view)).not.toContain("FIX16_TOOL_PRIVATE");
  });
});

describe("票21 F35：apply/rollback 结果字段须透传，否则回滚按钮永久禁用", () => {
  const appliedPayload = {
    type: "resume_edit_proposal_applied",
    proposal: { id: "rep_abc", status: "applied", sectionId: "skills", proposedContent: "## 技能\n\n- SQL（熟练）" },
    sectionId: "skills",
    baseVersion: "v1",
    baseHash: "fnv1a32:aaaa",
    appliedHash: "fnv1a32:bbbb",
    appliedVersion: "v2",
    previousContent: "## 技能\n\n- SQL",
    appliedContent: "## 技能\n\n- SQL（熟练）",
    readBackVerified: true,
    cvData: { activeVersion: "v2", versions: { v1: {}, v2: {} } },
  };

  it("保留 proposal.id 与内容字段——卡片据此启用回滚并显示正文", () => {
    const view = projectToolResultForUser({ toolName: "apply_resume_edit_proposal", success: true, uiPayload: appliedPayload });
    const payload = view.uiPayload as Record<string, unknown>;
    expect((payload.proposal as Record<string, unknown>).id).toBe("rep_abc");
    expect(payload.appliedContent).toBe("## 技能\n\n- SQL（熟练）");
    expect(payload.previousContent).toBe("## 技能\n\n- SQL");
    expect(payload.appliedVersion).toBe("v2");
    expect(payload.appliedHash).toBe("fnv1a32:bbbb");
  });

  it("rollback 的 restoredContent/rollbackHash 同样透传", () => {
    const view = projectToolResultForUser({
      toolName: "rollback_resume_edit_proposal", success: true,
      uiPayload: { type: "resume_edit_proposal_rolled_back", proposal: { id: "rep_abc", status: "rolled_back" }, restoredContent: "## 技能\n\n- SQL", rollbackHash: "fnv1a32:cccc" },
    });
    const payload = view.uiPayload as Record<string, unknown>;
    expect(payload.restoredContent).toBe("## 技能\n\n- SQL");
    expect(payload.rollbackHash).toBe("fnv1a32:cccc");
    expect((payload.proposal as Record<string, unknown>).id).toBe("rep_abc");
  });

  it("cvData 有意不透传——整份简历卡片不需要且体积大", () => {
    const view = projectToolResultForUser({ toolName: "apply_resume_edit_proposal", success: true, uiPayload: appliedPayload });
    expect(JSON.stringify(view)).not.toContain("cvData");
    expect(JSON.stringify(view)).not.toContain("activeVersion");
  });
});

describe("票22 F22：引导提问投影为 assistant 纯文本", () => {
  const timestamp = "2026-01-01T00:00:01.000Z";
  const guidanceTool = (prompt: string): AgentMessage => ({
    role: "tool", toolName: "mine_profile", content: "", itemId: "run:1:tool:mine_profile",
    toolResult: { success: true, data: { done: false, stage: 1, branch: "C", collected: { stage_0: "PRIVATE_ANSWER" }, prompt } },
    timestamp,
  });

  it("模型无文本时把引导提问投影成 assistant 纯文本，且不泄漏 stage/branch/collected", () => {
    const projected = projectAgentMessages([
      { role: "user", content: "帮我做自我定位", timestamp },
      guidanceTool("你现在更接近哪种情况？A 找工作 B 没方向 C 应届 D 纠结"),
    ]);
    const assistant = projected.find((message) => message.role === "assistant");
    expect(assistant?.content).toBe("你现在更接近哪种情况？A 找工作 B 没方向 C 应届 D 纠结");
    const json = JSON.stringify(projected);
    expect(json).not.toContain("PRIVATE_ANSWER");
    expect(json).not.toContain("branch");
    expect(json).not.toContain("stage");
  });

  it("模型已输出实质文本时不重复投影引导提问", () => {
    const projected = projectAgentMessages([
      { role: "user", content: "帮我做自我定位", timestamp },
      { role: "assistant", content: "好，我们从第一阶段开始。", timestamp },
      guidanceTool("你现在更接近哪种情况？"),
    ]);
    expect(projected.filter((message) => message.role === "assistant").map((message) => message.content))
      .toEqual(["好，我们从第一阶段开始。"]);
  });

  it("generic completion 视为非实质：丢弃噪声并投影引导提问", () => {
    const projected = projectAgentMessages([
      { role: "user", content: "帮我做自我定位", timestamp },
      { role: "assistant", content: "操作完成", timestamp },
      guidanceTool("你现在更接近哪种情况？"),
    ]);
    expect(projected.filter((message) => message.role === "assistant").map((message) => message.content))
      .toEqual(["你现在更接近哪种情况？"]);
  });

  it("done=true 的完成结果不投影为指导提问（保持 silent，控制组）", () => {
    const projected = projectAgentMessages([
      { role: "user", content: "确认保存", timestamp },
      { role: "tool", toolName: "mine_profile", content: "", toolResult: { success: true, data: { done: true, readBackVerified: true } }, timestamp },
    ]);
    expect(projected.some((message) => message.role === "assistant")).toBe(false);
  });
});
