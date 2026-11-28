import { createHash } from "node:crypto";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { getDataRepositories } from "@/lib/data-repositories";
import { calculateOfferCash, calculateOfferFirstYearFixedK } from "@/lib/offer-evaluation";
import { nullableOfferNumber, parseProbationPayRate, OfferTermsInputError } from "@/lib/offer-conditions";
import { offerReadBackMatches } from "@/lib/offer-persistence-verifier";
import { assertAgentWriteAllowed, withAgentToolWriteScope } from "@/lib/server/agent-write-authorization";
import { rowToSnapshot } from "@/lib/server/offer-agent-service";

export interface OfferCorrectionInput extends Record<string, unknown> {
  offerId?: number;
  sourceLabel?: string;
  sourceText?: string;
  probationPayRate?: number;
  monthlySalary?: number;
  previewHash?: string;
  confirmed?: boolean;
}

export interface OfferCorrectionChange {
  field: "probationPayRate" | "monthlySalary";
  label: string;
  from: number;
  to: number;
}

export interface OfferCorrectionPreview {
  offerId: number;
  company: string;
  role: string;
  applicationId?: number;
  previousVersion: string;
  proposedVersion: string;
  sourceLabel: string;
  sourceText: string;
  sourceHash: string;
  previewHash: string;
  changes: OfferCorrectionChange[];
  current: {
    monthlySalaryK: number;
    probationPayRate: number | null;
    guaranteedAnnualK: number;
    firstYearFixedK: number;
    targetBonusK: number | null;
  };
  proposed: {
    monthlySalaryK: number;
    probationPayRate: number | null;
    guaranteedAnnualK: number;
    firstYearFixedK: number;
    targetBonusK: number | null;
  };
  staleReportId: number | null;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function versionNumber(value: string): number {
  const match = value.match(/^v(\d+)$/i);
  return match ? Number(match[1]) : 0;
}

function salaryK(value: unknown): number {
  const parsed = nullableOfferNumber(value);
  if (parsed === null || parsed <= 0) throw new OfferTermsInputError("月薪必须是正数，单位 K");
  return parsed >= 1000 ? Math.round(parsed / 100) / 10 : parsed;
}

function cash(snapshot: ReturnType<typeof rowToSnapshot>) {
  const value = calculateOfferCash(snapshot);
  return {
    guaranteedAnnualK: value.guaranteedAnnualK,
    firstYearFixedK: calculateOfferFirstYearFixedK(snapshot),
    targetBonusK: value.variableBonusK,
  };
}

export function buildOfferCorrectionPreview(row: Record<string, unknown>, input: OfferCorrectionInput): OfferCorrectionPreview {
  const offerId = nullableOfferNumber(input.offerId);
  if (offerId === null || offerId <= 0 || Number(row.id) !== offerId) throw new OfferTermsInputError("Offer 编号无效或不属于当前用户");
  const sourceLabel = text(input.sourceLabel);
  const sourceText = text(input.sourceText);
  if (!sourceLabel || sourceText.length < 10) throw new OfferTermsInputError("更正来源标签和原文不能为空");
  const proposedVersion = sourceLabel.match(/-v(\d+)$/i)?.[0].replace("-", "") || "";
  const benefits = record(typeof row.benefits_json === "string" ? JSON.parse(row.benefits_json) : row.benefits_json);
  const previousVersion = text(benefits.version) || text(benefits.source).match(/-v(\d+)$/i)?.[0].replace("-", "") || "v1";
  if (!proposedVersion || versionNumber(proposedVersion) <= versionNumber(previousVersion)) {
    throw new OfferTermsInputError("更正来源必须使用比当前版本更高的版本号，例如 A-CORRECTION-v2");
  }

  const currentSnapshot = rowToSnapshot(row);
  const currentRate = currentSnapshot.probationPayRate ?? null;
  const proposedRate = input.probationPayRate === undefined
    ? parseProbationPayRate(sourceText)
    : nullableOfferNumber(input.probationPayRate);
  if (proposedRate === null || proposedRate < 0 || proposedRate > 100) throw new OfferTermsInputError("试用期薪资比例必须在 0–100% 之间");
  const proposedSalary = input.monthlySalary === undefined ? currentSnapshot.monthlySalary : salaryK(input.monthlySalary);
  const changes: OfferCorrectionChange[] = [];
  if (currentRate !== proposedRate) changes.push({ field: "probationPayRate", label: "试用期薪资比例", from: currentRate ?? 0, to: proposedRate });
  if (currentSnapshot.monthlySalary !== proposedSalary) changes.push({ field: "monthlySalary", label: "税前基本月薪", from: currentSnapshot.monthlySalary, to: proposedSalary });
  if (changes.length === 0) throw new OfferTermsInputError("没有检测到需要应用的条款变化");

  const proposedSnapshot = { ...currentSnapshot, probationPayRate: proposedRate, monthlySalary: proposedSalary };
  const sourceHash = hash(sourceText);
  const previewHash = hash({
    offerId,
    previousVersion,
    proposedVersion,
    sourceLabel,
    sourceHash,
    changes,
    updatedAt: row.updated_at,
  });
  return {
    offerId,
    company: currentSnapshot.company,
    role: currentSnapshot.role,
    applicationId: currentSnapshot.applicationId,
    previousVersion,
    proposedVersion,
    sourceLabel,
    sourceText,
    sourceHash,
    previewHash,
    changes,
    current: { monthlySalaryK: currentSnapshot.monthlySalary, probationPayRate: currentRate, ...cash(currentSnapshot) },
    proposed: { monthlySalaryK: proposedSalary, probationPayRate: proposedRate, ...cash(proposedSnapshot) },
    staleReportId: nullableOfferNumber(row.latest_report_id),
  };
}

export async function previewOfferCorrectionForUser(principal: ExecutionPrincipal, input: OfferCorrectionInput): Promise<OfferCorrectionPreview> {
  const offerId = nullableOfferNumber(input.offerId);
  if (offerId === null || offerId <= 0) throw new OfferTermsInputError("请提供有效 offerId");
  const row = await getDataRepositories().offers.get(offerId, principal.userId);
  if (!row) throw new OfferTermsInputError("未找到当前用户的 Offer");
  return buildOfferCorrectionPreview(row, input);
}

export async function applyOfferCorrectionForUser(
  principal: ExecutionPrincipal,
  input: OfferCorrectionInput,
  context?: ToolExecutionContext,
): Promise<OfferCorrectionPreview & { readBackVerified: true }> {
  if (context) return withAgentToolWriteScope(context, "apply_offer_correction", input,
    () => applyOfferCorrectionForUser(principal, input));
  if (input.confirmed !== true) throw new OfferTermsInputError("请先审阅更正预览并明确确认后再应用");
  await assertAgentWriteAllowed("report", "offer", principal.userId);
  const repositories = getDataRepositories();
  const offerId = nullableOfferNumber(input.offerId);
  if (offerId === null || offerId <= 0) throw new OfferTermsInputError("请提供有效 offerId");
  const row = await repositories.offers.get(offerId, principal.userId);
  if (!row) throw new OfferTermsInputError("未找到当前用户的 Offer");
  const preview = buildOfferCorrectionPreview(row, input);
  if (!text(input.previewHash) || input.previewHash !== preview.previewHash) throw new OfferTermsInputError("更正预览已过期或与当前待确认范围不一致，请重新预览");

  const benefits = record(typeof row.benefits_json === "string" ? JSON.parse(row.benefits_json) : row.benefits_json);
  const previousVersions = Array.isArray(benefits.versions) ? benefits.versions.filter((item) => record(item).version !== preview.previousVersion && record(item).version !== preview.proposedVersion) : [];
  const previousCorrections = Array.isArray(benefits.corrections) ? benefits.corrections : [];
  const nextBenefits = {
    ...benefits,
    version: preview.proposedVersion,
    activeVersion: preview.proposedVersion,
    probationPayRate: preview.proposed.probationPayRate,
    versions: [
      ...previousVersions,
      { version: preview.previousVersion, sourceLabel: text(benefits.source) || preview.sourceLabel.replace(/-v\d+$/i, "-v1"), sourceText: text(benefits.rawText), sourceHash: hash(text(benefits.rawText)), monthlySalaryK: preview.current.monthlySalaryK, probationPayRate: preview.current.probationPayRate, capturedAt: row.updated_at },
      { version: preview.proposedVersion, sourceLabel: preview.sourceLabel, sourceText: preview.sourceText, sourceHash: preview.sourceHash, monthlySalaryK: preview.proposed.monthlySalaryK, probationPayRate: preview.proposed.probationPayRate, capturedAt: new Date().toISOString() },
    ],
    corrections: [
      ...previousCorrections,
      { sourceLabel: preview.sourceLabel, previousVersion: preview.previousVersion, version: preview.proposedVersion, sourceText: preview.sourceText, sourceHash: preview.sourceHash, changes: preview.changes, appliedAt: new Date().toISOString() },
    ],
  };
  const updates = {
    monthly_salary: preview.proposed.monthlySalaryK,
    benefits: nextBenefits,
    latest_report_id: null,
  };
  const updated = await repositories.offers.update(offerId, updates, principal.userId);
  const expected = { ...row, ...updates };
  const readBackVerified = offerReadBackMatches(updated, expected, offerId) && nullableOfferNumber(updated?.latest_report_id) === null;
  if (!readBackVerified) throw new Error("Offer 更正后读回校验失败");
  return { ...preview, readBackVerified: true };
}
