import { createHash } from "node:crypto";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { getDataRepositories, withApplicationTransaction } from "@/lib/data-repositories";
import { nullableOfferNumber, OfferTermsInputError } from "@/lib/offer-conditions";
import { withAgentToolWriteScope } from "@/lib/server/agent-write-authorization";

export interface OfferDecisionInput extends Record<string, unknown> {
  offerId?: number;
  choice?: "select";
  reason?: string;
  pendingConditions?: string[];
  previewHash?: string;
  confirmed?: boolean;
}

export interface OfferDecisionPreview {
  decisionKey: string;
  previewHash: string;
  offerId: number;
  applicationId: number;
  company: string;
  role: string;
  offerVersion: string;
  offerReportId: number;
  sourceLabel: string;
  sourceHash: string;
  applicationStatus: string;
  choice: "select";
  reason: string;
  pendingConditions: string[];
  acceptedOffer: false;
  onboarded: false;
  externalContact: false;
  readBackVerified: false;
}

export interface OfferDecisionRecorded extends Omit<OfferDecisionPreview, "readBackVerified"> {
  eventId: number;
  createdAt: string;
  replayed: boolean;
  readBackVerified: true;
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

function decisionMetadata(preview: OfferDecisionPreview): Record<string, unknown> {
  return {
    decisionKey: preview.decisionKey,
    offerId: preview.offerId,
    applicationId: preview.applicationId,
    offerVersion: preview.offerVersion,
    offerReportId: preview.offerReportId,
    sourceLabel: preview.sourceLabel,
    sourceHash: preview.sourceHash,
    applicationStatus: preview.applicationStatus,
    choice: preview.choice,
    reason: preview.reason,
    pendingConditions: preview.pendingConditions,
    acceptedOffer: false,
    onboarded: false,
    externalContact: false,
  };
}

function decisionNote(preview: OfferDecisionPreview): string {
  return `用户选择 Offer #${preview.offerId} ${preview.offerVersion}，待书面核实：${preview.pendingConditions.join("、")}。仅记录选择意向，未接受 Offer、未入职、未联系 HR。理由：${preview.reason}`;
}

async function buildPreview(principal: ExecutionPrincipal, input: OfferDecisionInput): Promise<OfferDecisionPreview> {
  const offerId = nullableOfferNumber(input.offerId);
  if (offerId === null || offerId <= 0) throw new OfferTermsInputError("请提供有效 offerId");
  if (input.choice !== "select") throw new OfferTermsInputError("当前只支持记录选择某个 Offer 的意向");
  const reason = text(input.reason);
  if (reason.length < 5) throw new OfferTermsInputError("请提供明确的选择理由");
  const pendingConditions = Array.isArray(input.pendingConditions)
    ? [...new Set(input.pendingConditions.map(text).filter(Boolean))]
    : [];
  if (pendingConditions.length === 0) throw new OfferTermsInputError("请列出仍需书面核实的条件");

  const repositories = getDataRepositories();
  const row = await repositories.offers.get(offerId, principal.userId);
  if (!row) throw new OfferTermsInputError("未找到当前用户的 Offer");
  const applicationId = nullableOfferNumber(row.application_id);
  if (applicationId === null || applicationId <= 0) throw new OfferTermsInputError("该 Offer 尚未绑定申请，不能记录决策");
  const application = await repositories.applications.get(applicationId, principal.userId);
  if (!application) throw new OfferTermsInputError("未找到 Offer 绑定的申请");
  const offerReportId = nullableOfferNumber(row.latest_report_id);
  if (offerReportId === null || offerReportId <= 0) throw new OfferTermsInputError("该 Offer 尚无最新评估报告，不能记录决策");
  const report = await repositories.offerReports.get(offerReportId, principal.userId);
  if (!report || Number(report.offer_id) !== offerId) throw new OfferTermsInputError("最新报告与 Offer 不一致，请重新评估");

  const benefits = record(typeof row.benefits_json === "string" ? JSON.parse(row.benefits_json) : row.benefits_json);
  const sourceLabel = text(benefits.source);
  const offerVersion = text(benefits.version) || text(benefits.activeVersion)
    || sourceLabel.match(/-v(\d+)$/i)?.[0].replace("-", "") || "v1";
  const sourceHash = text(benefits.rawTextSha256) || hash(text(benefits.rawText));
  const decisionKey = hash({
    applicationId,
    offerId,
    offerVersion,
    offerReportId,
    choice: input.choice,
    reason,
    pendingConditions,
  });
  const previewHash = hash({ decisionKey, offerUpdatedAt: row.updated_at, applicationStatus: application.status });
  return {
    decisionKey,
    previewHash,
    offerId,
    applicationId,
    company: text(row.company),
    role: text(row.role),
    offerVersion,
    offerReportId,
    sourceLabel,
    sourceHash,
    applicationStatus: text(application.status),
    choice: input.choice,
    reason,
    pendingConditions,
    acceptedOffer: false,
    onboarded: false,
    externalContact: false,
    readBackVerified: false,
  };
}

export async function previewOfferDecisionForUser(principal: ExecutionPrincipal, input: OfferDecisionInput): Promise<OfferDecisionPreview> {
  return buildPreview(principal, input);
}

export async function recordOfferDecisionForUser(
  principal: ExecutionPrincipal,
  input: OfferDecisionInput,
  context?: ToolExecutionContext,
): Promise<OfferDecisionRecorded> {
  if (context) return withAgentToolWriteScope(context, "record_offer_decision", input,
    () => recordOfferDecisionForUser(principal, input));
  if (input.confirmed !== true) throw new OfferTermsInputError("请先审阅决策预览并明确确认后再记录");
  const preview = await buildPreview(principal, input);
  if (!text(input.previewHash) || input.previewHash !== preview.previewHash) {
    throw new OfferTermsInputError("决策预览已过期或与当前待确认范围不一致，请重新预览");
  }

  return withApplicationTransaction(principal.userId, async (applications) => {
    const events = await applications.listEvents(preview.applicationId, principal.userId);
    const existing = events.find((event) => {
      if (event.event_type !== "offer_decision") return false;
      try {
        return record(JSON.parse(event.metadata_json)).decisionKey === preview.decisionKey;
      } catch {
        return false;
      }
    });
    if (existing) {
      return { ...preview, eventId: Number(existing.id), createdAt: String(existing.created_at || ""), replayed: true, readBackVerified: true as const };
    }

    const application = await applications.get(preview.applicationId, principal.userId);
    if (!application || text(application.status) !== preview.applicationStatus) {
      throw new OfferTermsInputError("申请状态已变化，请重新预览决策范围");
    }
    const event = await applications.insertEvent({
      application_id: preview.applicationId,
      event_type: "offer_decision",
      from_status: null,
      to_status: null,
      note: decisionNote(preview),
      source: "agent_chat",
      metadata_json: JSON.stringify(decisionMetadata(preview)),
    }, principal.userId);
    const readBackEvents = await applications.listEvents(preview.applicationId, principal.userId);
    const readBack = readBackEvents.find((item) => Number(item.id) === Number(event.id));
    const readBackApplication = await applications.get(preview.applicationId, principal.userId);
    const metadata = readBack ? record(JSON.parse(readBack.metadata_json)) : {};
    if (!readBack || metadata.decisionKey !== preview.decisionKey
      || text(readBackApplication?.status) !== preview.applicationStatus) {
      throw new Error("Offer 决策记录后读回校验失败");
    }
    return { ...preview, eventId: Number(event.id), createdAt: String(event.created_at || ""), replayed: false, readBackVerified: true as const };
  });
}
