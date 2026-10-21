import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { importResumeTextForAgent } from "@/lib/server/resume-import-service";
import { getPostgresPool } from "@/lib/postgres";
import { getDurableAgentRuntime } from "@/lib/agent/runtime/runtime-factory";
import { executeGovernedRuntimeTool } from "@/lib/agent/runtime/governed-tool-runtime";
import { buildContractForTask } from "@/lib/agent/run-admission";
import type { AgentTaskType } from "@/lib/agent/task-contract";
import registry from "@/lib/agent/tools";
import { createHash } from "node:crypto";
import { importResume } from "@/lib/agent/tools/action/import-resume";
import { bindResumeMaterialToolArgs } from "@/lib/server/resume-material-authorization";
import { saveReferenceResumeForAgent } from "@/lib/server/reference-resume-service";

const connectionString = process.env.FIX01_DATABASE_URL;
const sections = {
  summary: "许遥，产品经理，求职履历。",
  experience: "工作经历：2020年至2025年在参考公司协助业务需求分析、用户访谈、交互设计和产品验收。",
  projects: "项目经历：知识库产品，参与检索流程设计、质量分析与用户测试，处理时间从5天降低到2天。",
  education: "教育经历：示例大学，本科，信息管理专业。",
  skills: "专业技能：SQL、数据分析、产品规划、用户研究、流程设计与跨部门协作。",
};
const text = Object.values(sections).join("\n");
let pool: Pool;
let userId: string;
const owners: string[] = [];

describe.skipIf(!connectionString)("FIX-01 resume import service and PostgreSQL boundary", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "55441" || target.pathname !== "/fix01_resume") {
      throw new Error("FIX-01 requires the dedicated local fix01_resume database on port 55441");
    }
    vi.stubEnv("DB_DRIVER", "postgres");
    vi.stubEnv("DATABASE_URL", connectionString!);
    vi.stubEnv("DEEPSEEK_API_KEY", "isolated-model-fixture");
    pool = new Pool({ connectionString, max: 1 });
    await pool.query(fs.readFileSync("src/lib/postgres-schema.sql", "utf8"));
  });

  beforeEach(async () => {
    userId = "fix01-" + randomUUID();
    owners.push(userId);
    await pool.query("INSERT INTO users (id, username, password_hash, display_name, status) VALUES ($1, $1, 'fixture', 'FIX-01 fixture', 'active')", [userId]);
    await pool.query("INSERT INTO cv_data (user_id, data_json) VALUES ($1, $2::jsonb)", [userId, JSON.stringify({
      activeVersion: "cv_a1", versions: { cv_a1: { id: "cv_a1", label: "Original", sections: [{ id: "summary", title: "个人概述", content: "本人原始履历，不能被参考材料覆盖。" }] } },
    })]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(sections) } }] })));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.query("DELETE FROM agent_runs WHERE user_id = $1", [userId]);
  });
  afterAll(async () => {
    if (pool) {
      for (const owner of owners) {
        await pool.query("DELETE FROM resume_documents WHERE user_id = $1", [owner]);
        await pool.query("DELETE FROM cv_data WHERE user_id = $1", [owner]);
        await pool.query("DELETE FROM reference_resumes WHERE user_id = $1", [owner]);
        await pool.query("DELETE FROM memory_items WHERE user_id = $1", [owner]);
        await pool.query("DELETE FROM memory_chunks WHERE user_id = $1", [owner]);
        await pool.query("DELETE FROM users WHERE id = $1", [owner]);
      }
      await pool.end();
      await getPostgresPool().end();
    }
    vi.unstubAllEnvs();
  });

  async function canonicalState() {
    const cv = await pool.query("SELECT data_json FROM cv_data WHERE user_id = $1", [userId]);
    const documents = await pool.query("SELECT * FROM resume_documents WHERE user_id = $1 ORDER BY id", [userId]);
    const sources = await pool.query("SELECT * FROM resume_source_artifacts WHERE user_id = $1 ORDER BY id", [userId]);
    const chunks = await pool.query("SELECT * FROM resume_chunks WHERE user_id = $1 ORDER BY id", [userId]);
    return { cv: cv.rows, documents: documents.rows, sources: sources.rows, chunks: chunks.rows };
  }

  async function startRun(taskType: AgentTaskType, content: string, attachmentMaterial?: (runId: string) => unknown) {
    const runtime = getDurableAgentRuntime();
    const principal = { userId };
    const created = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null,
      taskType, agentId: "resume", input: { content }, contract: buildContractForTask(taskType, content) });
    const worker = await runtime.claimNextRun({ workerId: "fix01-worker", leaseMs: 120_000, now: new Date(Date.now() + 1000) });
    expect(worker?.id).toBe(created.run.id);
    await runtime.saveCheckpoint({ runId: worker!.id, workerId: worker!.ownerId!, fencingToken: worker!.fencingToken,
      boundary: "intent_resolved", context: { latestInput: content, conversationMessages: [{ id: "material-source", role: "user", content }], attachmentMaterial: attachmentMaterial?.(worker!.id) },
      plan: {}, budgets: {}, factRefs: [] });
    return { principal, runId: worker!.id, workerId: worker!.ownerId!, fencingToken: worker!.fencingToken,
      allowlist: ["import_resume", "save_reference_resume"] };
  }

  async function approve(input: Parameters<typeof executeGovernedRuntimeTool>[0]) {
    const runtime = getDurableAgentRuntime();
    const pending = await executeGovernedRuntimeTool(input);
    expect(pending.attempt.status, pending.attempt.result?.error).toBe("waiting_user");
    const gateId = String(pending.attempt.result?.uiPayload?.gateId);
    await runtime.respondGate(input.principal, gateId, randomUUID(), "approved");
    const resumed = await runtime.claimNextRun({ workerId: input.workerId, leaseMs: 120_000, now: new Date(Date.now() + 1000) });
    return { ...input, fencingToken: resumed!.fencingToken };
  }

  it("rejects an unscoped direct service import before model execution or canonical writes", async () => {
    const before = await canonicalState();
    await expect(importResumeTextForAgent({ userId }, { text })).rejects.toThrow(/授权/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("imports the user's own source after exact approval and replays without creating another version", async () => {
    const runtime = getDurableAgentRuntime();
    const principal = { userId };
    const content = "将下面这份本人简历导入正式CV：\n" + text;
    const created = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null,
      taskType: "resume_edit", agentId: "resume", input: { content }, contract: buildContractForTask("resume_edit", content) });
    const worker = await runtime.claimNextRun({ workerId: "fix01-worker", leaseMs: 120_000, now: new Date(Date.now() + 1000) });
    expect(worker?.id).toBe(created.run.id);
    await runtime.saveCheckpoint({ runId: worker!.id, workerId: worker!.ownerId!, fencingToken: worker!.fencingToken,
      boundary: "intent_resolved", context: { latestInput: content, conversationMessages: [{ id: "own-source", role: "user", content }] },
      plan: {}, budgets: {}, factRefs: [] });
    const input = { principal, runId: worker!.id, workerId: worker!.ownerId!, fencingToken: worker!.fencingToken,
      toolName: "import_resume", args: { text, source: "paste" }, allowlist: ["import_resume"] };
    const before = await canonicalState();
    const pending = await executeGovernedRuntimeTool(input);
    expect(pending.attempt.status).toBe("waiting_user");
    expect(await canonicalState()).toEqual(before);
    const gateId = String(pending.attempt.result?.uiPayload?.gateId);
    const gate = await pool.query("SELECT request_json FROM agent_run_gates WHERE id = $1", [gateId]);
    expect(gate.rows[0].request_json.args).toMatchObject({ source_artifact_id: "own-source", subject: "self", source_hash: expect.any(String) });
    await runtime.respondGate(principal, gateId, randomUUID(), "approved");
    const resumed = await runtime.claimNextRun({ workerId: "fix01-worker", leaseMs: 120_000, now: new Date(Date.now() + 1000) });
    const approvedInput = { ...input, fencingToken: resumed!.fencingToken };
    const result = await executeGovernedRuntimeTool(approvedInput);
    expect(result.attempt.result).toMatchObject({ success: true, data: { persisted: { status: "active", readBackVerified: true } } });
    expect(result.attempt.result?.binding).toMatchObject({ argsHash: result.attempt.argsHash,
      requestedArgsHash: createHash("sha256").update(JSON.stringify({ source: "paste", text })).digest("hex") });
    expect(result.attempt.result?.binding?.requestedArgsHash).not.toBe(result.attempt.argsHash);
    const frozenReplay = await executeGovernedRuntimeTool({ ...approvedInput, args: gate.rows[0].request_json.args });
    expect(frozenReplay.attempt.id).toBe(result.attempt.id);
    expect(frozenReplay.attempt.result?.success).toBe(true);
    const after = await canonicalState();
    expect(after.documents).toHaveLength(1);
    expect(after.sources).toHaveLength(1);
    expect(after.sources[0].raw_text).toBe(text);
    expect(after.cv[0].data_json.activeVersion).toBe("v1");
    expect(after.cv[0].data_json.versions.cv_a1).toEqual(before.cv[0].data_json.versions.cv_a1);
    await pool.query("UPDATE agent_tool_attempts SET status = 'reconciling', effect_state = 'unknown', result_json = $2::jsonb WHERE id = $1", [result.attempt.id,
      JSON.stringify({ success: false, data: null, error: "fixture: receipt lost after commit", errorCategory: "transient" })]);
    const recovered = await executeGovernedRuntimeTool(approvedInput);
    expect(recovered.attempt, JSON.stringify(recovered.observation)).toMatchObject({ id: result.attempt.id, status: "succeeded", effectState: "verified" });
    expect((await executeGovernedRuntimeTool(approvedInput)).attempt.id).toBe(result.attempt.id);
    expect(await canonicalState()).toEqual(after);
  });

  it("saves a third-party reference with source identity while preserving every canonical record", async () => {
    const context = await startRun("reference_resume_save", "保存这份第三方参考简历，不要写入我的简历：\n" + text);
    const before = await canonicalState();
    const input = await approve({ ...context, toolName: "save_reference_resume", args: {
      resume_text: text, role_category: "product_manager", visibility: "private", name: "同名参考", source_artifact_id: "material-source",
    } });
    const result = await executeGovernedRuntimeTool(input);
    expect(result.attempt.result, result.attempt.result?.error).toMatchObject({ success: true });
    const references = await pool.query("SELECT * FROM reference_resumes WHERE user_id = $1", [userId]);
    expect(references.rows).toHaveLength(1);
    expect(references.rows[0].metadata_json.sourceBinding).toMatchObject({
      ownerUserId: userId, runId: context.runId, subject: "third_party", sourceArtifactId: "material-source",
    });
    expect(references.rows[0].raw_text).toContain(sections.experience);
    await pool.query("UPDATE agent_tool_attempts SET status = 'reconciling', effect_state = 'unknown', result_json = '{}'::jsonb WHERE id = $1", [result.attempt.id]);
    const recovered = await executeGovernedRuntimeTool(input);
    expect(recovered.attempt).toMatchObject({ id: result.attempt.id, status: "succeeded", effectState: "verified" });
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(1);
    expect(await canonicalState()).toEqual(before);
  });

  it("parses source material without authorizing or performing any CV or reference writes", async () => {
    const before = await canonicalState();
    const parsed = await registry.execute("parse_resume", { text });
    expect(parsed, parsed.error).toMatchObject({ success: true, data: { sections } });
    expect(await canonicalState()).toEqual(before);
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(0);
  });

  it.each([
    ["reference-only task", "reference_resume_save", {}],
    ["fabricated material", "resume_edit", { text: text.replace("许遥", "另一个人") }],
    ["forged subject", "resume_edit", { subject: "third_party" }],
    ["wrong source ID", "resume_edit", { source_artifact_id: "another-source" }],
    ["wrong source hash", "resume_edit", { source_hash: "forged-hash" }],
  ] as const)("rejects %s without changing any canonical record", async (_label, taskType, patch) => {
    const context = await startRun(taskType, "当前材料：\n" + text);
    const before = await canonicalState();
    const result = await executeGovernedRuntimeTool({ ...context, toolName: "import_resume", args: { text, source: "paste", ...patch } });
    expect(result.attempt.result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("denies direct tool calls without approval or with a foreign owner or stale worker", async () => {
    const context = await startRun("resume_edit", "导入本人简历：\n" + text);
    const before = await canonicalState();
    for (const changedContext of [context, { ...context, principal: { userId: "foreign-owner" } }, { ...context, fencingToken: 0 }]) {
      const result = await importResume.handler({ text, source: "paste" }, changedContext);
      expect(result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("keeps the original CV active when imported source read-back fails", async () => {
    const context = await startRun("resume_edit", "导入本人简历：\n" + text);
    const input = await approve({ ...context, toolName: "import_resume", args: { text, source: "paste" } });
    await pool.query(`CREATE OR REPLACE FUNCTION fix01_corrupt_source() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN UPDATE resume_source_artifacts SET source_hash = 'fixture-corruption' WHERE id = NEW.id; RETURN NEW; END $$`);
    await pool.query("CREATE TRIGGER fix01_corrupt_source AFTER INSERT ON resume_source_artifacts FOR EACH ROW EXECUTE FUNCTION fix01_corrupt_source()");
    try {
      const result = await executeGovernedRuntimeTool(input);
      expect(result.attempt.result).toMatchObject({ success: false });
      const state = await canonicalState();
      expect(state.cv[0].data_json.activeVersion).toBe("cv_a1");
      expect(state.documents[0].status).toBe("pending");
      const replay = await executeGovernedRuntimeTool(input);
      expect(replay.attempt).toMatchObject({ status: "reconciling", effectState: "unknown" });
      expect(await canonicalState()).toEqual(state);
    } finally {
      await pool.query("DROP TRIGGER fix01_corrupt_source ON resume_source_artifacts");
      await pool.query("DROP FUNCTION fix01_corrupt_source()");
    }
  });

  it("does not reuse an approval after import parameters change", async () => {
    const context = await startRun("resume_edit", "导入本人简历：\n" + text);
    const before = await canonicalState();
    const input = await approve({ ...context, toolName: "import_resume", args: { text, source: "paste" } });
    const changed = await executeGovernedRuntimeTool({ ...input, args: { ...input.args, source: "email" } });
    expect(changed.attempt.status).toBe("waiting_user");
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("preserves a denied gate across replay and rejects a foreign owner's gate response", async () => {
    const runtime = getDurableAgentRuntime();
    const context = await startRun("resume_edit", "导入本人简历：\n" + text);
    const input = { ...context, toolName: "import_resume", args: { text, source: "paste" } };
    const before = await canonicalState();
    const pending = await executeGovernedRuntimeTool(input);
    const gateId = String(pending.attempt.result?.uiPayload?.gateId);
    await expect(runtime.respondGate({ userId: "foreign-owner" }, gateId, randomUUID(), "approved")).rejects.toThrow("not found");
    await runtime.respondGate(context.principal, gateId, randomUUID(), "denied");
    const worker = await runtime.claimNextRun({ workerId: input.workerId, leaseMs: 120_000, now: new Date(Date.now() + 1000) });
    const denied = await executeGovernedRuntimeTool({ ...input, fencingToken: worker!.fencingToken });
    expect(denied.attempt.status).toBe("denied");
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("keeps the explicit CV-page import available without an Agent Run gate", async () => {
    const result = await importResumeTextForAgent({ userId }, { text }, { authorization: { entryPoint: "cv_page" } });
    expect(result.persisted).toMatchObject({ status: "active", readBackVerified: true });
    const state = await canonicalState();
    expect(state.cv[0].data_json.activeVersion).toBe(result.persisted.versionId);
    expect(state.sources[0].raw_text).toBe(text);
  });

  it("allows a separately approved import of a source previously imported on the CV page or another run", async () => {
    await importResumeTextForAgent({ userId }, { text }, { authorization: { entryPoint: "cv_page" } });
    for (const expectedDocuments of [2, 3]) {
      const context = await startRun("resume_edit", "重新导入这份本人简历：\n" + text);
      const input = await approve({ ...context, toolName: "import_resume", args: { text, source: "paste" } });
      const result = await executeGovernedRuntimeTool(input);
      expect(result.attempt.result, result.attempt.result?.error).toMatchObject({ success: true, data: { persisted: { status: "active" } } });
      const state = await canonicalState();
      expect(state.documents).toHaveLength(expectedDocuments);
      expect(state.sources.find(source => source.extraction_json.sourceBinding?.runId === context.runId)).toBeDefined();
      expect((await executeGovernedRuntimeTool(input)).attempt.id).toBe(result.attempt.id);
      expect(await canonicalState()).toEqual(state);
      const runtime = getDurableAgentRuntime();
      await runtime.transitionRun({ runId: input.runId, workerId: input.workerId, fencingToken: input.fencingToken, nextStatus: "verifying" });
      await runtime.transitionRun({ runId: input.runId, workerId: input.workerId, fencingToken: input.fencingToken, nextStatus: "succeeded" });
    }
  });

  it.each([
    { visibility: "team" as const },
    { roleCategory: "backend" },
    { name: "未经批准的名字" },
    { notes: "未经批准的备注" },
    { tags: ["未经批准的标签"] },
  ])("rejects a direct reference service write whose details differ from its approval: %j", async (patch) => {
    const context = await startRun("reference_resume_save", "保存第三方参考简历：\n" + text);
    const input = await approve({ ...context, toolName: "save_reference_resume", args: {
      resume_text: text, role_category: "product_manager", name: "私有参考", visibility: "private", notes: "", tags: [],
    } });
    const args = await bindResumeMaterialToolArgs(input.principal, "save_reference_resume", input.args, input);
    const before = await canonicalState();
    await expect(saveReferenceResumeForAgent(input.principal, {
      resumeText: text, roleCategory: "product_manager", name: "私有参考", visibility: "private", notes: "", tags: [], ...patch,
    }, { authorization: { entryPoint: "agent_run", context: input, args } })).rejects.toThrow(/审批参数/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(0);
  });

  it("rejects a direct import service write whose source label differs from its approval", async () => {
    const context = await startRun("resume_edit", "导入本人简历：\n" + text);
    const input = await approve({ ...context, toolName: "import_resume", args: { text, source: "paste" } });
    const args = await bindResumeMaterialToolArgs(input.principal, "import_resume", input.args, input);
    const before = await canonicalState();
    await expect(importResumeTextForAgent(input.principal, { text, source: "image_ocr" }, {
      authorization: { entryPoint: "agent_run", context: input, args },
    })).rejects.toThrow(/审批参数/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await canonicalState()).toEqual(before);
  });

  it("reconciles a lost receipt after a new run reuses an already saved reference", async () => {
    const args = { resume_text: text, role_category: "product_manager", name: "复用参考", visibility: "private" };
    const first = await startRun("reference_resume_save", "保存第三方参考简历：\n" + text);
    const approvedFirst = await approve({ ...first, toolName: "save_reference_resume", args });
    const firstResult = await executeGovernedRuntimeTool(approvedFirst);
    expect(firstResult.attempt.result?.success).toBe(true);
    const runtime = getDurableAgentRuntime();
    await runtime.transitionRun({ runId: first.runId, workerId: first.workerId, fencingToken: approvedFirst.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: first.runId, workerId: first.workerId, fencingToken: approvedFirst.fencingToken, nextStatus: "succeeded" });
    const second = await startRun("reference_resume_save", "保存同一份第三方参考简历：\n" + text);
    const approvedSecond = await approve({ ...second, toolName: "save_reference_resume", args });
    const secondResult = await executeGovernedRuntimeTool(approvedSecond);
    expect(secondResult.attempt.result, secondResult.attempt.result?.error).toMatchObject({ success: true });
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(1);
    await pool.query("UPDATE agent_tool_attempts SET status = 'reconciling', effect_state = 'unknown', result_json = '{}'::jsonb WHERE id = $1", [secondResult.attempt.id]);
    const recovered = await executeGovernedRuntimeTool(approvedSecond);
    expect(recovered.attempt).toMatchObject({ id: secondResult.attempt.id, status: "succeeded", effectState: "verified" });
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(1);
  });

  it("reconciles the exact approved reference when the same source is saved with different names", async () => {
    const context = await startRun("reference_resume_save", "保存第三方参考简历：\n" + text);
    const first = await approve({ ...context, toolName: "save_reference_resume", args: {
      resume_text: text, role_category: "product_manager", name: "第一份参考", visibility: "private",
    } });
    const firstResult = await executeGovernedRuntimeTool(first);
    expect(firstResult.attempt.result?.success).toBe(true);
    const second = await approve({ ...first, args: { ...first.args, name: "第二份参考" } });
    const secondResult = await executeGovernedRuntimeTool(second);
    expect(secondResult.attempt.result?.data).toMatchObject({ name: "第二份参考" });
    await pool.query("UPDATE agent_tool_attempts SET status = 'reconciling', effect_state = 'unknown', result_json = '{}'::jsonb WHERE id = $1", [secondResult.attempt.id]);
    const recovered = await executeGovernedRuntimeTool(second);
    expect(recovered.attempt).toMatchObject({ status: "succeeded", result: { data: { name: "第二份参考" } } });
    expect((await pool.query("SELECT id FROM reference_resumes WHERE user_id = $1", [userId])).rows).toHaveLength(2);
  });

  it("keeps two same-named reference sources distinct even when a parser returns identical sections", async () => {
    const context = await startRun("reference_resume_save", "保存第三方参考简历：\n" + text);
    const before = await canonicalState();
    const first = await approve({ ...context, toolName: "save_reference_resume", args: {
      resume_text: text, role_category: "product_manager", name: "许遥参考",
    } });
    expect((await executeGovernedRuntimeTool(first)).attempt.result?.success).toBe(true);
    const runtime = getDurableAgentRuntime();
    const current = await runtime.getLatestCheckpoint(context.principal, context.runId);
    const secondText = text.replace("5天降低到2天", "8天降低到3天");
    await runtime.saveCheckpoint({ runId: context.runId, workerId: first.workerId, fencingToken: first.fencingToken,
      boundary: "intent_resolved", context: { ...current!.context, conversationMessages: [
        ...current!.context.conversationMessages as object[], { id: "second-source", role: "user", content: "另存这一份同名参考：\n" + secondText },
      ] }, plan: {}, budgets: {}, factRefs: [] });
    const second = await approve({ ...first, args: { ...first.args, resume_text: secondText, source_artifact_id: "second-source" } });
    expect((await executeGovernedRuntimeTool(second)).attempt.result?.success).toBe(true);
    const references = await pool.query("SELECT name, metadata_json FROM reference_resumes WHERE user_id = $1", [userId]);
    expect(references.rows).toHaveLength(2);
    expect(new Set(references.rows.map((row) => row.name)).size).toBe(2);
    expect(references.rows.map((row) => row.metadata_json.sourceText)).toEqual(expect.arrayContaining([text, secondText]));
    expect(await canonicalState()).toEqual(before);
  });

  it("saves the selected second image source and rejects swapping the original image set", async () => {
    const images = ["data:image/png;base64,Zmlyc3Q=", "data:image/png;base64,c2Vjb25k"];
    const hash = createHash("sha256").update(images[1]).digest("hex");
    const context = await startRun("reference_resume_save", "把第二张图片保存为第三方参考简历", (runId) => ({
      id: "second-image", userId, runId, sourceHash: hash, sourceImages: images, images: [images[1]],
      intake: { documentType: "resume", quality: "clear", confidence: 1, extractedText: text },
    }));
    const before = await canonicalState();
    const input = await approve({ ...context, toolName: "save_reference_resume", args: {
      resume_text: text, role_category: "product_manager", name: "图片参考", source_artifact_id: "second-image",
    } });
    const result = await executeGovernedRuntimeTool(input);
    expect(result.attempt.result, result.attempt.result?.error).toMatchObject({ success: true });
    const reference = await pool.query("SELECT metadata_json FROM reference_resumes WHERE user_id = $1", [userId]);
    expect(reference.rows[0].metadata_json.sourceBinding).toMatchObject({ sourceArtifactId: "second-image", sourceHash: hash, subject: "third_party" });
    const swapped = await executeGovernedRuntimeTool({ ...input, args: { ...input.args, originalImages: images } });
    expect(swapped.attempt.result).toMatchObject({ success: false, errorCategory: "policy_denied" });
    expect(await canonicalState()).toEqual(before);
  });
});
