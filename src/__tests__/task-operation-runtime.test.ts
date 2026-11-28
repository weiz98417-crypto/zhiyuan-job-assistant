import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureToolReceipt } from "./fixtures/tool-receipt";
import { admitAgentRun } from "@/lib/agent/run-admission";
import { DurableAgentRunService, InMemoryAgentRunStore } from "@/lib/agent/runtime/durable-agent-run";
import { DurableOrchestratorExecutionEngine, type DurableOrchestratorExecutionEngineOptions } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import type { ExecutionConversationMessage } from "@/lib/agent/runtime/execution-session-service";
import { createAgentTaskContract, type AgentTaskContract } from "@/lib/agent/task-contract";
import type { ImageIntakeResult } from "@/lib/agent/image-intake";
import { createHash } from "node:crypto";

afterEach(() => vi.unstubAllEnvs());

async function runTurn(content: string, orchestrate: NonNullable<DurableOrchestratorExecutionEngineOptions["orchestrate"]>, priorContract?: AgentTaskContract, history: ExecutionConversationMessage[] = []) {
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  vi.stubEnv("ZHIPU_API_KEY", "");
  const principal = { userId: "operation-user" };
  const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
  const admission = admitAgentRun({ conversationId: 410, input: { content }, entryHints: { agentId: "evaluate" } });
  const created = await runtime.createRun(principal, {
    requestId: "operation-turn", conversationId: 410, input: { content },
    taskType: priorContract?.taskType || admission.taskType!, agentId: admission.agentId!, contract: priorContract || admission.contract!,
  });
  let messages: ExecutionConversationMessage[] = history;
  const engine = new DurableOrchestratorExecutionEngine({
    runtime, loadConversation: async () => messages,
    saveConversation: async (_principal, _conversationId, saved) => { messages = saved; },
    orchestrate: async function* (input) {
      for await (const event of orchestrate(input)) {
        if (event.type === "tool_result" && event.success === true) yield* fixtureToolReceipt(input, { ...event, name: String(event.name) });
        else yield event;
      }
    },
  });
  const result = await new AgentWorker({ runtime, engine, workerId: "operation-worker" }).runOnce();
  return { result, messages, runtime, principal, runId: created.run.id, replay: async () => engine.execute({ run: result!, checkpoint: await runtime.getLatestCheckpoint(principal, created.run.id), signal: new AbortController().signal }) };
}

describe("task operations through the durable Worker", () => {
  it.each(["offer", "jd"] as const)("does not bind an unrelated or unreadable %s attachment as the JD source", async (documentType) => {
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    const runtime = new DurableAgentRunService(new InMemoryAgentRunStore());
    const principal = { userId: "operation-user" };
    const content = "只解释这份JD的风险，不保存报告，请逐项说明不确定性以及需要向招聘方确认的具体事项。";
    const contract = admitAgentRun({ conversationId: 410, input: { content } }).contract!;
    const created = await runtime.createRun(principal, { requestId: "attachment-operation", conversationId: 410, taskType: contract.taskType, agentId: "evaluate", input: { content }, contract });
    const run = await runtime.claimNextRun({ workerId: "attachment-worker" });
    const images = ["data:image/png;base64,c3ludGhldGlj"];
    const intake: ImageIntakeResult = { documentType, confidence: 0.95, quality: documentType === "jd" ? "unreadable" : "clear", extractedText: "月薪23000，年终奖未承诺保证发放，其他福利未明确。", reason: "synthetic source fixture" };
    await runtime.saveCheckpoint({ runId: created.run.id, workerId: run!.ownerId!, fencingToken: run!.fencingToken, boundary: "before_model", context: { taskContract: contract, attachmentMaterial: {
      id: "attachment-fixture", userId: principal.userId, runId: created.run.id, images, sourceImages: images,
      sourceHash: createHash("sha256").update(images.join("\n")).digest("hex"), intake,
    } }, plan: {}, budgets: {}, factRefs: [] });
    let saved: ExecutionConversationMessage[] = [];
    const engine = new DurableOrchestratorExecutionEngine({ runtime, loadConversation: async () => [], saveConversation: async (_principal, _id, messages) => { saved = messages; },
      orchestrate: async function* () { yield { type: "text", content: "请确认值班频率。" }; } });
    expect((await engine.execute({ run: run!, checkpoint: await runtime.getLatestCheckpoint(principal, run!.id), signal: new AbortController().signal })).outcome).toBe("waiting_user");
    expect(saved.at(-1)?.content).toContain("JD 正文");
  });

  it("keeps the existing JD read restrictions when switching to an explanation operation", async () => {
    const prior = admitAgentRun({ conversationId: 410, input: { content: "只分析JD，不要匹配简历" } }).contract!;
    prior.routing = { ...prior.routing, jdMatchResume: false, routeLocked: true, allowedTools: ["fetch_jd_content", "get_recent_jd_context"] };
    const turn = await runTurn("解释这份JD的风险", async function* (input) {
      expect(input.taskContract?.routing).toMatchObject({ jdMatchResume: false, routeLocked: true });
      expect(input.taskContract?.routing?.allowedTools).not.toContain("read_file");
      yield { type: "text", content: "随时响应客户可能意味着待命，建议确认值班安排。" };
    }, prior, [{ role: "user", content: "JD：负责AI产品规划和交付，要求三年经验，需要随时响应客户。" }]);
    expect(turn.result?.status).toBe("succeeded");
  });

  it.each([
    ["不要把期望月薪改为22K", "20K"],
    ["餐补改为2K", "20K"],
    ["撤回刚才的期望月薪，本会话也不要再使用", null],
    ["更正为22K，仅会话，不要记", "22K"],
  ])("does not invent an authorized salary correction from: %s", async (content, expected) => {
    const history: ExecutionConversationMessage[] = [
      { role: "user", content: "我想在杭州，期望月薪20K，仅本会话使用，不保存。" },
      { role: "user", content },
    ];
    const turn = await runTurn("我当前的目标城市和期望月薪是多少？", async function* () { throw new Error("Use only explicit session preferences"); }, undefined, history);
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toContain("杭州");
    if (expected) expect(turn.messages.at(-1)?.content).toContain(expected);
    else expect(turn.messages.at(-1)?.content).not.toMatch(/20K|22K|2K/);
  });

  it("keeps admitted and effective contract audit stable when completed output is replayed after recovery", async () => {
    const turn = await runTurn("只算23000×12是多少，不保存任何数据", async function* () { throw new Error("No provider call permitted"); },
      createAgentTaskContract({ taskType: "offer_evaluation", target: "帮我完整评估Offer" }));
    const before = await turn.runtime.listEvents(turn.principal, turn.runId, 0);
    const binding = before.find((event) => event.type === "run.contract_bound");
    expect(binding?.payload).toMatchObject({ admitted: { taskType: "offer_evaluation", successCriteria: expect.arrayContaining(["saved offer/report read-back verification passes"]) }, effective: { taskType: "offer_evaluation", operation: "explain", phase: "respond", writeScope: [], successCriteria: ["operation response generated"] } });
    expect((await turn.replay()).outcome).toBe("succeeded");
    const after = await turn.runtime.listEvents(turn.principal, turn.runId, 0);
    expect(after.filter((event) => event.type === "run.contract_bound")).toEqual(before.filter((event) => event.type === "run.contract_bound"));
    expect(after.filter((event) => event.type === "run.contract_evaluated")).toHaveLength(1);
  });

  it("asks precisely for a genuinely missing JD and does not mark an unsupported response complete", async () => {
    const turn = await runTurn("只分析这个JD的风险，不保存报告", async function* () {
      yield { type: "text", content: "你可能需要关注加班。" };
    });
    expect(turn.result?.status).toBe("waiting_user");
    expect(turn.messages.at(-1)?.content).toContain("JD 正文、清晰截图或链接");
    const events = await turn.runtime.listEvents(turn.principal, turn.runId, 0);
    expect(events.find((event) => event.type === "run.contract_evaluated")?.payload).toMatchObject({ canClaimSuccess: false, unmetCriteria: ["operation source bound"] });
  });

  it("requires source evidence for explaining this JD's risks", async () => {
    const turn = await runTurn("解释这份JD的风险，不保存报告", async function* () { yield { type: "text", content: "可能存在加班。" }; });
    expect(turn.result?.status).toBe("waiting_user");
    expect(turn.messages.at(-1)?.content).toContain("JD 正文");
  });

  it("rejects an empty metadata receipt as JD source evidence", async () => {
    const turn = await runTurn("只分析这个JD的风险，不保存报告", async function* () {
      yield { type: "tool_result", name: "get_recent_jd_context", success: true, result: "未能找到已保存的JD正文，请用户补充材料", data: { company: "Fixture", reportId: 17 } };
      yield { type: "text", content: "可能存在加班。" };
    });
    expect(turn.result?.status).toBe("waiting_user");
    expect(turn.messages.at(-1)?.content).toContain("JD 正文");
  });

  it("uses a saved Offer report as evidence for an explanation without starting another evaluation", async () => {
    const turn = await runTurn("只解释这份Offer报告17，不保存报告", async function* () {
      yield { type: "tool_result", name: "read_offer_report", success: true, result: "已读取Offer报告17", data: { id: 17, summary: "年终奖未明确保证，因此确定现金部分仅包含十二个月工资。", modules: [{ id: "compensation", content: "明确奖金保证条款" }] } };
      yield { type: "text", content: "这份报告把奖金单列，是因为原文未承诺保证发放。" };
    });
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toContain("未承诺保证发放");
  });

  it.each([
    ["new run", undefined],
    ["waiting continuation", createAgentTaskContract({ taskType: "offer_evaluation", target: "帮我评估Offer" })],
  ])("reads a saved Offer report for unknown/assumption/HR questions without requiring another evaluation: %s", async (_label, priorContract) => {
    const content = "读取 offerId=2、报告3（A-OFFER-v1）：哪些待遇仍未知，哪些是明确0，哪些只是假设？请列出需要问HR的具体问题，按影响排序，暂时不要补默认福利，不要改Offer。";
    const turn = await runTurn(content, async function* () {
      yield { type: "tool_result", name: "read_offer_report", success: true, result: "已读取Offer报告3", data: { id: 3, offerId: 2, summary: "奖金非保证，福利条件存在未知。", modules: [{ id: "compensation", content: "公积金比例未明确，签字费无承诺。" }] } };
      yield { type: "text", content: "未知：公积金比例与补贴；明确无承诺：签字费；假设：奖金全额情景。HR问题：请确认公积金基数比例。" };
    }, priorContract);
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toContain("公积金比例");
    expect(turn.messages.at(-1)?.content).not.toContain("没能读出这份 Offer");
  });

  it("delivers successful negotiation and HR tools without falling back to a missing-Offer error", async () => {
    const turn = await runTurn("读取 Offer报告3，生成谈薪策略和HR问题清单，不修改Offer。", async function* () {
      yield { type: "tool_result", name: "generate_offer_negotiation_strategy", success: true, result: "策略已生成", data: { reportId: 3, targetAsks: ["明确奖金保证"], fallbackAsks: ["提高公积金基数"] } };
      yield { type: "tool_result", name: "generate_offer_hr_question_list", success: true, result: "清单已生成", data: { reportId: 3, questions: ["奖金是否保证发放？"] } };
      yield { type: "text", content: "优先谈明确奖金保证；HR 请确认奖金是否保证发放。" };
    });
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toContain("明确奖金保证");
    expect(turn.messages.at(-1)?.content).not.toContain("没能读出这份 Offer");
  });

  it("requires a real Offer correction read-back instead of accepting a text-only claim", async () => {
    const prior = admitAgentRun({ conversationId: 68, input: { content: "请只预览 offerId=2 的 A-CORRECTION-v2，不要写入。" } }).contract!;
    const sourceText = "请只预览 offerId=2 的 A-CORRECTION-v2，试用期工资比例80%→100%，不要写入。";
    const content = `确认应用 Offer 更正：offerId=2，sourceLabel=A-CORRECTION-v2，previewHash=${"b".repeat(64)}，confirmed=true，必须调用 apply_offer_correction；sourceText 必须逐字使用：“${sourceText}”。`;
    const fake = await runTurn(content, async function* () {
      yield { type: "text", content: "Offer 更正已应用。" };
    }, prior);
    expect(fake.result?.status).not.toBe("succeeded");
    expect(fake.messages.at(-1)?.content).not.toContain("Offer 更正已应用");

    const verified = await runTurn(content, async function* () {
      yield { type: "tool_result", name: "apply_offer_correction", success: true, result: "更正已应用", data: { offerId: 2, readBackVerified: true } };
      yield { type: "text", content: "Offer 更正已应用并读回。" };
    }, prior);
    expect(verified.result?.status).toBe("succeeded");
    expect((verified.result?.contract as AgentTaskContract).routing?.allowedTools).toContain("apply_offer_correction");
    expect(verified.messages.at(-1)?.content).toContain("读回");
  });

  it("does not turn a negated application-status clause into an application write during Offer evaluation", () => {
    const content = "我明确确认写入本次Offer评估数据。保存独立B Offer并生成报告，不得自动接受或改申请状态。applicationId=8，sourceLabel=B-OFFER-v1，月薪24000元，12个月。";
    const contract = admitAgentRun({ conversationId: 70, input: { content } }).contract!;
    expect(contract.writeScope).toEqual(["report"]);
    expect(contract.routing?.allowedTools).toContain("evaluate_offer");
  });

  it("accepts a saved Offer report as the source for a file export", async () => {
    const turn = await runTurn("导出文件：必须调用 export_file，将 Offer 报告6导出为Markdown", async function* () {
      yield { type: "tool_result", name: "read_offer_report", success: true, result: "已读取Offer报告6", data: { id: 6, summary: "A v3 报告正文，固定276K，目标奖金46K非保证。", modules: [{ id: "cash", content: "确定年现金276K" }] } };
      yield { type: "tool_result", name: "export_file", success: true, result: "文件已导出", data: { filename: "final-A-B-comparison.md", size: 1200, sha256: "a".repeat(64), readBackVerified: true } };
      yield { type: "text", content: "文件已生成。" };
    });
    expect(turn.result?.status).toBe("succeeded");
  });

  it("keeps formal JD persistence incomplete when the independent readback is missing", async () => {
    const turn = await runTurn("完整评估这个JD并保存报告。JD：负责AI产品规划交付，要求三年产品经验。", async function* () {
      yield { type: "tool_result", name: "evaluate_jd_full", success: true, result: "已生成报告", data: { jdText: "负责AI产品规划交付，要求三年产品经验，能够推动产品迭代和跨团队协作。", reportNum: 17 } };
      yield { type: "text", content: "报告已经保存。" };
    });
    expect(turn.result?.status).not.toBe("succeeded");
    const events = await turn.runtime.listEvents(turn.principal, turn.runId, 0);
    expect(events.find((event) => event.type === "run.contract_evaluated")?.payload).toMatchObject({ canClaimSuccess: false, unmetCriteria: expect.arrayContaining(["saved report read-back verification passes"]) });
  });

  it("uses the corrected session salary after a new Worker reload without authorizing profile writes", async () => {
    const history: ExecutionConversationMessage[] = [
      { role: "user", content: "我想在杭州，期望月薪20K，仅本会话使用，不保存。" },
      { role: "assistant", content: "本会话按杭州20K讨论。" },
    ];
    const correction = await runTurn("更正为22K，仅会话，不写入正式资料", async function* () { throw new Error("No personal write needed"); }, undefined, history);
    expect(correction.result?.status).toBe("succeeded");
    expect(correction.messages.at(-1)?.content).toContain("22K");
    expect(correction.result?.contract).toMatchObject({ writeScope: [] });
    const reloaded = await runTurn("我当前的目标城市和期望月薪是多少？", async function* () { throw new Error("Use the persisted conversation facts"); }, undefined, correction.messages);
    expect(reloaded.result?.status).toBe("succeeded");
    expect(reloaded.messages.at(-1)?.content).toContain("杭州");
    expect(reloaded.messages.at(-1)?.content).toContain("22K");
    expect(reloaded.messages.at(-1)?.content).not.toContain("20K");
  });

  it("continues the current JD analysis after reload instead of selecting a new task", async () => {
    const prior = admitAgentRun({ conversationId: 410, input: { content: "仅分析这个JD的风险，不要保存报告。JD：负责AI产品规划和交付，要求三年经验，需要随时响应客户。" } }).contract!;
    const observed: string[] = [];
    const turn = await runTurn("继续", async function* (input) {
      observed.push(input.taskContract!.taskType);
      yield { type: "text", content: "下一步先确认值班频率，再询问加班补偿。" };
    }, prior, [{ role: "user", content: prior.target }]);
    expect(turn.result?.status).toBe("succeeded");
    expect(observed).toEqual(["jd_evaluation"]);
    expect(turn.messages.at(-1)?.content).toContain("下一步先确认值班频率");
  });

  it.each([
    ["只算23000×12是多少，不保存任何数据", "23000 × 12 = 276000"],
    ["更正为24000×12，仅本会话", "24000 × 12 = 288000"],
  ])("answers arithmetic despite an earlier full Offer contract: %s", async (content, expected) => {
    const turn = await runTurn(content, async function* () { throw new Error("Arithmetic must not need a model or persistence tool"); },
      createAgentTaskContract({ taskType: "offer_evaluation", target: "帮我评估Offer" }));
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toBe(expected);
    expect(turn.result?.contract).toMatchObject({ operation: "explain", phase: "respond", writeScope: [] });
  });

  it("completes a profile authorization turn when remember_fact creates pending candidates", async () => {
    const turn = await runTurn("请把求职偏好保存到画像，逐条确认后生效。", async function* () {
      yield { type: "tool_result", name: "remember_fact", success: true, result: "已写入待确认候选", data: { ledgerStatus: "pending_confirmation", results: [{ canonicalText: "用户只考虑杭州", outcome: "candidate", candidateId: 7 }] } };
      yield { type: "text", content: "已写入待确认候选，请在记忆管理逐条确认后生效。" };
    });
    expect(turn.result?.status).toBe("queued");
    expect(turn.result?.contract).toMatchObject({ operation: "request", writeScope: ["memory_candidate"] });
  });

  it("delivers analysis of the supplied JD without retrying for a report write", async () => {
    const turn = await runTurn(
      "仅分析这个JD的风险，不要保存报告。JD：负责AI产品规划和交付，要求三年经验，需要随时响应客户，薪资面议。",
      async function* () { yield { type: "text", content: "风险有两点：随时响应客户可能意味着待命；薪资面议缺少明确范围，建议确认值班制度和薪酬。" }; },
    );
    expect(turn.result?.status).toBe("succeeded");
    expect(turn.messages.at(-1)?.content).toContain("值班制度");
    const events = await turn.runtime.listEvents(turn.principal, turn.runId, 0);
    expect(events.find((event) => event.type === "run.contract_evaluated")?.payload).toMatchObject({ canClaimSuccess: true });
  });
});
