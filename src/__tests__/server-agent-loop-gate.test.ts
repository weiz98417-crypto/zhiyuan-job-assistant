import { afterEach, describe, expect, it, vi } from "vitest";

const { executeGovernedRuntimeTool } = vi.hoisted(() => ({
  executeGovernedRuntimeTool: vi.fn(),
}));

vi.mock("@/lib/agent/runtime/governed-tool-runtime", () => ({ executeGovernedRuntimeTool }));

import { agentLoopServer } from "@/lib/agent/loop/server-runner";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { admitAgentRun } from "@/lib/agent/run-admission";

afterEach(() => {
  executeGovernedRuntimeTool.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("durable server Agent Loop gates", () => {
  it.each(["prose", "native_tool"])("never executes a truncated tool call from a token-limited %s response", async (kind) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    executeGovernedRuntimeTool.mockResolvedValue({ runDirective: "wait_user", attempt: { result: { success: true, data: {} } } });
    const delta = kind === "native_tool"
      ? { tool_calls: [{ index: 0, id: "truncated-native-call", function: { name: "get_profile", arguments: "{}" } }] }
      : { content: "你的经历支持流程产品，但下一步还需要" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    })));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Answer safely.", messages: [{ role: "user", content: "分析下一步" }], tools: [],
      executionContext: { principal: { userId: "truncated-owner" }, runId: "truncated-run", workerId: "truncated-worker", fencingToken: 1,
        allowlist: ["get_profile"] } })) events.push(event);
    expect(executeGovernedRuntimeTool).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "tool_call")).toBe(false);
    if (kind === "prose") {
      // finish_reason=length keeps the partial answer (ticket 05); truncation status is wired in ticket 10/11.
      expect(events.some((event) => event.type === "text")).toBe(true);
    } else {
      // A truncated tool call with no prose yields no valid answer → error, no text.
      expect(events.some((event) => event.type === "error")).toBe(true);
      expect(events.some((event) => event.type === "text")).toBe(false);
    }
  });

  it("publishes a complete response with the provider stop reason", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const content = "可以先核对实际岗位职责，再确定下一步。";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    })));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Answer safely.", messages: [{ role: "user", content: "分析下一步" }], tools: [] })) events.push(event);
    expect(events.filter((event) => event.type === "text").map((event) => event.content).join("")).toBe(content);
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(events.some((event) => event.type === "done")).toBe(true);
  });

  it("FIX-16 executes a complete JSON tool_call wrapper", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    executeGovernedRuntimeTool.mockResolvedValue({ runDirective: "continue", attempt: { result: { success: true, llmSummary: "saved resume evidence", data: {} } } });
    const replies = ['<tool_call>{"id":"json-call","name":"read_file","arguments":{"path":"我的简历"}}</tool_call>', "已读取简历。"];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: replies.shift() } }] })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Read then answer", messages: [{ role: "user", content: "读取我的简历" }],
      executionContext: { principal: { userId: "fix16-owner" }, runId: "fix16-json", workerId: "worker", fencingToken: 1, allowlist: ["read_file"] } })) events.push(event);
    expect(executeGovernedRuntimeTool).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === "text").map((event) => event.content).join("")).toBe("已读取简历。");
  });
  it.each(["", "｜DSML｜", "｜｜DSML｜｜"])("FIX-16 executes a complete %s tool protocol and consumes its result", async (prefix) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({ runDirective: "continue", attempt: { id: "fix16-read",
      result: { success: true, data: { content: "FIX16_SAVED_RESUME" }, llmSummary: "FIX16_SAVED_RESUME",
        uiPayload: { type: "file_content", path: "我的简历", content: "FIX16_SAVED_RESUME" } } } });
    const protocol = `<${prefix}tool_calls><${prefix}invoke name="read_file"><${prefix}parameter name="path">"我的简历"</${prefix}parameter></${prefix}invoke></${prefix}tool_calls>`;
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body || "{}")));
      const text = requests.length === 1 ? protocol : "简历中已记录 FIX16_SAVED_RESUME。";
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Read the saved resume, then answer.",
      messages: [{ role: "user", content: "读取当前简历后回答" }],
      tools: [{ type: "function", function: { name: "read_file" } }],
      executionContext: { principal: { userId: "fix16-owner" }, runId: "fix16-loop", workerId: "fix16-worker", fencingToken: 1,
        allowlist: ["read_file"] } })) events.push(event);
    expect(executeGovernedRuntimeTool).toHaveBeenCalledOnce();
    expect(executeGovernedRuntimeTool).toHaveBeenCalledWith(expect.objectContaining({ toolName: "read_file", args: { path: "我的简历" } }));
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain("FIX16_SAVED_RESUME");
    const answer = events.filter((event) => event.type === "text").map((event) => event.content).join("");
    expect(answer).toBe("简历中已记录 FIX16_SAVED_RESUME。");
    expect(answer).not.toContain("tool_calls");
    expect(events.some((event) => event.type === "tool_result" && event.success)).toBe(true);
  });

  it.each([
    '<tool_call>{"name":"read_file","arguments":{"path":"我的简历"}}</tool_call><tool_call>INVALID</tool_call>',
    '<｜DSML｜tool_calls><｜DSML｜invoke name="read_file"><｜DSML｜parameter name="path">FIX16_PRIVATE',
    '<tool_calls><invoke name="read_file"><parameter name="path">FIX16_PRIVATE</invoke></tool_calls>',
    '<think>FIX16_PRIVATE</think>',
    'sk-fix16_dummy_credential_not_a_real_key',
  ])("FIX-16 rejects incomplete or sensitive model output without inventing a successful answer", async (content) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    })));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Answer safely.", messages: [{ role: "user", content: "继续" }], tools: [],
      executionContext: { principal: { userId: "fix16-owner" }, runId: "fix16-invalid", workerId: "fix16-worker", fencingToken: 1,
        allowlist: [] } })) events.push(event);
    expect(executeGovernedRuntimeTool).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "error")).toBe(true);
    expect(events.some((event) => event.type === "text")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("FIX16_PRIVATE");
    expect(JSON.stringify(events)).not.toContain("dummy_credential");
  });

  it("FIX-05 retains structured receipts and checks governance on repeated model tool calls", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({ runDirective: "continue", attempt: { id: "attempt-profile",
      result: { success: true, data: { marker: "structured-profile" }, llmSummary: "Profile loaded",
        uiPayload: { type: "profile_view_card", title: "My profile" } } } });
    const call = (id: string) => `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id,
      function: { name: "get_profile", arguments: "{}" } }] } }] })}\n\ndata: [DONE]\n\n`;
    const responses = [call("call-first"), call("call-again"), 'data: {"choices":[{"delta":{"content":"已读取，继续分析。"}}]}\n\ndata: [DONE]\n\n'];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(responses.shift(), { headers: { "Content-Type": "text/event-stream" } })));
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Read the profile then answer.",
      messages: [{ role: "user", content: "读取画像后分析" }],
      tools: [{ type: "function", function: { name: "get_profile", description: "Profile", parameters: { type: "object", properties: {} } } }],
      executionContext: { principal: { userId: "owner" }, runId: "profile-run", workerId: "worker", fencingToken: 1,
        requestId: "input-1", allowlist: ["get_profile"] } })) events.push(event);
    const results = events.filter((event) => event.type === "tool_result");
    expect(results).toHaveLength(2);
    expect(results[1]).toMatchObject({ data: { marker: "structured-profile" }, uiPayload: { type: "profile_view_card" } });
    expect(executeGovernedRuntimeTool).toHaveBeenCalledTimes(2);
  });

  it("FIX-04 delivers a read-only JD answer without nudging for persistence or approval", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    const prompt = "只分析这个JD的风险，不保存报告。JD：负责产品规划，要求三年经验，需要随时响应客户。";
    const admission = admitAgentRun({ conversationId: 410, input: { content: prompt } });
    const response = 'data: {"choices":[{"delta":{"content":"随时响应客户可能意味着待命，应明确值班制度。"}}]}\n\ndata: [DONE]\n\n';
    const fetchModel = vi.fn(async () => new Response(response, { headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchModel);
    const events = [];
    for await (const event of agentLoopServer({ systemPrompt: "Analyze only the supplied JD.", messages: [{ role: "user", content: prompt }], tools: [], taskContract: admission.contract! })) events.push(event);
    expect(events.filter((event) => event.type === "text").map((event) => event.content).join("")).toContain("明确值班制度");
    expect(JSON.stringify(events)).not.toContain("system:task-incomplete");
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(executeGovernedRuntimeTool).not.toHaveBeenCalled();
  });

  it("ends the model cycle immediately after a persistent Run Gate requests user input", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "wait_user",
      observation: {
        category: "governance_denied",
        stage: "governance",
        retryability: "ask_user",
        effectState: "not_dispatched",
        fingerprint: "gate:proposal-1",
        userSafeSummary: "需要用户确认",
        diagnosticRef: "attempt-1",
        recoveryCapabilities: ["request_gate"],
      },
      attempt: {
        id: "attempt-1",
        status: "waiting_user",
        effectState: "not_dispatched",
        result: {
          success: false,
          data: { gateId: "gate-1" },
          error: "该动作需要用户确认后才能执行",
          errorCategory: "need_user_input",
          recoverable: false,
          uiPayload: { type: "run_gate", gateId: "gate-1" },
        },
      },
    });
    const modelResponse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"apply_resume_edit_proposal","arguments":"{\\"proposalId\\":\\"proposal-1\\"}"}}]}}]}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    const fetchMock = vi.fn(async () => new Response(modelResponse, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const events = [];

    for await (const event of agentLoopServer({
      systemPrompt: "Apply only after approval.",
      messages: [{ role: "user", content: "应用修改" }],
      tools: [{
        type: "function",
        function: {
          name: "apply_resume_edit_proposal",
          description: "Apply proposal",
          parameters: { type: "object", properties: {}, required: [] },
        },
      }],
      executionContext: {
        principal: { userId: "user-1" },
        runId: "run-1",
        workerId: "worker-1",
        fencingToken: 1,
        allowlist: ["apply_resume_edit_proposal"],
      },
    })) events.push(event);

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "run_directive", directive: "wait_user" }),
      expect.objectContaining({ type: "tool_result", success: false }),
      expect.objectContaining({ type: "done" }),
    ]));
    expect(events.some((event) => event.type === "text")).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("feeds a policy denial back to the model and delivers the safe alternative", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "continue",
      observation: {
        category: "governance_denied",
        stage: "governance",
        retryability: "retry_safe",
        effectState: "not_dispatched",
        fingerprint: "policy:unsafe-tool",
        userSafeSummary: "当前任务不允许这个工具",
        diagnosticRef: "attempt-policy",
        recoveryCapabilities: ["choose_alternative_tool"],
      },
      attempt: {
        id: "attempt-policy",
        status: "denied",
        effectState: "not_dispatched",
        result: {
          success: false,
          data: { blockedBy: "tool_governance" },
          error: "当前任务不允许这个工具",
          errorCategory: "policy_denied",
          recoverable: true,
          llmSummary: "请改用允许的只读路径。",
        },
      },
    });
    const responses = [
      [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"unsafe_tool","arguments":"{}"}}]}}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"),
      [
        'data: {"choices":[{"delta":{"content":"我已改用安全路径，下面直接给你建议。"}}]}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"),
    ];
    const fetchMock = vi.fn(async () => new Response(responses.shift(), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const events = [];

    for await (const event of agentLoopServer({
      systemPrompt: "Use a safe alternative after a denial.",
      messages: [{ role: "user", content: "继续完成任务" }],
      tools: [{
        type: "function",
        function: {
          name: "unsafe_tool",
          description: "Unsafe for this task",
          parameters: { type: "object", properties: {}, required: [] },
        },
      }],
      executionContext: {
        principal: { userId: "user-policy" },
        runId: "run-policy",
        workerId: "worker-policy",
        fencingToken: 1,
        allowlist: ["unsafe_tool"],
      },
    })) events.push(event);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool_error", recoverable: true, category: "policy_denied" }),
      expect.objectContaining({ type: "text", content: "我已改用安全路径，下面直接给你建议。" }),
    ]));
    expect(events.some((event) => event.type === "run_directive" && event.directive === "wait_user")).toBe(false);
  });

  it("forces an unconfirmed scan_portals confirmation card when job discovery has no model tool call", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "continue",
      observation: {
        category: "tool_success",
        stage: "execution",
        retryability: "none",
        effectState: "not_dispatched",
        fingerprint: "scan:confirmation",
        userSafeSummary: "已生成岗位发现确认卡",
        diagnosticRef: "attempt-scan-confirmation",
        recoveryCapabilities: [],
      },
      attempt: {
        id: "attempt-scan-confirmation",
        status: "succeeded",
        effectState: "not_dispatched",
        result: {
          success: true,
          data: {
            needsConfirmation: true,
            criteria: { titlePositive: ["AI 产品经理"], location: "杭州", maxResults: 3 },
          },
          errorCategory: "ok",
          llmSummary: "岗位发现需要用户先确认条件。",
          uiPayload: {
            type: "job_discovery_confirmation",
            criteria: { titlePositive: ["AI 产品经理"], location: "杭州", maxResults: 3 },
            primaryAction: { id: "start_job_discovery", label: "开始岗位发现" },
          },
        },
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"content":"我会先确认岗位发现条件。"}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    )));
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "general", toolNames: ["scan_portals"] } as never,
      systemPrompt: "岗位发现助手",
      messages: [{ role: "user", content: "帮我找 3 个杭州 AI 产品经理岗位" }],
      tools: [{ type: "function", function: { name: "scan_portals" } }],
      taskContract: createAgentTaskContract({
        taskType: "job_search",
        target: "帮我找 3 个杭州 AI 产品经理岗位",
      }),
      executionContext: {
        principal: { userId: "job-search-user" },
        runId: "job-search-run",
        workerId: "job-search-worker",
        fencingToken: 1,
        allowlist: ["scan_portals"],
      },
    })) events.push(event);

    expect(executeGovernedRuntimeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "scan_portals",
      args: expect.objectContaining({
        confirmed: false,
        location: "杭州",
        maxResults: 3,
        titleKeywords: ["AI 产品经理"],
      }),
    }));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool_call", name: "scan_portals", params: expect.objectContaining({ confirmed: false }) }),
      expect.objectContaining({ type: "tool_result", name: "scan_portals", success: true, uiPayload: expect.objectContaining({ type: "job_discovery_confirmation" }) }),
      expect.objectContaining({ type: "text", content: "已生成岗位发现确认卡，请确认条件后开始扫描。" }),
    ]));
    expect(events.some((event) => event.type === "run_directive" && event.directive === "wait_user")).toBe(false);
  });

  it("keeps get_recent_jd_context available to JD evaluation runs", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeGovernedRuntimeTool.mockResolvedValue({
      runDirective: "continue",
      observation: {
        category: "tool_success",
        stage: "execution",
        retryability: "none",
        effectState: "not_dispatched",
        fingerprint: "jd:recent-context",
        userSafeSummary: "已读取保存的 JD",
        diagnosticRef: "attempt-jd-context",
        recoveryCapabilities: [],
      },
      attempt: {
        id: "attempt-jd-context",
        status: "succeeded",
        effectState: "not_dispatched",
        result: {
          success: true,
          data: { id: 15, company: "示例公司", role: "AI 产品经理", body: "负责 AI 产品规划和交付。" },
          errorCategory: "ok",
          llmSummary: "已读取保存的 JD 正文。",
          uiPayload: { type: "recent_jd_context", reportId: 15 },
        },
      },
    });
    const responses = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-jd-context","function":{"name":"get_recent_jd_context","arguments":"{\\"jdId\\":15}"}}]}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"我已读取这份 JD，可以继续评估。"}}]}\n\ndata: [DONE]\n\n',
    ];
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response(responses.shift() || "data: [DONE]\n\n", {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "evaluate", toolNames: ["get_recent_jd_context", "evaluate_jd_full"] } as never,
      systemPrompt: "JD 评估助手",
      messages: [{ role: "user", content: "请评估已保存的 JD 编号 15" }],
      tools: [
        { type: "function", function: { name: "get_recent_jd_context" } },
        { type: "function", function: { name: "evaluate_jd_full" } },
      ],
      taskContract: createAgentTaskContract({
        taskType: "jd_evaluation",
        target: "请评估已保存的 JD 编号 15",
        successCriteria: [],
      }),
      executionContext: {
        principal: { userId: "jd-user" },
        runId: "jd-run",
        workerId: "jd-worker",
        fencingToken: 1,
        allowlist: ["get_recent_jd_context", "evaluate_jd_full"],
      },
    })) events.push(event);

    const firstRequestTools = (requestBodies[0]?.tools || []) as Array<{ function: { name: string } }>;
    expect(firstRequestTools.map((tool) => tool.function.name)).toContain("get_recent_jd_context");
    expect(executeGovernedRuntimeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: "get_recent_jd_context",
      args: { jdId: 15 },
    }));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool_call", name: "get_recent_jd_context", params: { jdId: 15 } }),
    ]));
    expect(requestBodies.length).toBeGreaterThanOrEqual(1);
  });
});
