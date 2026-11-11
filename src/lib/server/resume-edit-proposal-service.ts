import { createHash } from "node:crypto";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import {
  parseCvDataJson,
  resumeEditProposalToDTO,
  snapshotResumeEditProposal,
  type ResumeEditProposalDTO,
  type ResumeEditProposalSnapshot,
} from "@/lib/agent/resume-edit-proposals";
import {
  validateResumeSectionContent,
  type ResumeSectionId,
} from "@/lib/agent/resume-save-guard";
import { stableContentHash } from "@/lib/agent/verified-action";
import { recordPerceptionEvent } from "@/lib/server/perception-events";

const SECTION_IDS = new Set<ResumeSectionId>(["summary", "experience", "projects", "education", "skills"]);

export interface CreateResumeEditProposalInput {
  sectionId: ResumeSectionId;
  proposedContent: string;
  reason?: string;
  riskFlags?: string[];
  draftId?: string;
  expectedBaseHash?: string;
  expectedBaseVersion?: string;
  requestId?: string;
}

export interface CreatedResumeEditProposal extends ResumeEditProposalDTO {
  draftId?: string;
  artifactId?: string;
  readBackVerified: true;
}

export interface ResumeProposalReconciliation {
  state: "verified" | "not_executed" | "unknown";
  summary: string;
  data?: Record<string, unknown>;
}

export class ResumeProposalServiceError extends Error {
  constructor(
    public readonly code: "not_found" | "invalid_input" | "conflict" | "verification_failed",
    message: string,
  ) {
    super(message);
    this.name = "ResumeProposalServiceError";
  }
}

export async function createResumeEditProposalForUser(
  principal: ExecutionPrincipal,
  input: CreateResumeEditProposalInput,
): Promise<CreatedResumeEditProposal> {
  const repositories = getDataRepositories();
  const draft = input.draftId
    ? await repositories.resumeDrafts.get(input.draftId, principal.userId)
    : undefined;
  if (input.draftId && !draft) {
    // 票21 F33：模型常把 artifactId 当 draftId 传（两者共享哈希后缀）。回灌该 artifact 下的真实草稿 id，
    // 让调用方一次改对，而不是把参数错误升级成整条 Run 终态失败（票14：坏参数应回灌可重试）。
    const siblings = await repositories.resumeDrafts.listByArtifact(input.draftId, principal.userId).catch(() => []);
    const hint = siblings.length
      ? `传入的 "${input.draftId}" 是 artifactId 而非 draftId。该 artifact 下可用草稿：${siblings.map((item) => `${item.id}（${item.title}）`).join("；")}。请用其中一个 draftId 重试。`
      : `可用草稿 id 形如 draft_1_<hash>，请从 optimize_resume_section 返回的 draftIds 中取用。`;
    throw new ResumeProposalServiceError("not_found", `简历草稿不存在或不属于当前用户。${hint}`);
  }
  const draftContent = draft ? parseDraftContent(draft.content_json, draft.patches_json) : null;
  const sectionId = (draftContent?.sectionId || input.sectionId) as ResumeSectionId;
  const proposedContent = draftContent?.content || input.proposedContent;
  if (!SECTION_IDS.has(sectionId)) {
    throw new ResumeProposalServiceError("invalid_input", "无效的简历板块");
  }
  const validation = validateResumeSectionContent(sectionId, proposedContent);
  if (!validation.valid) {
    throw new ResumeProposalServiceError("invalid_input", validation.reason || "提案内容未通过校验");
  }
  const cvRow = await repositories.cv.get(principal.userId);
  const active = getActiveVersion(parseCvDataJson(cvRow?.data_json));
  if (!active) {
    throw new ResumeProposalServiceError("invalid_input", "CV 数据为空，请先在 CV 页面创建简历");
  }
  const section = active.version.sections?.find((item) => item.id === sectionId);
  if (!section) {
    throw new ResumeProposalServiceError("invalid_input", `找不到板块: ${sectionId}`);
  }
  const currentBaseHash = stableContentHash(active.version);
  const expectedBaseHash = draft?.base_hash || input.expectedBaseHash || "";
  const expectedBaseVersion = draft?.base_version || input.expectedBaseVersion || "";
  if (
    (expectedBaseVersion && expectedBaseVersion !== active.id)
    || (expectedBaseHash && expectedBaseHash !== currentBaseHash)
  ) {
    throw new ResumeProposalServiceError(
      "conflict",
      "简历已经发生变化，已阻止用旧上下文创建修改提案。请重新读取简历后再生成方案。",
    );
  }
  const proposalId = input.requestId
    ? deterministicProposalId(principal.userId, input.requestId)
    : undefined;
  if (proposalId) {
    const existing = await repositories.resumeEditProposals.get(proposalId, principal.userId);
    if (existing) {
      if (
        existing.section_id !== sectionId
        || existing.base_hash !== currentBaseHash
        || existing.proposed_content !== proposedContent
      ) {
        throw new ResumeProposalServiceError("conflict", "同一请求标识已绑定到不同的简历修改提案");
      }
      return {
        ...resumeEditProposalToDTO(existing),
        draftId: draft?.id,
        artifactId: draft?.artifact_id,
        readBackVerified: true,
      };
    }
  }
  const row = await repositories.resumeEditProposals.create({
    id: proposalId,
    sectionId,
    baseVersion: active.id,
    baseHash: currentBaseHash,
    originalContent: section.content || "",
    proposedContent,
    reason: (input.reason || (draft ? `selected_resume_draft:${draft.id}` : "")).slice(0, 1200),
    riskFlags: [
      ...(input.riskFlags || []),
      ...(draft ? ["persistent_draft"] : []),
      // Spec 30 / WP5：fact_gate_repair 感知指标数据源（复用 riskFlags，免加列）
      ...(draftContent?.provenanceRetried === true ? ["provenance_retried"] : []),
    ],
  }, principal.userId);
  if (draft) await repositories.resumeDrafts.updateStatus(draft.id, "selected", principal.userId);
  const readBack = await repositories.resumeEditProposals.get(row.id, principal.userId);
  if (
    !readBack
    || readBack.status !== "pending"
    || readBack.section_id !== sectionId
    || readBack.proposed_hash !== row.proposed_hash
    || readBack.proposed_content !== proposedContent
  ) {
    throw new ResumeProposalServiceError("verification_failed", "简历修改提案创建后读回校验失败");
  }
  return {
    ...resumeEditProposalToDTO(readBack),
    draftId: draft?.id,
    artifactId: draft?.artifact_id,
    readBackVerified: true,
  };
}

export async function freezeResumeEditProposalForUser(principal: ExecutionPrincipal, args: Record<string, unknown>) {
  const proposalId = String(args.proposalId || args.id || "").trim();
  const repositories = getDataRepositories();
  const proposal = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (!proposal) throw new ResumeProposalServiceError("not_found", "简历修改提案不存在或不属于当前用户");
  if (proposal.status !== "pending") throw new ResumeProposalServiceError("conflict", "提案不是待审批状态，请重新核对");
  const snapshot = { proposalId, ...snapshotResumeEditProposal(proposal) };
  if (Object.keys(args).some((key) => key !== "id" && !(key in snapshot))
    || Object.keys(snapshot).some((key) => args[key] !== undefined && args[key] !== snapshot[key as keyof typeof snapshot])
    || proposal.proposed_hash !== stableContentHash(proposal.proposed_content)) {
    throw new ResumeProposalServiceError("conflict", "提案参数或正文已变化，必须重新审阅并确认");
  }
  const active = getActiveVersion(parseCvDataJson((await repositories.cv.get(principal.userId))?.data_json));
  if (!active || active.id !== proposal.base_version || stableContentHash(active.version) !== proposal.base_hash) {
    throw new ResumeProposalServiceError("conflict", "简历已经发生变化，旧提案不能应用，请重新生成并确认");
  }
  return snapshot;
}

export async function applyResumeEditProposalForUser(
  principal: ExecutionPrincipal,
  proposalId: string,
  expected?: ResumeEditProposalSnapshot,
) {
  const repositories = getDataRepositories();
  const existing = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (existing?.status === "applied") {
    const cvRow = await repositories.cv.get(principal.userId);
    const readBackContent = findSectionContent(parseCvDataJson(cvRow?.data_json), existing.section_id, existing.applied_version);
    if (readBackContent !== existing.proposed_content) {
      throw new ResumeProposalServiceError("verification_failed", "CV read-back did not match applied proposal content.");
    }
    return {
      proposal: resumeEditProposalToDTO(existing),
      sectionId: existing.section_id,
      baseVersion: existing.base_version,
      baseHash: existing.base_hash,
      appliedHash: existing.proposed_hash,
      appliedVersion: existing.applied_version || undefined,
      previousContent: existing.original_content,
      appliedContent: existing.proposed_content,
      readBackVerified: true as const,
    };
  }
  const applied = await repositories.resumeEditProposals.apply(proposalId, principal.userId, expected);
  const cvRow = await repositories.cv.get(principal.userId);
  const readBackContent = findSectionContent(parseCvDataJson(cvRow?.data_json), applied.sectionId, applied.appliedVersion);
  if (readBackContent !== applied.appliedContent) {
    throw new ResumeProposalServiceError("verification_failed", "CV read-back did not match applied proposal content.");
  }
  // Spec 30 / WP5：fact_gate_repair——事实门拦截过的提案被用户应用（CEO 的「拦截→修复率」指标）
  const appliedFlags = (() => {
    try { return JSON.parse(applied.proposal.risk_flags_json || "[]") as string[]; } catch { return []; }
  })();
  if (appliedFlags.includes("provenance_retried")) {
    void recordPerceptionEvent(principal.userId, "fact_gate_repair", { proposalId, retried: true }).catch(() => undefined);
  }
  return {
    proposal: resumeEditProposalToDTO(applied.proposal),
    sectionId: applied.sectionId,
    baseVersion: applied.baseVersion,
    baseHash: applied.baseHash,
    appliedHash: applied.appliedHash,
    appliedVersion: applied.appliedVersion,
    previousContent: applied.previousContent,
    appliedContent: applied.appliedContent,
    readBackVerified: true as const,
  };
}

export async function discardResumeEditProposalForUser(
  principal: ExecutionPrincipal,
  proposalId: string,
) {
  const repositories = getDataRepositories();
  const existing = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (existing?.status === "discarded") {
    return { proposal: resumeEditProposalToDTO(existing), readBackVerified: true as const };
  }
  const discarded = await repositories.resumeEditProposals.discard(proposalId, principal.userId);
  const readBack = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (!readBack || readBack.status !== "discarded") {
    throw new ResumeProposalServiceError("verification_failed", "Proposal discard read-back did not match expected status.");
  }
  return {
    proposal: resumeEditProposalToDTO(readBack || discarded),
    readBackVerified: true as const,
  };
}

export async function rollbackResumeEditProposalForUser(
  principal: ExecutionPrincipal,
  proposalId: string,
) {
  const repositories = getDataRepositories();
  const existing = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (existing?.status === "rolled_back") {
    const cvRow = await repositories.cv.get(principal.userId);
    const readBackContent = findSectionContent(parseCvDataJson(cvRow?.data_json), existing.section_id, existing.rollback_version);
    if (readBackContent !== existing.original_content) {
      throw new ResumeProposalServiceError("verification_failed", "CV rollback read-back did not match restored content.");
    }
    return {
      proposal: resumeEditProposalToDTO(existing),
      sectionId: existing.section_id,
      baseVersion: existing.base_version,
      rollbackHash: existing.base_hash,
      rollbackVersion: existing.rollback_version || undefined,
      restoredContent: existing.original_content,
      replacedContent: existing.proposed_content,
      readBackVerified: true as const,
    };
  }
  const rollback = await repositories.resumeEditProposals.rollback(proposalId, principal.userId);
  const cvRow = await repositories.cv.get(principal.userId);
  const readBackContent = findSectionContent(parseCvDataJson(cvRow?.data_json), rollback.sectionId, rollback.rollbackVersion);
  if (readBackContent !== rollback.restoredContent) {
    throw new ResumeProposalServiceError("verification_failed", "CV rollback read-back did not match restored content.");
  }
  return {
    proposal: resumeEditProposalToDTO(rollback.proposal),
    sectionId: rollback.sectionId,
    baseVersion: rollback.baseVersion,
    rollbackHash: rollback.rollbackHash,
    rollbackVersion: rollback.rollbackVersion,
    restoredContent: rollback.restoredContent,
    replacedContent: rollback.replacedContent,
    readBackVerified: true as const,
  };
}

export async function reconcileResumeEditProposalForUser(
  principal: ExecutionPrincipal,
  proposalId: string,
  expectedStatus: "applied" | "discarded" | "rolled_back",
): Promise<ResumeProposalReconciliation> {
  const repositories = getDataRepositories();
  const proposal = await repositories.resumeEditProposals.get(proposalId, principal.userId);
  if (!proposal) return { state: "not_executed", summary: `简历修改提案 ${proposalId} 不存在` };
  if (proposal.status !== expectedStatus) {
    const knownNotExecuted = (
      (expectedStatus === "applied" && proposal.status === "pending")
      || (expectedStatus === "discarded" && proposal.status === "pending")
      || (expectedStatus === "rolled_back" && proposal.status === "applied")
    );
    return {
      state: knownNotExecuted ? "not_executed" : "unknown",
      summary: `简历修改提案 ${proposalId} 当前状态为 ${proposal.status}，预期为 ${expectedStatus}`,
    };
  }
  if (expectedStatus === "discarded") {
    return {
      state: "verified",
      summary: `简历修改提案 ${proposalId} 已废弃且读回一致`,
      data: { proposal: resumeEditProposalToDTO(proposal), readBackVerified: true },
    };
  }
  const cvRow = await repositories.cv.get(principal.userId);
  const expectedContent = expectedStatus === "applied"
    ? proposal.proposed_content
    : proposal.original_content;
  const readBackContent = findSectionContent(parseCvDataJson(cvRow?.data_json), proposal.section_id,
    expectedStatus === "applied" ? proposal.applied_version : proposal.rollback_version);
  if (readBackContent !== expectedContent) {
    return {
      state: "unknown",
      summary: `简历修改提案 ${proposalId} 状态已更新，但 CV 读回内容不一致`,
    };
  }
  return {
    state: "verified",
    summary: `简历修改提案 ${proposalId} 已${expectedStatus === "applied" ? "应用" : "回滚"}且读回一致`,
    data: {
      proposal: resumeEditProposalToDTO(proposal),
      sectionId: proposal.section_id,
      readBackVerified: true,
    },
  };
}

function getActiveVersion(cvData: Record<string, unknown>): {
  id: string;
  version: { sections?: Array<{ id?: string; content?: string }> };
} | null {
  const id = typeof cvData.activeVersion === "string" ? cvData.activeVersion : "";
  const versions = cvData.versions && typeof cvData.versions === "object" && !Array.isArray(cvData.versions)
    ? cvData.versions as Record<string, { sections?: Array<{ id?: string; content?: string }> }>
    : {};
  return id && Array.isArray(versions[id]?.sections) ? { id, version: versions[id] } : null;
}

function findSectionContent(cvData: Record<string, unknown>, sectionId: string, versionId?: string): string {
  if (versionId) {
    const versions = cvData.versions as Record<string, { sections?: Array<{ id?: string; content?: string }> }> | undefined;
    return versions?.[versionId]?.sections?.find((item) => item.id === sectionId)?.content || "";
  }
  const active = getActiveVersion(cvData);
  return active?.version.sections?.find((item) => item.id === sectionId)?.content || "";
}

function parseDraftContent(contentJson: string, patchesJson: string): { sectionId: string; content: string; provenanceRetried?: boolean } | null {
  try {
    const content = JSON.parse(contentJson || "{}") as Record<string, unknown>;
    if (typeof content.sectionId === "string" && typeof content.content === "string") {
      return {
        sectionId: content.sectionId,
        content: content.content,
        ...(content.provenanceRetried === true ? { provenanceRetried: true } : {}),
      };
    }
  } catch {
  }
  try {
    const patches = JSON.parse(patchesJson || "[]") as Array<Record<string, unknown>>;
    if (typeof patches[0]?.sectionId === "string" && typeof patches[0]?.proposedContent === "string") {
      return { sectionId: patches[0].sectionId as string, content: patches[0].proposedContent as string };
    }
  } catch {
  }
  return null;
}

function deterministicProposalId(userId: string, requestId: string): string {
  return `rep_${createHash("sha256").update(`${userId}:${requestId}`).digest("hex").slice(0, 32)}`;
}
