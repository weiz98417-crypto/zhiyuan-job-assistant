import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeSections } from "@/lib/resume/document";
import type { CVData } from "@/types";

const connectionString = process.env.FIX08_DATABASE_URL;
const databaseName = `fix08_resume_${randomUUID().replaceAll("-", "")}`;
const sourceSections: ResumeSections = {
  summary: "许遥，求职方向为产品经理。",
  experience: "在示例公司协助需求分析和用户访谈，参与产品验收，没有独立主导项目。",
  projects: "参与周报查询改进，使用SQL核验数据，团队周报耗时从5小时缩短到2小时。",
  education: "示例大学本科，信息管理专业。",
  skills: "使用SQL进行查询和复核，正在学习React，不会Python。",
};
let modelSections: ResumeSections;
let imageEntities = false;
let admin: Pool | undefined;
let independent: Pool | undefined;
let application: typeof import("@/lib/postgres") | undefined;
let repositories: import("@/lib/data-repositories").DataRepositories;
let created = false;
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  vi.restoreAllMocks();
  try {
    await independent?.end();
    if (application) await (await import("@/lib/server/profile-capture-lifecycle")).closeProfileCaptureScopePool();
    await application?.getPostgresPool().end();
  } finally {
    try {
      if (created && /^fix08_resume_[a-f0-9]{32}$/.test(databaseName)) await admin!.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    } finally { await admin?.end(); vi.unstubAllEnvs(); }
  }
}

describe.skipIf(!connectionString)("FIX-08 canonical CV version and intake integrity", () => {
  beforeAll(async () => {
    const target = new URL(connectionString!);
    if (target.hostname !== "127.0.0.1" || target.port !== "45441" || target.pathname !== "/postgres") {
      throw new Error("FIX-08 requires the dedicated local PostgreSQL fixture on 45441");
    }
    try {
      admin = new Pool({ connectionString: target.toString(), max: 1 });
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      created = true;
      target.pathname = `/${databaseName}`;
      independent = new Pool({ connectionString: target.toString(), max: 4 });
      await independent.query(readFileSync("src/lib/postgres-schema.sql", "utf8"));
      await independent.query("UPDATE memory_runtime_gates SET state='open',reason='synthetic FIX-08 fixture'");
      vi.stubEnv("DB_DRIVER", "postgres"); vi.stubEnv("DATABASE_URL", target.toString());
      vi.stubEnv("POSTGRES_MAX_CONNECTIONS", "4"); vi.stubEnv("DEEPSEEK_API_KEY", "synthetic-fix08-provider");
      vi.stubEnv("MEMORY_SESSION_PROVIDER", "postgres");
      application = await import("@/lib/postgres");
      repositories = (await import("@/lib/data-repositories")).getDataRepositories();
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (!String(url).includes("deepseek.com")) throw new Error("Unexpected external request in FIX-08 fixture");
        return Response.json({ choices: [{ message: { content: JSON.stringify(imageEntities ? {
          ...modelSections, summary: "求职方向为产品经理。", name: "许遥", phone: "13800000000", email: "xuyao@example.test",
        } : modelSections) } }] });
      });
    } catch (error) { await cleanup(); throw error; }
  }, 40_000);
  beforeEach(() => { modelSections = { ...sourceSections }; imageEntities = false; });
  afterAll(cleanup);

  async function owner() {
    const principal = { userId: `fix08-${randomUUID()}` };
    await independent!.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES ($1,$1,'synthetic','FIX-08','active')", [principal.userId]);
    return principal;
  }

  async function importText(principal: { userId: string }) {
    const { importResumeTextForAgent } = await import("@/lib/server/resume-import-service");
    return importResumeTextForAgent(principal, { text: Object.values(modelSections).join("\n"), source: "paste" }, { authorization: { entryPoint: "cv_page" } });
  }

  it("allocates a fresh version after an archived intake was removed from the CV projection", async () => {
    const principal = await owner();
    const first = await importText(principal);
    await independent!.query("UPDATE resume_documents SET status='archived' WHERE user_id=$1", [principal.userId]);
    await repositories.cv.upsert(principal.userId, { activeVersion: "", versions: {} });
    modelSections.summary += "补充了一份新的本人履历。";
    const second = await importText(principal);
    expect(second.persisted.versionId).toBe("v2");
    expect(second.persisted.readBackVerified).toBe(true);
    const historical = await repositories.resumeDocuments.get(first.persisted.documentId, principal.userId);
    expect(historical).toMatchObject({ version_id: "v1", status: "archived" });
    expect((await repositories.resumeDocuments.getArtifact(first.persisted.documentId, principal.userId))?.raw_text).toContain(sourceSections.summary);
  });

  it("allows only one concurrent intake from the same complete CV snapshot without partial artifacts", async () => {
    const principal = await owner();
    const first = await importText(principal);
    const { buildResumeIntegrityEvidence, createResumeIntake } = await import("@/lib/resume/document");
    const rawText = Object.values(sourceSections).join("\n");
    const build = () => createResumeIntake({ userId: principal.userId, existingCvData: first.persisted.cvData,
      sections: sourceSections, rawText, sourceType: "paste", chunks: [], integrity: buildResumeIntegrityEvidence(rawText, sourceSections, 0) });
    const results = await Promise.allSettled([
      repositories.resumeDocuments.createIntake(build(), principal.userId),
      repositories.resumeDocuments.createIntake(build(), principal.userId),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ name: "CvWriteConflictError" });
    expect(await repositories.resumeDocuments.list(principal.userId)).toHaveLength(2);
    expect((await independent!.query("SELECT count(*)::int AS count FROM resume_source_artifacts WHERE user_id=$1", [principal.userId])).rows[0].count).toBe(2);
  });

  it("rejects an old write token even when later edits restore the same visible content", async () => {
    const principal = await owner();
    const first = await importText(principal);
    const original = first.persisted.cvData;
    const expected = { activeVersion: original.activeVersion, baseHash: "", writeToken: original.writeToken! };
    await repositories.cv.upsertIfCurrent(principal.userId, { ...original, versions: {
      ...original.versions, inactive: { ...original.versions[original.activeVersion], id: "inactive", label: "旧版补充" },
    } }, expected);
    await repositories.cv.upsert(principal.userId, original);
    await expect(repositories.cv.upsertIfCurrent(principal.userId, original, expected)).rejects.toMatchObject({ name: "CvWriteConflictError" });
  });

  it("reads a usable server write token despite canonical projection fields and rejects inactive-version races", async () => {
    const principal = await owner();
    await importText(principal);
    const { getAgentReadService } = await import("@/lib/agent/runtime/agent-read-service");
    const snapshot = await getAgentReadService().getCurrentResume(principal);
    expect(snapshot.writeToken).toMatch(/^fnv1a32:/);
    const expected = { activeVersion: String(snapshot.activeVersion), baseHash: "", writeToken: String(snapshot.writeToken) };
    const edits = await Promise.allSettled([
      repositories.cv.upsertIfCurrent(principal.userId, snapshot, expected),
      repositories.cv.upsertIfCurrent(principal.userId, snapshot, expected),
    ]);
    expect(edits.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect((edits.find((result) => result.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ name: "CvWriteConflictError" });
  });

  it("retains a manually created version and its source after reload, rename and switching versions", async () => {
    const principal = await owner();
    await importText(principal);
    const { getAgentReadService } = await import("@/lib/agent/runtime/agent-read-service");
    const read = () => getAgentReadService().getCurrentResume(principal, { includeSource: true });
    const snapshot = await read();
    const data = JSON.parse(JSON.stringify(snapshot));
    data.versions.v2 = { ...data.versions.v1, id: "v2", label: "手工副本", source: "manual" };
    delete data.versions.v2.documentId;
    data.activeVersion = "v2";
    await repositories.cv.upsertIfCurrent(principal.userId, data, { activeVersion: "v1", baseHash: "", writeToken: String(snapshot.writeToken) });
    const reloaded = await read();
    expect(reloaded.activeVersion).toBe("v2");
    expect(reloaded.resumeDocument).toMatchObject({ sourceText: expect.stringContaining(sourceSections.summary) });
    const renamed = JSON.parse(JSON.stringify(reloaded));
    renamed.versions.v2.label = "定向版本";
    await repositories.cv.upsertIfCurrent(principal.userId, renamed, { activeVersion: "v2", baseHash: "", writeToken: String(reloaded.writeToken) });
    const renameRead = await read();
    expect((renameRead.versions as CVData["versions"]).v2.label).toBe("定向版本");
    await repositories.cv.upsertIfCurrent(principal.userId, { ...renameRead, activeVersion: "v1" }, { activeVersion: "v2", baseHash: "", writeToken: String(renameRead.writeToken) });
    expect((await read()).activeVersion).toBe("v1");
  });

  it("rejects a manual version that would reuse an archived document ID", async () => {
    const principal = await owner();
    const first = await importText(principal);
    modelSections.summary += "第二份履历。";
    const second = await importText(principal);
    const documentsBefore = await repositories.resumeDocuments.get(second.persisted.documentId, principal.userId);
    await repositories.cv.upsert(principal.userId, first.persisted.cvData);
    const { getAgentReadService } = await import("@/lib/agent/runtime/agent-read-service");
    const snapshot = await getAgentReadService().getCurrentResume(principal);
    const data = JSON.parse(JSON.stringify(snapshot));
    data.versions.v2 = { ...data.versions.v1, id: "v2", label: "错误复用旧ID" };
    data.activeVersion = "v2";
    await expect(repositories.cv.upsertIfCurrent(principal.userId, data, { activeVersion: "v1", baseHash: "", writeToken: String(snapshot.writeToken) }))
      .rejects.toMatchObject({ name: "CvWriteConflictError" });
    const archived = await repositories.resumeDocuments.get(second.persisted.documentId, principal.userId);
    expect(archived).toMatchObject({ content_hash: documentsBefore!.content_hash, sections_json: documentsBefore!.sections_json, status: "archived" });
  });

  it("rejects intake activation if another write occurs after intake commit", async () => {
    const principal = await owner();
    const first = await importText(principal);
    const create = repositories.resumeDocuments.createIntake.bind(repositories.resumeDocuments);
    const factory = vi.spyOn(await import("@/lib/data-repositories"), "getDataRepositories").mockReturnValue(repositories);
    const spy = vi.spyOn(repositories.resumeDocuments, "createIntake").mockImplementation(async (input, userId) => {
      const receipt = await create(input, userId);
      const row = await repositories.cv.get(userId);
      const current = JSON.parse(row!.data_json);
      current.versions.v1.label = "导入期间的合法后续编辑";
      await repositories.cv.upsert(userId, current);
      return receipt;
    });
    modelSections.summary += "新的本人材料。";
    try {
      await expect(importText(principal)).rejects.toMatchObject({ name: "CvWriteConflictError" });
    } finally { spy.mockRestore(); factory.mockRestore(); }
    const current = JSON.parse((await repositories.cv.get(principal.userId))!.data_json);
    expect(current.activeVersion).toBe(first.persisted.versionId);
    expect(current.versions.v1.label).toBe("导入期间的合法后续编辑");
    expect((await repositories.resumeDocuments.list(principal.userId)).find((document) => document.version_id === "v2")?.status).toBe("pending");
  });

  async function claimExactRun(workerId: string, runId: string) {
    const { getDurableAgentRuntime } = await import("@/lib/agent/runtime/runtime-factory");
    const runtime = getDurableAgentRuntime();
    // A wake time written at PG microsecond precision can be ahead of the
    // caller's current millisecond. Workers poll an empty queue normally.
    // waitUntil retries only null; storage/authentication exceptions propagate.
    const claimed = await vi.waitUntil(() => runtime.claimNextRun({ workerId }), { timeout: 5_000, interval: 20 });
    // Never retry a mismatched, already-claimed Run: it is a real failure.
    expect(claimed.id).toBe(runId);
    return claimed;
  }

  async function approvedProposalAction(principal: { userId: string }, proposalId: string, toolName = "apply_resume_edit_proposal") {
    const { getDurableAgentRuntime } = await import("@/lib/agent/runtime/runtime-factory");
    const { executeGovernedRuntimeTool } = await import("@/lib/agent/runtime/governed-tool-runtime");
    const runtime = getDurableAgentRuntime();
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null,
      taskType: "resume_edit", agentId: "resume", input: { content: `${toolName} ${proposalId}` } });
    const claimed = await claimExactRun(`fix08-${randomUUID()}`, run.id);
    const input = { principal, runId: run.id, workerId: claimed!.ownerId!, fencingToken: claimed!.fencingToken,
      toolName, args: { proposalId }, allowlist: [toolName] };
    const waiting = await executeGovernedRuntimeTool(input);
    expect(waiting.attempt.status, waiting.attempt.result?.error).toBe("waiting_user");
    await runtime.respondGate(principal, String(waiting.attempt.result?.uiPayload?.gateId), randomUUID(), "approved");
    const resumed = await claimExactRun(input.workerId, run.id);
    const outcome = await executeGovernedRuntimeTool({ ...input, fencingToken: resumed!.fencingToken });
    await runtime.transitionRun({ runId: run.id, workerId: input.workerId, fencingToken: resumed!.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: run.id, workerId: input.workerId, fencingToken: resumed!.fencingToken, nextStatus: "succeeded" });
    return outcome;
  }

  it("keeps an approved Run queued before its wake instant and later claims that exact Run", async () => {
    const principal = await owner();
    const { getDurableAgentRuntime } = await import("@/lib/agent/runtime/runtime-factory");
    const runtime = getDurableAgentRuntime();
    const workerId = `fix08-clock-${randomUUID()}`;
    const { run } = await runtime.createRun(principal, { requestId: randomUUID(), conversationId: null,
      taskType: "resume_edit", agentId: "resume", input: { content: "claim boundary fixture" } });
    const claimed = await claimExactRun(workerId, run.id);
    const gate = await runtime.openGate({ runId: run.id, workerId, fencingToken: claimed.fencingToken,
      toolName: "apply_resume_edit_proposal", risk: "write", scopeHash: randomUUID(), request: { purpose: "claim timing fixture" } });
    const approved = await runtime.respondGate(principal, gate.id, randomUUID(), "approved");
    expect(approved.status).toBe("approved");
    const beforeWake = new Date(Date.parse(approved.resolvedAt!) - 1);
    expect(await runtime.claimNextRun({ workerId, now: beforeWake })).toBeNull();
    expect((await independent!.query("SELECT status FROM agent_runs WHERE id=$1 AND user_id=$2", [run.id, principal.userId])).rows[0].status).toBe("queued");
    const resumed = await claimExactRun(workerId, run.id);
    expect(resumed.fencingToken).toBeGreaterThan(claimed.fencingToken);
    await runtime.transitionRun({ runId: run.id, workerId, fencingToken: resumed.fencingToken, nextStatus: "verifying" });
    await runtime.transitionRun({ runId: run.id, workerId, fencingToken: resumed.fencingToken, nextStatus: "succeeded" });
    expect((await independent!.query("SELECT status FROM agent_runs WHERE id=$1 AND user_id=$2", [run.id, principal.userId])).rows[0].status).toBe("succeeded");
  });

  it("applies an approved proposal into a new durable version while retaining the original document and source", async () => {
    const principal = await owner();
    const imported = await importText(principal);
    const originalDocument = await repositories.resumeDocuments.get(imported.persisted.documentId, principal.userId);
    const { createResumeEditProposalForUser } = await import("@/lib/server/resume-edit-proposal-service");
    const proposal = await createResumeEditProposalForUser(principal, { sectionId: "skills",
      proposedContent: "SQL：用于数据查询和复核；React正在学习中，尚不会Python。" });
    const applied = await approvedProposalAction(principal, proposal.id);
    expect(applied.attempt.result?.success, applied.attempt.result?.error).toBe(true);
    const cv = JSON.parse((await repositories.cv.get(principal.userId))!.data_json);
    expect(cv.activeVersion).toBe("v2");
    expect(cv.versions.v1).toEqual(imported.persisted.cvData.versions.v1);
    expect(cv.versions.v2.sections.find((section: { id: string }) => section.id === "skills").content).toBe(proposal.proposedContent);
    expect(await repositories.resumeDocuments.get(imported.persisted.documentId, principal.userId)).toMatchObject({
      status: "archived", content_hash: originalDocument!.content_hash, sections_json: originalDocument!.sections_json,
    });
    const activeDocument = await repositories.resumeDocuments.getActive(principal.userId);
    expect(activeDocument).toMatchObject({ version_id: "v2", status: "active" });
    expect((await repositories.resumeDocuments.getArtifact(activeDocument!.id, principal.userId))?.raw_text).toContain(sourceSections.summary);
    expect(applied.attempt.result?.uiPayload).toMatchObject({ proposal: { id: proposal.id, appliedVersion: "v2" } });
  }, 30_000);

  it("does not reconcile an original-source import to its edited descendant", async () => {
    const principal = await owner();
    const imported = await importText(principal);
    const { createResumeEditProposalForUser } = await import("@/lib/server/resume-edit-proposal-service");
    const proposal = await createResumeEditProposalForUser(principal, { sectionId: "skills",
      proposedContent: "SQL：用于数据查询和复核；React正在学习中，尚不会Python。" });
    expect((await approvedProposalAction(principal, proposal.id)).attempt.result?.success).toBe(true);
    const replay = await importText(principal);
    expect(replay.persisted.documentId).toBe(imported.persisted.documentId);
    expect(replay.sections.skills).toBe(sourceSections.skills);
  }, 30_000);

  it.each(["png", "jpg", "webp"])("preserves distinct %s originals and personal entities when recognized text matches", async (extension) => {
    const principal = await owner();
    imageEntities = true;
    const { importResumeDocumentForAgent } = await import("@/lib/server/resume-import-service");
      const firstBytes = Buffer.from(`synthetic-${extension}-source-one`);
      const secondBytes = Buffer.from(`synthetic-${extension}-source-two`);
      const run = (buffer: Buffer) => importResumeDocumentForAgent(principal, { buffer, filename: `resume.${extension}` }, { authorization: { entryPoint: "cv_page" } });
      const first = await run(firstBytes);
      const second = await run(secondBytes);
      expect(second.persisted.documentId).not.toBe(first.persisted.documentId);
      expect(second.sections.summary).toContain("许遥");
      expect(second.sections.summary).toContain("13800000000");
      expect(second.sections.summary).toContain("xuyao@example.test");
      expect(second.persisted.status).toBe("pending");
      const artifact = await repositories.resumeDocuments.getArtifact(second.persisted.documentId, principal.userId);
      expect(artifact?.original_base64).toBe(secondBytes.toString("base64"));
      expect((await run(secondBytes)).persisted.documentId).toBe(second.persisted.documentId);
  });

  it("reloads an applied proposal, rolls it back as a new version and replays without overwriting later work", async () => {
    const principal = await owner();
    const imported = await importText(principal);
    const { createResumeEditProposalForUser, rollbackResumeEditProposalForUser } = await import("@/lib/server/resume-edit-proposal-service");
    const proposal = await createResumeEditProposalForUser(principal, { sectionId: "skills",
      proposedContent: "SQL：用于数据查询和复核；React正在学习中，尚不会Python。" });
    expect((await approvedProposalAction(principal, proposal.id)).attempt.result?.success).toBe(true);
    const savedApplied = JSON.parse((await repositories.cv.get(principal.userId))!.data_json);
    const reloaded = (await repositories.resumeEditProposals.listByStatus(principal.userId, "applied"))[0];
    expect(reloaded).toMatchObject({ id: proposal.id, applied_version: "v2" });
    const rolledBack = await approvedProposalAction(principal, reloaded.id, "rollback_resume_edit_proposal");
    expect(rolledBack.attempt.result?.success, rolledBack.attempt.result?.error).toBe(true);
    const restored = JSON.parse((await repositories.cv.get(principal.userId))!.data_json);
    expect(restored.activeVersion).toBe("v3");
    expect(restored.versions.v1).toEqual(imported.persisted.cvData.versions.v1);
    expect(restored.versions.v2).toEqual(savedApplied.versions.v2);
    expect(restored.versions.v3.sections).toEqual(imported.persisted.cvData.versions.v1.sections);
    await repositories.cv.upsert(principal.userId, { ...restored, activeVersion: "v2" });
    const later = (await repositories.cv.get(principal.userId))!.data_json;
    expect((await rollbackResumeEditProposalForUser(principal, proposal.id)).readBackVerified).toBe(true);
    expect((await repositories.cv.get(principal.userId))!.data_json).toBe(later);
  }, 30_000);

  it("rejects rollback after a later edit even if visible content is restored", async () => {
    const principal = await owner();
    await importText(principal);
    const { createResumeEditProposalForUser, rollbackResumeEditProposalForUser } = await import("@/lib/server/resume-edit-proposal-service");
    const proposal = await createResumeEditProposalForUser(principal, { sectionId: "skills",
      proposedContent: "SQL：用于数据查询和复核；React正在学习中，尚不会Python。" });
    expect((await approvedProposalAction(principal, proposal.id)).attempt.result?.success).toBe(true);
    const applied = JSON.parse((await repositories.cv.get(principal.userId))!.data_json);
    await repositories.cv.upsert(principal.userId, { ...applied, activeVersion: "v1" });
    await repositories.cv.upsert(principal.userId, applied);
    const before = await repositories.cv.get(principal.userId);
    await expect(rollbackResumeEditProposalForUser(principal, proposal.id)).rejects.toMatchObject({ code: "base_version_conflict" });
    expect(await repositories.cv.get(principal.userId)).toEqual(before);
    expect(await repositories.resumeEditProposals.get(proposal.id, principal.userId)).toMatchObject({ status: "applied" });
  }, 30_000);
});
