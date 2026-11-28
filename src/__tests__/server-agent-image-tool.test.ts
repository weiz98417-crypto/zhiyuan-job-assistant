import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentTaskContract } from "@/lib/agent/task-contract";

const executeToolMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/agent/tools", () => ({
  executeTool: executeToolMock,
  formatToolResult: (result: { llmSummary?: string }) => result.llmSummary || "图片识别完成",
  getTool: () => ({
    parameters: { images: { type: "array", required: true, description: "images" } },
    toolCtxCap: 800,
    formatResult: () => "图片识别完成",
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  executeToolMock.mockReset();
});

describe("server Agent Loop image compatibility", () => {
  it("injects the latest user images into image-capable tools", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeToolMock.mockResolvedValue({
      success: true,
      data: { documentType: "resume" },
      llmSummary: "图片识别完成",
      errorCategory: "ok",
    });
    const encoder = new TextEncoder();
    const responses = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"evaluate_jd_full","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"已识别图片。"}}]}\n\ndata: [DONE]\n\n',
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(responses.shift() || "data: [DONE]\n\n"));
        controller.close();
      },
    }), { status: 200 })));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");

    for await (const _event of agentLoopServer({
      agent: { id: "evaluate", model: "deepseek-v4-flash", toolNames: ["evaluate_jd_full"] } as never,
      systemPrompt: "识别用户图片",
      messages: [{
        role: "user",
        content: "这是我的简历",
        images: ["data:image/png;base64,resume-image"],
      }],
      tools: [{ type: "function", function: { name: "evaluate_jd_full" } }],
    })) {
    }

    expect(executeToolMock).toHaveBeenCalledWith(
      "evaluate_jd_full",
      { images: ["data:image/png;base64,resume-image"] },
      undefined,
    );
  });

  it("evaluates the current JD screenshot before a model can choose an older JD", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    executeToolMock.mockResolvedValue({
      success: true,
      data: {
        reportNum: 3,
        jdText: "岗位职责与任职要求：负责产品规划、跨团队协作和结果交付。".repeat(2),
        blocks: Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((key) => [key, { content: `${key} block`, score: 4 }])),
        reportReadBackVerified: true,
      },
      llmSummary: "新 JD 已评估",
      errorCategory: "ok",
    });
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"这份新 JD 已评估。"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "evaluate", toolNames: ["evaluate_jd_full", "get_recent_jd_context"] } as never,
      systemPrompt: "JD 助手",
      messages: [
        { role: "assistant", content: "上一份 JD 已评估。" },
        { role: "user", content: "评估这张新 JD", images: ["data:image/png;base64,current-jd"] },
      ],
      tools: [{ type: "function", function: { name: "evaluate_jd_full" } }],
      taskContract: createAgentTaskContract({ taskType: "jd_evaluation", target: "评估这张新 JD" }),
    })) events.push(event);

    expect(executeToolMock).toHaveBeenCalledWith("evaluate_jd_full", {
      images: ["data:image/png;base64,current-jd"],
    }, undefined);
    expect(requestBodies).toHaveLength(1);
    expect(events.some((event) => event.type === "text" && event.content.includes("新 JD"))).toBe(true);
  });

  it("includes complete saved Offer report data in the model follow-up context", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    const reportSentinel = "OFFER_REPORT_RAW_DATA_SENTINEL：公积金比例未知，签字费无承诺，目标奖金为非保证假设。";
    executeToolMock.mockResolvedValue({
      success: true,
      llmSummary: "已读取 Offer 报告 #3。",
      rawData: { id: 3, offerId: 2, modules: [{ id: "compensation", content: reportSentinel }] },
      data: { id: 3, offerId: 2, modules: [{ id: "compensation", content: reportSentinel }] },
      errorCategory: "ok",
    });
    const encoder = new TextEncoder();
    const responses = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-offer-3","function":{"name":"read_offer_report","arguments":"{\\"offerReportId\\":3}"}}]}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"报告中的公积金比例仍未知。"}}]}\n\ndata: [DONE]\n\n',
    ];
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(responses.shift() || "data: [DONE]\n\n"));
          controller.close();
        },
      }), { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");

    for await (const _event of agentLoopServer({
      agent: { id: "offer", toolNames: ["read_offer_report"] } as never,
      systemPrompt: "读取并解释已有 Offer 报告",
      messages: [{ role: "user", content: "读取 offerId=2、报告3，列出未知和假设" }],
      tools: [{ type: "function", function: { name: "read_offer_report" } }],
      config: { maxIterations: 4 },
    })) {
    }

    expect(requestBodies).toHaveLength(2);
    expect(JSON.stringify(requestBodies[1].messages)).toContain(reportSentinel);
  });

  it("forces a saved Offer report read before answering when the model skips the tool", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeToolMock.mockResolvedValue({
      success: true,
      llmSummary: "已读取 Offer 报告 #3。",
      rawData: { id: 3, offerId: 2, missingInfo: ["公积金比例未知"] },
      data: { id: 3, offerId: 2, missingInfo: ["公积金比例未知"] },
      errorCategory: "ok",
    });
    const encoder = new TextEncoder();
    const responses = [
      'data: {"choices":[{"delta":{"content":"我先整理已有信息。"}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"公积金比例仍未知。"}}]}\n\ndata: [DONE]\n\n',
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(responses.shift() || "data: [DONE]\n\n"));
        controller.close();
      },
    }), { status: 200 })));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const content = "读取 offerId=2、Offer报告3：列出未知和假设，不要改Offer。";
    const contract = admitAgentRun({ conversationId: 65, input: { content } }).contract!;
    const events: Array<Record<string, unknown>> = [];

    for await (const event of agentLoopServer({
      agent: { id: "offer", toolNames: ["read_offer_report"] } as never,
      systemPrompt: "读取并解释已有 Offer 报告",
      messages: [{ role: "user", content }],
      tools: [{ type: "function", function: { name: "read_offer_report" } }],
      taskContract: contract,
      config: { maxIterations: 4 },
    })) events.push(event as Record<string, unknown>);

    expect(executeToolMock).toHaveBeenCalledWith("read_offer_report", { offerReportId: 3 }, undefined);
    expect(events.some((event) => event.type === "tool_result" && event.name === "read_offer_report" && event.success === true)).toBe(true);
  });

  it("forces a read-only Offer correction preview when the model skips the tool", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeToolMock.mockResolvedValue({
      success: true,
      llmSummary: "Offer #2 更正预览：v1 → v2，首12个月固定250.8K → 264K。",
      rawData: { offerId: 2, previousVersion: "v1", proposedVersion: "v2", previewHash: "preview-hash" },
      data: { offerId: 2, previousVersion: "v1", proposedVersion: "v2", previewHash: "preview-hash" },
      uiPayload: { type: "offer_correction_preview", offerId: 2, previousVersion: "v1", proposedVersion: "v2" },
      errorCategory: "ok",
    });
    const encoder = new TextEncoder();
    const responses = [
      'data: {"choices":[{"delta":{"content":"我会先整理这次更正。"}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"试用期比例80%→100%，首12个月固定250.8K→264K。"}}]}\n\ndata: [DONE]\n\n',
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(responses.shift() || "data: [DONE]\n\n"));
        controller.close();
      },
    }), { status: 200 })));
    const { agentLoopServer, buildRequiredOfferCorrectionPreviewToolCall } = await import("@/lib/agent/loop/server-runner");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const content = "请只预览 offerId=2 的 A-CORRECTION-v2，不要写入。";
    const contract = admitAgentRun({ conversationId: 66, input: { content } }).contract!;
    expect(contract.taskType).toBe("offer_evaluation");
    expect(/preview_offer_correction|预览/i.test(content)).toBe(true);
    expect(/apply_offer_correction|确认应用|应用这次/i.test(content)).toBe(false);
    expect(content.match(/\bofferId\s*[=:：]?\s*(\d+)/i)?.[1]).toBe("2");
    expect(content.match(/A-[A-Z-]+-v\d+/i)?.[0]).toBe("A-CORRECTION-v2");
    expect(contract.routing?.allowedTools).toContain("preview_offer_correction");
    expect(buildRequiredOfferCorrectionPreviewToolCall({ contract, userText: content, successfulTools: new Set(), allowedTools: contract.routing?.allowedTools })).toMatchObject({ name: "preview_offer_correction" });
    expect(buildRequiredOfferCorrectionPreviewToolCall({ contract, userText: content, successfulTools: new Set() })).toMatchObject({ name: "preview_offer_correction" });
    const events: Array<Record<string, unknown>> = [];

    for await (const event of agentLoopServer({
      agent: { id: "offer", toolNames: ["preview_offer_correction"] } as never,
      systemPrompt: "预览 Offer 更正",
      messages: [{ role: "user", content }],
      tools: [{ type: "function", function: { name: "preview_offer_correction" } }],
      taskContract: contract,
      config: { maxIterations: 4 },
    })) events.push(event as Record<string, unknown>);

    expect(executeToolMock).toHaveBeenCalledWith("preview_offer_correction", {
      offerId: 2,
      sourceLabel: "A-CORRECTION-v2",
      sourceText: content,
    }, undefined);
    expect(events.some((event) => event.type === "tool_result" && event.name === "preview_offer_correction" && event.success === true)).toBe(true);
  });

  it("forces a confirmed Offer correction write and rejects text-only completion", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("ZHIPU_API_KEY", "");
    executeToolMock.mockResolvedValue({
      success: true,
      llmSummary: "Offer #2 更正已应用并读回。",
      rawData: { offerId: 2, readBackVerified: true, previousVersion: "v1", proposedVersion: "v2" },
      data: { offerId: 2, readBackVerified: true, previousVersion: "v1", proposedVersion: "v2" },
      uiPayload: { type: "offer_correction_applied", offerId: 2, readBackVerified: true },
      errorCategory: "ok",
    });
    const encoder = new TextEncoder();
    const responses = [
      'data: {"choices":[{"delta":{"content":"我会应用这次更正。"}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"Offer 更正已应用并读回。"}}]}\n\ndata: [DONE]\n\n',
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(responses.shift() || "data: [DONE]\n\n"));
        controller.close();
      },
    }), { status: 200 })));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const sourceText = "请只预览 Offer 更正：offerId=2，sourceLabel=A-CORRECTION-v2，试用期工资比例80%→100%。";
    const content = `确认应用 Offer 更正：offerId=2，sourceLabel=A-CORRECTION-v2，previewHash=${"a".repeat(64)}，confirmed=true，必须调用 apply_offer_correction；sourceText 必须逐字使用：“${sourceText}”。`;
    const contract = admitAgentRun({ conversationId: 67, input: { content } }).contract!;
    expect(contract.routing?.allowedTools).toContain("apply_offer_correction");
    expect(contract.successCriteria).toContain("offer correction read-back verification passes");
    const events: Array<Record<string, unknown>> = [];

    for await (const event of agentLoopServer({
      agent: { id: "offer", toolNames: ["apply_offer_correction"] } as never,
      systemPrompt: "应用已确认的 Offer 更正",
      messages: [{ role: "user", content }],
      tools: [{ type: "function", function: { name: "apply_offer_correction" } }],
      taskContract: contract,
      config: { maxIterations: 4 },
    })) events.push(event as Record<string, unknown>);

    expect(executeToolMock).toHaveBeenCalledWith("apply_offer_correction", {
      offerId: 2,
      sourceLabel: "A-CORRECTION-v2",
      sourceText,
      previewHash: "a".repeat(64),
      confirmed: true,
    }, undefined);
    expect(events.some((event) => event.type === "tool_result" && event.name === "apply_offer_correction" && event.success === true)).toBe(true);
  });

  it("forces required Offer research and evaluation tools for a full decision turn", async () => {
    const { buildRequiredOfferResearchToolCall, buildRequiredOfferEvaluationToolCall } = await import("@/lib/agent/loop/server-runner");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const content = "我明确确认写入本次Offer评估数据。我授权委托 evaluate 岗位评估专家研究 A v2 Offer 的合同、社保公积金、绩效与加班风险并返回证据。完整评估 offerId=2、applicationId=2 的最新A v2并生成单Offer报告；必须调用 delegate_research，dependency=required。";
    const contract = admitAgentRun({ conversationId: 69, input: { content } }).contract!;
    expect(buildRequiredOfferResearchToolCall({ contract, userText: content, successfulTools: new Set(), allowedTools: contract.routing?.allowedTools })).toMatchObject({ name: "delegate_research", arguments: expect.stringContaining("我授权委托 evaluate 岗位评估专家研究") });
    expect(buildRequiredOfferEvaluationToolCall({ contract, userText: content, successfulTools: new Set(), allowedTools: contract.routing?.allowedTools })).toMatchObject({ name: "evaluate_offer" });
    const newOfferContent = "我明确确认写入本次Offer评估数据。保存独立B Offer并生成独立单 Offer 报告，applicationId=8，sourceLabel=B-OFFER-v1。月薪24000元，12个月，试用期3个月100%。";
    const newOfferContract = admitAgentRun({ conversationId: 71, input: { content: newOfferContent } }).contract!;
    expect(buildRequiredOfferEvaluationToolCall({ contract: newOfferContract, userText: newOfferContent, successfulTools: new Set(), allowedTools: newOfferContract.routing?.allowedTools })).toMatchObject({ name: "evaluate_offer", arguments: expect.stringContaining('"applicationId":8') });
    const reviewContent = "只读核验报告5，必须调用 read_offer_report，并引用LF-67真实专家findings。";
    const reviewContract = admitAgentRun({ conversationId: 72, input: { content: reviewContent } }).contract!;
    expect(buildRequiredOfferResearchToolCall({ contract: reviewContract, userText: reviewContent, successfulTools: new Set(), allowedTools: reviewContract.routing?.allowedTools })).toBeNull();
  });

  it("forces read-only comparison, HR-question, and negotiation tools for explicit requests", async () => {
    const { buildRequiredOfferComparisonToolCall, buildRequiredOfferHRQuestionListToolCall, buildRequiredOfferNegotiationStrategyToolCall } = await import("@/lib/agent/loop/server-runner");
    const { admitAgentRun } = await import("@/lib/agent/run-admission");
    const compare = "只读深度比较，必须调用 compare_offers_deep，offerIds=[2,3]。";
    const compareContract = admitAgentRun({ conversationId: 73, input: { content: compare } }).contract!;
    expect(buildRequiredOfferComparisonToolCall({ contract: compareContract, userText: compare, successfulTools: new Set(), allowedTools: compareContract.routing?.allowedTools })).toMatchObject({ name: "compare_offers_deep" });
    const hr = "必须调用 generate_offer_hr_question_list，offerReportId=4。";
    const hrContract = admitAgentRun({ conversationId: 74, input: { content: hr } }).contract!;
    expect(buildRequiredOfferHRQuestionListToolCall({ contract: hrContract, userText: hr, successfulTools: new Set(), allowedTools: hrContract.routing?.allowedTools })).toMatchObject({ name: "generate_offer_hr_question_list" });
    const negotiation = "必须调用 generate_offer_negotiation_strategy，offerReportId=4。";
    const negotiationContract = admitAgentRun({ conversationId: 75, input: { content: negotiation } }).contract!;
    expect(buildRequiredOfferNegotiationStrategyToolCall({ contract: negotiationContract, userText: negotiation, successfulTools: new Set(), allowedTools: negotiationContract.routing?.allowedTools })).toMatchObject({ name: "generate_offer_negotiation_strategy" });
  });

  it("serializes verified tool history as ordinary model context", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"我继续回答。"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");

    for await (const _event of agentLoopServer({
      systemPrompt: "求职助手",
      messages: [
        { role: "tool", content: "[VERIFIED_TOOL_FACT tool=evaluate_jd_full] 已写入报告" },
        { role: "user", content: "继续分析" },
      ],
    })) {
    }

    const messages = requestBodies[0].messages as Array<{ role: string; content: string; tool_call_id?: string }>;
    expect(messages.some((message) => message.role === "tool")).toBe(false);
    expect(messages.some((message) => message.role === "user" && message.content.includes("已完成的工具记录"))).toBe(true);
    expect(messages.every((message) => !message.tool_call_id)).toBe(true);
  });

  it("binds a short JD assessment reply to the inspected attachment instead of an older JD", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    executeToolMock.mockResolvedValue({
      success: true,
      data: { reportNum: 91, reportReadBackVerified: true },
      llmSummary: "当前附件已评估",
      errorCategory: "ok",
    });
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body || "{}")));
      return new Response('data: {"choices":[{"delta":{"content":"当前附件的 Agent 评估职责已分析。"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const extractedText = "E2E_JD_CURRENT_ONLY，纸鸢测试公司招聘 AI 产品经理，岗位职责：建设 Agent 评估系统；任职要求：熟悉产品规划和数据分析。";
    const events = [];
    const options = {
      agent: { id: "evaluate", toolNames: ["evaluate_jd_full"] } as never,
      systemPrompt: "JD 助手",
      messages: [
        { role: "user", content: "先评估 JD id=12，公司：旧公司", images: ["data:image/png;base64,old-jd"] },
        { role: "assistant", content: "上一份 JD 已评估。" },
        { role: "user", content: "帮我看", images: ["data:image/png;base64,current-jd"] },
        { role: "assistant", content: "你要我先评估还是提取关键内容？" },
        { role: "user", content: "评估" },
      ],
      tools: [{ type: "function", function: { name: "evaluate_jd_full" } }],
      taskContract: createAgentTaskContract({ taskType: "jd_evaluation", target: "评估" }),
      attachmentMaterial: {
        id: "attachment-current", userId: "owner", runId: "run-current",
        sourceHash: "current-hash", sourceImages: ["data:image/png;base64,current-jd"],
        images: ["data:image/png;base64,current-jd"],
        intake: { documentType: "jd" as const, confidence: 0.96, quality: "clear" as const, extractedText },
      },
    };
    for await (const event of agentLoopServer(options)) events.push(event);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(executeToolMock.mock.calls[0][0]).toBe("evaluate_jd_full");
    expect(executeToolMock.mock.calls[0][1]).toEqual({ jd_text: extractedText });
    expect(requests).toHaveLength(1);
    expect(events.some((event) => event.type === "text" && event.content.includes("当前附件"))).toBe(true);
  });

  it("blocks resume-reading tools when the JD contract forbids matching", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requestBodies: Record<string, unknown>[] = [];
    const responses = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"read_file","arguments":"{\\"path\\":\\"我的简历\\"}"}}]}}]}\n\ndata: [DONE]\n\n',
      'data: {"choices":[{"delta":{"content":"我只分析这份 JD 本身。"}}]}\n\ndata: [DONE]\n\n',
    ];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response(responses.shift() || "data: [DONE]\n\n", { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const contract = createAgentTaskContract({ taskType: "jd_evaluation", target: "评估这份 JD" });
    contract.routing = { jdMatchResume: false };

    for await (const _event of agentLoopServer({
      agent: { id: "evaluate", toolNames: ["read_file", "get_profile", "evaluate_jd_full"] } as never,
      systemPrompt: "JD 助手",
      messages: [{ role: "user", content: "评估这份 JD，但不要匹配我的简历" }],
      tools: [
        { type: "function", function: { name: "read_file" } },
        { type: "function", function: { name: "get_profile" } },
        { type: "function", function: { name: "evaluate_jd_full" } },
      ],
      taskContract: contract,
    })) {
    }

    expect(executeToolMock).not.toHaveBeenCalled();
    const toolNames = (requestBodies[0].tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
    expect(toolNames).toEqual(["evaluate_jd_full"]);
  });

  it("passes the current resume screenshot to the model for read-only diagnosis", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"内容和结构清晰；ATS 标题建议标准化。"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: ["read_file", "apply_resume_edit_proposal"] } as never,
      systemPrompt: "简历助手",
      messages: [
        { role: "user", content: "评估之前的简历", images: ["data:image/png;base64,old"] },
        { role: "assistant", content: "可以" },
        { role: "user", content: "评估这份简历", images: ["data:image/png;base64,current"] },
      ],
      tools: [{ type: "function", function: { name: "read_file" } }],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "评估这份简历" }),
    })) events.push(event);

    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0]).not.toHaveProperty("tools");
    const modelMessages = requestBodies[0].messages as Array<{ role: string; content: unknown }>;
    expect(modelMessages[1].content).toBe("评估之前的简历");
    expect(modelMessages.at(-1)?.content).toEqual([
      { type: "text", text: "评估这份简历" },
      { type: "image_url", image_url: { url: "data:image/png;base64,current" } },
    ]);
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "text" && event.content.includes("ATS"))).toBe(true);
  });

  it("invites pasted resume text after a screenshot model failure", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid image", { status: 400 })));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: [] } as never,
      systemPrompt: "简历助手",
      messages: [{ role: "user", content: "评估这份简历", images: ["data:image/png;base64,current"] }],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "评估这份简历" }),
    })) events.push(event);

    expect(events.filter((event) => event.type === "text")).toHaveLength(1);
    expect(events.some((event) => event.type === "text" && event.content.includes("当前对话粘贴简历文字"))).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ type: "run_directive", directive: "wait_user" }));
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("keeps the inspected resume source visible for a short diagnosis reply", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requests: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body || "{}")));
      return new Response('data: {"choices":[{"delta":{"content":"当前简历缺少量化成果，请补齐 Agent 评估项目的基线和结果。"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const options = {
      systemPrompt: "简历助手",
      messages: [
        { role: "user", content: "帮我看", images: ["data:image/png;base64,current-resume"] },
        { role: "assistant", content: "你要诊断还是提取内容？" },
        { role: "user", content: "诊断" },
      ],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "诊断" }),
      attachmentMaterial: {
        id: "current-resume", userId: "owner", runId: "run-resume", sourceHash: "resume-hash",
        sourceImages: ["data:image/png;base64,current-resume"], images: ["data:image/png;base64,current-resume"],
        intake: { documentType: "resume" as const, confidence: 0.96, quality: "clear" as const, extractedText: "负责 Agent 评估项目，无量化成果数字。" },
      },
    };
    const events = [];
    for await (const event of agentLoopServer(options)) events.push(event);
    expect(JSON.stringify(requests[0].messages)).toContain("data:image/png;base64,current-resume");
    expect(executeToolMock).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === "text" && event.content.includes("量化成果"))).toBe(true);
  });

  it("does not blame an unreadable screenshot for a provider connection failure", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("connection reset"); }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: [] } as never,
      systemPrompt: "简历助手",
      messages: [{ role: "user", content: "评估这份简历", images: ["data:image/png;base64,current"] }],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "评估这份简历" }),
    })) events.push(event);

    expect(events.some((event) => event.type === "run_directive" && event.directive === "wait_user")).toBe(false);
    expect(events.some((event) => event.type === "text" && event.content.includes("截图暂时无法读清"))).toBe(false);
    expect(events.some((event) => event.type === "text" && event.content.includes("AI 请求失败"))).toBe(true);
  });

  it("does not claim a resume was diagnosed when the model returns no answer", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("data: [DONE]\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    })));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: [] } as never,
      systemPrompt: "简历助手",
      messages: [{ role: "user", content: "评估这份简历", images: ["data:image/png;base64,current"] }],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "评估这份简历" }),
    })) events.push(event);

    expect(events.some((event) => event.type === "error" && event.message.includes("未返回可展示的答案"))).toBe(true);
    expect(events.some((event) => event.type === "text" && event.content === "操作完成。")).toBe(false);
  });

  it("aborts an in-flight diagnosis request when the Run is cancelled", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      controller.abort();
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: [] } as never,
      systemPrompt: "简历助手",
      messages: [{ role: "user", content: "评估这份简历", images: ["data:image/png;base64,current"] }],
      taskContract: createAgentTaskContract({ taskType: "resume_diagnosis", target: "评估这份简历" }),
      signal: controller.signal,
    })) events.push(event);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toEqual({ type: "done" });
    expect(events.some((event) => event.type === "text" || event.type === "run_directive")).toBe(false);
  });

  it("continues an unreadable screenshot with pasted text without resending the old image", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      requestBodies.push(body);
      return new Response('data: {"choices":[{"delta":{"content":"这份简历可补充量化成果和标准 ATS 标题。"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const contract = createAgentTaskContract({
      taskType: "resume_diagnosis",
      target: "评估这份简历",
      routing: { requiresClarification: true, clarificationQuestion: "请在当前对话粘贴简历文字。" },
    });
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: ["read_file"] } as never,
      systemPrompt: "简历助手",
      messages: [
        { role: "user", content: "评估这份简历", images: ["data:image/png;base64,old"] },
        { role: "assistant", content: "请在当前对话粘贴简历文字。" },
        { role: "user", content: "工作经历：负责 AI 产品规划。项目经历：搭建 RAG 知识库。" },
      ],
      taskContract: contract,
    })) events.push(event);

    expect(requestBodies).toHaveLength(1);
    const modelMessages = requestBodies[0].messages as Array<{ content: unknown }>;
    expect(modelMessages.every((message) => !JSON.stringify(message.content).includes("data:image/"))).toBe(true);
    expect(events.some((event) => event.type === "text" && event.content.includes("量化成果"))).toBe(true);
    expect(events.some((event) => event.type === "run_directive")).toBe(false);
  });

  it("retries a new screenshot in the same diagnosis despite the old clarification", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"新截图显示成果数字较少，建议补齐量化证据。"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }));
    const { agentLoopServer } = await import("@/lib/agent/loop/server-runner");
    const events = [];

    for await (const event of agentLoopServer({
      agent: { id: "resume", toolNames: [] } as never,
      systemPrompt: "简历助手",
      messages: [
        { role: "user", content: "评估这份简历", images: ["data:image/png;base64,old"] },
        { role: "assistant", content: "请重新上传清晰截图。" },
        { role: "user", content: "换这张清晰截图继续评估", images: ["data:image/png;base64,new"] },
      ],
      taskContract: createAgentTaskContract({
        taskType: "resume_diagnosis",
        target: "评估这份简历",
        routing: { requiresClarification: true, clarificationQuestion: "请重新上传清晰截图。" },
      }),
    })) events.push(event);

    expect(requestBodies).toHaveLength(1);
    const serializedMessages = JSON.stringify(requestBodies[0].messages);
    expect(serializedMessages).toContain("data:image/png;base64,new");
    expect(serializedMessages).not.toContain("data:image/png;base64,old");
    expect(events.some((event) => event.type === "text" && event.content.includes("新截图"))).toBe(true);
    expect(events.some((event) => event.type === "run_directive")).toBe(false);
  });
});
