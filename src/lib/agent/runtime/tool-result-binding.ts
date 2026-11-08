import type { ToolResult } from "@/lib/agent/tools/types";
import type { ToolAttemptRecord } from "@/lib/agent/runtime/governed-tool-attempt";
import { hashToolInput } from "@/lib/agent/runtime/tool-attempt-identity";

export interface ToolResultBinding {
  attemptId: string;
  runId: string;
  userId: string;
  toolName: string;
  argsHash: string;
  requestedArgsHash?: string;
}

export function invalidToolReceipt(): ToolResult {
  return { success: false, data: null, error: "工具回执与本次调用或目标产物不一致，已停止使用该结果",
    errorCategory: "transient", recoverable: true, rawData: { receiptRejected: true, dispatchState: "unknown" } };
}

export async function bindToolResult(result: ToolResult, attempt: ToolAttemptRecord, requestedArgsHash?: string): Promise<ToolResult> {
  const binding: ToolResultBinding = { attemptId: attempt.id, runId: attempt.runId, userId: attempt.userId,
    toolName: attempt.toolName, argsHash: attempt.argsHash,
    ...(requestedArgsHash || result.binding?.requestedArgsHash ? { requestedArgsHash: requestedArgsHash || result.binding?.requestedArgsHash } : {}) };
  if (result.binding && hashToolInput({ ...result.binding, requestedArgsHash: undefined })
    !== hashToolInput({ ...binding, requestedArgsHash: undefined })) return { ...invalidToolReceipt(), binding };
  if (result.success) {
    try {
      if (!await hasExpectedArtifact(result, attempt)) return { ...invalidToolReceipt(), binding };
    } catch {
      return { ...invalidToolReceipt(), binding };
    }
  }
  return { ...result, binding };
}

async function hasExpectedArtifact(result: ToolResult, attempt: ToolAttemptRecord): Promise<boolean> {
  const data = record(result.data);
  const payload = result.uiPayload;
  const args = attempt.args || {};
  if (attempt.toolName === "download_report_pdf") {
    if (payload?.type !== "download" || data.reportNum !== Number(args.reportNum)
      || data.userId !== attempt.userId || data.readBackVerified !== true || data.contentType !== "application/pdf"
      || typeof data.artifactId !== "string" || typeof data.sha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(data.sha256) || Number(data.size) <= 4
      || data.downloadUrl !== `/api/agent/artifacts/${data.artifactId}`
      || hashToolInput({ ...payload, type: undefined }) !== hashToolInput({ ...data, type: undefined })) return false;
    const { readExportArtifact } = await import("@/lib/server/export-artifact-service");
    const artifact = await readExportArtifact({ userId: attempt.userId }, data.artifactId);
    if (!artifact || artifact.record.sha256 !== data.sha256 || artifact.bytes.length !== data.size
      || artifact.bytes.subarray(0, 5).toString("ascii") !== "%PDF-"
      || artifact.record.source?.type !== "jd_report" || artifact.record.source.reportNum !== data.reportNum
      || hashToolInput(data.source) !== hashToolInput(artifact.record.source)) return false;
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const { reportPdfSource } = await import("@/lib/server/report-pdf-source");
    const report = await getDataRepositories().reports.get(Number(data.reportNum), attempt.userId);
    return Boolean(report && artifact.record.source.snapshotHash === reportPdfSource(report).snapshotHash);
  }
  if (attempt.toolName === "generate_interview_questions") {
    if (payload?.type !== "interview_questions" || !Array.isArray(data.questions) || data.questions.length !== 1
      || !record(data.questions[0]).question || typeof record(data.questions[0]).question !== "string"
      || !String(record(data.questions[0]).question).trim()
      || hashToolInput(payload.questions) !== hashToolInput(data.questions)) return false;
    if (data.sessionId !== undefined) {
      if (!Number.isSafeInteger(Number(data.sessionId)) || Number(data.sessionId) <= 0 || data.readBackVerified !== true) return false;
      const { getCurrentInterviewQuestionForAgent } = await import("@/lib/server/interview-analysis-service");
      const current = await getCurrentInterviewQuestionForAgent({ userId: attempt.userId }, Number(data.sessionId));
      return Object.entries(current).every(([key, value]) => hashToolInput(data[key]) === hashToolInput(value))
        && Object.entries(payload).every(([key, value]) => key === "type"
          || data[key] !== undefined && hashToolInput(value) === hashToolInput(data[key]));
    }
    const seed = record(data.planSnapshotSeed);
    return ["jdText", "cvText", "company", "role"].every((key) => seed[key] === String(args[key] || ""))
      && seed.mode === (args.mode || "behavioral") && data.mode === seed.mode
      && ["company", "role"].every((key) => data[key] === String(args[key] || ""))
      && Object.entries(payload).every(([key, value]) => key === "type"
        || data[key] !== undefined && hashToolInput(value) === hashToolInput(data[key]));
  }
  if (attempt.toolName === "evaluate_jd_full") {
    if (payload && !["report_blocks", "jd_report"].includes(String(payload.type))) return false;
    if (!Number.isInteger(data.reportNum) || Number(data.reportNum) <= 0 || data.reportReadBackVerified !== true
      || data.jdReadBackVerified !== true || typeof data.jdText !== "string" || !data.jdText.trim()
      || !Object.values(record(data.blocks)).some((block) => typeof record(block).content === "string" && String(record(block).content).trim())
      || typeof args.jd_text === "string" && args.jd_text.trim() && args.jd_text.trim() !== data.jdText.trim()) return false;
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const report = await repositories.reports.get(Number(data.reportNum), attempt.userId);
    const jd = Number.isInteger(data.jdId) ? await repositories.jds.get(Number(data.jdId), attempt.userId) : null;
    return Boolean(report && report.company === data.company && report.role === data.role
      && hashToolInput(JSON.parse(report.blocks_json)) === hashToolInput(data.blocks)
      && jd && jd.report_id === data.reportNum && jd.body.trim() === data.jdText.trim()
      && (!payload || payload.reportNum === data.reportNum
        && Object.entries(payload).every(([key, value]) => ["type", "readBackVerified"].includes(key)
          || data[key] !== undefined && hashToolInput(value) === hashToolInput(data[key]))));
  }
  return true;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
