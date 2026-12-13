import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { assembleAgentMemoryContext } from "@/lib/agent/memory-context";
import { getDataRepositories, type DataRepositories } from "@/lib/data-repositories";
import { evaluateOfferSnapshot, normalizeOfferSnapshot, renderOfferReportMarkdown as reportToMarkdown } from "@/lib/offer-evaluation";
import { normalizeOfferBonusUnit, nullableOfferBoolean, nullableOfferNumber, parseOfferBonus, offerEmploymentFromText, offerEquityType, offerSocialInsuranceFromText, OfferTermsInputError as OfferAgentInputError } from "@/lib/offer-conditions";
import { extractStartDateFromOfferText, offerTextMatchesOffer, sanitizeOfferBenefits } from "@/lib/offer-benefits";
import {
  offerLatestReportMatches,
  offerReadBackMatches,
  offerReportReadBackMatches,
} from "@/lib/offer-persistence-verifier";
import { inspectDocumentImages } from "@/lib/server-image-intake";
import type { OfferEvaluationReport, OfferSnapshot } from "@/types";
import type { ToolExecutionContext } from "@/lib/agent/tools/types";
import { assertAgentWriteAllowed, withAgentToolWriteScope } from "@/lib/server/agent-write-authorization";
import { mutateApplicationEntity } from "@/lib/server/application-entity-service";
import { resolveCanonicalApplication } from "@/lib/application-workflow";

export interface OfferAgentEvaluationInput extends Record<string, unknown> {
  offerId?: number;
  applicationId?: number;
  offerText?: string;
  images?: string[];
  company?: string;
  role?: string;
}

/** The user's deal-breakers are a hard constraint for every offer evaluation. */
async function loadDealBreakers(
  principal: ExecutionPrincipal,
  repositories?: Partial<Pick<DataRepositories, "profiles">>,
): Promise<string[]> {
  if (!repositories?.profiles) return [];
  const profile = await repositories.profiles.get(principal.userId).catch(() => undefined);
  const goals = parseJsonObject(profile?.goals_json);
  const values = Array.isArray(goals.dealBreakers) ? goals.dealBreakers : [];
  return values.map((value) => String(value || "").trim()).filter(Boolean);
}

export interface OfferComparisonInput extends Record<string, unknown> {
  offerIds?: unknown[];
  offers?: Array<Record<string, unknown>>;
  saveToComparison?: boolean;
}

export interface OfferReportReadModel {
  id: number;
  offerId?: number;
  company: string;
  role: string;
  overallScore: number;
  verdict?: OfferEvaluationReport["verdict"];
  summary: string;
  redFlags: string[];
  missingInfo: string[];
  negotiationLevers: string[];
  hrQuestions: string[];
  offerSnapshot: Partial<OfferSnapshot>;
}

export interface SaveOfferReportResult {
  id: number;
  readBackVerified: true;
  linkedOfferReadBackVerified: true;
}

export interface DurableOfferEvaluationResult extends OfferEvaluationReport {
  id: number;
  readBackVerified: true;
  offerReadBackVerified: true;
  memoryContext?: {
    structuredCount: number;
    semanticCount: number;
    warnings: string[];
  };
}

export { OfferAgentInputError };

export async function saveOfferReportForUser(
  principal: ExecutionPrincipal,
  input: Record<string, unknown>,
): Promise<SaveOfferReportResult> {
  await assertAgentWriteAllowed("report", "report", principal.userId);
  const reportMarkdown = stringValue(input.report_markdown);
  if (!reportMarkdown) throw new OfferAgentInputError("report_markdown is required");
  const offers = parseJsonArray(input.offers_json);
  const snapshot = objectValue(input.offer_snapshot || (offers.length === 1 ? offers[0] : {}));
  const repositories = getDataRepositories();
  const linkedOfferId = numberValue(input.offer_id ?? snapshot.offerId);
  const linkedOffer = linkedOfferId > 0 ? await repositories.offers.get(linkedOfferId, principal.userId) : undefined;
  if (linkedOfferId > 0 && !linkedOffer) throw new OfferAgentInputError("未找到当前用户的 Offer");
  const dealBreakers = await loadDealBreakers(principal, repositories);
  const evaluated = linkedOffer ? evaluateOfferSnapshot(rowToSnapshot(linkedOffer), { dealBreakers }) : stringValue(snapshot.company) && stringValue(snapshot.role)
    ? evaluateOfferSnapshot(snapshot as unknown as OfferSnapshot, { dealBreakers })
    : null;
  const reportInput = {
    title: stringValue(input.title) || (evaluated ? `${evaluated.company} Offer 评估报告` : "Offer report"),
    report_type: stringValue(input.report_type) || (offers.length > 1 ? "comparison" : "single"),
    model_version: evaluated?.modelVersion || stringValue(input.model_version) || "",
    offer_id: linkedOfferId || evaluated?.offerId || null,
    overall_score: evaluated?.overallScore ?? input.overall_score ?? 0,
    verdict: evaluated?.verdict ?? input.verdict ?? "",
    summary: evaluated?.summary ?? input.summary ?? "",
    offer_snapshot_json: evaluated?.offerSnapshot ?? snapshot,
    modules_json: evaluated?.modules ?? input.modules_json ?? [],
    red_flags_json: evaluated?.redFlags ?? input.red_flags_json ?? [],
    missing_info_json: evaluated?.missingInfo ?? input.missing_info_json ?? [],
    negotiation_levers_json: evaluated?.negotiationLevers ?? input.negotiation_levers_json ?? [],
    hr_questions_json: evaluated?.hrQuestions ?? input.hr_questions_json ?? [],
    assumptions_json: evaluated?.assumptions ?? input.assumptions_json ?? [],
    take_home_json: evaluated?.takeHomeEstimate ?? input.take_home_json ?? {},
    offers_json: evaluated ? [evaluated.offerSnapshot] : offers,
    report_markdown: evaluated ? reportToMarkdown(evaluated) : reportMarkdown,
    num_offers: evaluated ? 1 : offers.length,
  };
  return persistOfferReportInput(principal, reportInput, repositories, linkedOffer);
}

interface OfferAgentAdapters {
  repositories: Pick<DataRepositories, "offers" | "offerReports"> & Partial<Pick<DataRepositories, "profiles">>;
  inspectImages(images: string[]): Promise<{
    offerText: string;
    structured: Record<string, unknown>;
    errors: string[];
  }>;
  getMemoryContext(principal: ExecutionPrincipal, snapshot: OfferSnapshot): Promise<{
    structuredFacts: unknown[];
    semanticSnippets: unknown[];
    warnings: string[];
  }>;
}

export async function evaluateOfferForAgent(
  principal: ExecutionPrincipal,
  input: OfferAgentEvaluationInput,
  options: { signal?: AbortSignal; adapters?: OfferAgentAdapters; context?: ToolExecutionContext } = {},
): Promise<DurableOfferEvaluationResult> {
  if (options.context) return withAgentToolWriteScope(options.context, "evaluate_offer", input,
    () => evaluateOfferForAgent(principal, input, { ...options, context: undefined }));
  await assertAgentWriteAllowed("report", "offer", principal.userId);
  await assertAgentWriteAllowed("report", "report", principal.userId);
  const adapters = options.adapters || defaultAdapters();
  options.signal?.throwIfAborted();
  const resolved = await resolveOfferSnapshot(principal, input, adapters);
  options.signal?.throwIfAborted();
  // F-12：只补 applicationId、或只收到一段不属于本 Offer 的文本时，不新建报告。
  // 保留最近一份有效报告，避免“补关联”又生成一份 #21。
  const existingOfferId = resolved.offerRow ? Number(resolved.offerRow.id) : 0;
  if (existingOfferId > 0 && !resolved.updatedExisting && (resolved.linkApplicationId || resolved.textIgnored)) {
    if (resolved.linkApplicationId) {
      await adapters.repositories.offers.update(existingOfferId, { application_id: resolved.linkApplicationId }, principal.userId);
      const linked = await adapters.repositories.offers.get(existingOfferId, principal.userId);
      if (Number(linked?.application_id) !== resolved.linkApplicationId) {
        throw new Error("Offer 关联投递后读回校验失败");
      }
    }
    const latestId = optionalNumber((await adapters.repositories.offers.get(existingOfferId, principal.userId))?.latest_report_id);
    const latest = latestId ? await adapters.repositories.offerReports.get(latestId, principal.userId) : undefined;
    const storedSnapshot = parseJsonObject(latest?.offer_snapshot_json);
    if (latest && storedSnapshot && Object.keys(storedSnapshot).length > 0) {
      const report = evaluateOfferSnapshot(
        normalizeOfferSnapshot({ ...(storedSnapshot as unknown as OfferSnapshot), offerId: existingOfferId }),
        { dealBreakers: await loadDealBreakers(principal, adapters.repositories) },
      );
      return {
        ...report,
        id: Number(latestId),
        offerId: existingOfferId,
        readBackVerified: true,
        offerReadBackVerified: true,
      };
    }
  }
  if (!resolved.snapshot.applicationId && resolved.snapshot.company && resolved.snapshot.role) {
    const match = await resolveCanonicalApplication(
      { company: resolved.snapshot.company, role: resolved.snapshot.role },
      principal.userId,
    ).catch(() => null);
    if (match?.application?.id && !match.ambiguous) {
      resolved.snapshot.applicationId = Number(match.application.id);
    }
  }
  const offerInput = snapshotToRow(resolved.snapshot);
  // 重评不能丢掉已经落库的页签/福利结构；snapshotToRow 只覆盖 Offer 字段。
  if (resolved.offerRow?.benefits_json !== undefined) {
    offerInput.benefits = parseJsonObject(resolved.offerRow.benefits_json);
  }
  const saved = resolved.offerRow && resolved.updatedExisting
    ? (await adapters.repositories.offers.update(Number(resolved.offerRow.id), offerInput, principal.userId)) || { id: resolved.offerRow.id }
    : resolved.offerRow
      ? { id: Number(resolved.offerRow.id) }
      : await adapters.repositories.offers.upsert(offerInput, principal.userId);
  const offerId = Number(saved.id);
  const offerRow = await adapters.repositories.offers.get(offerId, principal.userId);
  if (!offerReadBackMatches(offerRow, offerInput, offerId)) {
    throw new Error("Offer 持久化后读回校验失败");
  }

  const snapshot = normalizeOfferSnapshot({ ...resolved.snapshot, offerId });
  const report = evaluateOfferSnapshot(snapshot, { dealBreakers: await loadDealBreakers(principal, adapters.repositories) });
  const reportInput = reportToRow(report);
  const persistedReport = await persistOfferReportInput(principal, reportInput, adapters.repositories, offerRow);
  const reportId = persistedReport.id;

  const memoryContext = await adapters.getMemoryContext(principal, snapshot).catch(() => null);
  return {
    ...report,
    id: reportId,
    offerId,
    readBackVerified: true,
    offerReadBackVerified: true,
    memoryContext: memoryContext ? {
      structuredCount: memoryContext.structuredFacts.length,
      semanticCount: memoryContext.semanticSnippets.length,
      warnings: memoryContext.warnings,
    } : undefined,
  };
}

export async function reconcileOfferEvaluationForAgent(principal: ExecutionPrincipal,
  input: OfferAgentEvaluationInput): Promise<DurableOfferEvaluationResult | null> {
  if (Array.isArray(input.images) && input.images.length && stringValue(input.offerText).length < 10) return null;
  const adapters = defaultAdapters();
  const resolved = await resolveOfferSnapshot(principal, input, adapters);
  const expected = snapshotToRow(resolved.snapshot);
  const candidates = resolved.offerRow ? [resolved.offerRow] : await adapters.repositories.offers.list(principal.userId);
  const offer = candidates.find((row) => offerReadBackMatches(row, expected, Number(row.id)));
  if (!offer) return null;
  const report = evaluateOfferSnapshot(
    normalizeOfferSnapshot({ ...resolved.snapshot, offerId: Number(offer.id) }),
    { dealBreakers: await loadDealBreakers(principal, adapters.repositories) },
  );
  const latest = await adapters.repositories.offerReports.get(Number(offer.latest_report_id), principal.userId);
  const storedSnapshot = objectValue(typeof latest?.offer_snapshot_json === "string" ? JSON.parse(latest.offer_snapshot_json) : latest?.offer_snapshot_json);
  if (typeof storedSnapshot.evaluatedAt !== "string") return null;
  report.offerSnapshot.evaluatedAt = storedSnapshot.evaluatedAt;
  const reportId = await reconcileLatestReport(adapters.repositories, principal.userId, offer, reportToRow(report));
  if (!reportId || !offerLatestReportMatches(offer, reportId)) return null;
  return { ...report, id: reportId, offerId: Number(offer.id), readBackVerified: true, offerReadBackVerified: true };
}

export async function compareOffersForAgent(
  principal: ExecutionPrincipal,
  input: OfferComparisonInput,
  options: {
    repositories?: Pick<DataRepositories, "offers"> & Partial<Pick<DataRepositories, "profiles" | "offerReports">>;
    mutateApplicationEntity?: typeof mutateApplicationEntity;
  } = {},
): Promise<{
  reports: OfferEvaluationReport[];
  ranking: OfferEvaluationReport[];
  comparisonSavedApplicationIds: number[];
  comparisonSkippedOffers: Array<{ offerId?: number; company: string; role: string; reason: string }>;
}> {
  const repositories = options.repositories || getDataRepositories();
  const mutateAppEntity = options.mutateApplicationEntity || mutateApplicationEntity;
  const offerIds = Array.isArray(input.offerIds)
    ? input.offerIds.map((value) => numberValue(value)).filter((value) => value > 0)
    : [];
  const snapshots: OfferSnapshot[] = [];
  const offerReports = repositories.offerReports
    ?? (getDataRepositories().offerReports as DataRepositories["offerReports"]);
  for (const offerId of offerIds) {
    let row = await repositories.offers.get(offerId, principal.userId);
    // 模型常把 Offer 报告号当成 Offer ID 传入；报告号能唯一反查到 Offer 时按别名解析。
    if (!row) {
      const report = await offerReports.get(offerId, principal.userId).catch(() => undefined);
      const reportOfferId = Number((report as { offer_id?: unknown } | undefined)?.offer_id);
      if (Number.isSafeInteger(reportOfferId) && reportOfferId > 0) {
        row = await repositories.offers.get(reportOfferId, principal.userId);
      }
    }
    if (row) snapshots.push(rowToSnapshot(row));
  }
  if (snapshots.length === 0 && Array.isArray(input.offers)) {
    snapshots.push(...input.offers.map((offer) => normalizeOfferSnapshot({
      ...paramsToSnapshot(offer),
      company: stringValue(offer.company) || "未知公司",
      role: stringValue(offer.role) || "未知岗位",
      otherBenefits: stringValue(offer.benefits || offer.otherBenefits),
      options: stringValue(offer.equity || offer.options),
    })));
  }
  if (snapshots.length < 2) {
    throw new OfferAgentInputError("Offer 对比至少需要 2 个可解析 Offer");
  }
  const comparisonSavedApplicationIds: number[] = [];
  const comparisonSkippedOffers: Array<{ offerId?: number; company: string; role: string; reason: string }> = [];
  if (input.saveToComparison === true) {
    const saved = new Set<number>();
    for (const snapshot of snapshots) {
      let applicationId = snapshot.applicationId;
      if (!applicationId) {
        const match = await resolveCanonicalApplication(
          { company: snapshot.company, role: snapshot.role },
          principal.userId,
        ).catch(() => null);
        if (match?.application?.id && !match.ambiguous) {
          applicationId = Number(match.application.id);
          snapshot.applicationId = applicationId;
        }
      }
      if (!applicationId) {
        comparisonSkippedOffers.push({
          offerId: snapshot.offerId,
          company: snapshot.company,
          role: snapshot.role,
          reason: "没有可唯一匹配的投递记录",
        });
        continue;
      }
      if (saved.has(applicationId)) continue;
      await mutateAppEntity(principal.userId, {
        id: applicationId,
        action: "add_comparison",
        ...(snapshot.offerId ? { offerId: snapshot.offerId } : {}),
      });
      saved.add(applicationId);
      comparisonSavedApplicationIds.push(applicationId);
    }
  }
  const dealBreakers = await loadDealBreakers(principal, repositories);
  const reports = snapshots.map((snapshot) => evaluateOfferSnapshot(snapshot, { dealBreakers }));
  return {
    reports,
    ranking: [...reports].sort((left, right) => right.overallScore - left.overallScore),
    comparisonSavedApplicationIds,
    comparisonSkippedOffers,
  };
}

export async function getOfferReportForAgent(
  principal: ExecutionPrincipal,
  reportId: number,
): Promise<OfferReportReadModel | null> {
  const row = await getDataRepositories().offerReports.get(reportId, principal.userId);
  if (!row) return null;
  const snapshot = parseJsonObject(row.offer_snapshot_json);
  return {
    id: numberValue(row.id),
    offerId: optionalNumber(row.offer_id),
    company: stringValue(snapshot.company),
    role: stringValue(snapshot.role),
    overallScore: numberValue(row.overall_score),
    verdict: stringValue(row.verdict) as OfferEvaluationReport["verdict"],
    summary: stringValue(row.summary),
    redFlags: parseJsonStrings(row.red_flags_json),
    missingInfo: parseJsonStrings(row.missing_info_json),
    negotiationLevers: parseJsonStrings(row.negotiation_levers_json),
    hrQuestions: parseJsonStrings(row.hr_questions_json),
    offerSnapshot: snapshot,
  };
}

function hasOfferUpdateFields(input: Record<string, unknown>): boolean {
  const patchKeys = [
    "company", "role", "location", "level", "monthlySalary", "monthsPerYear", "annualBonus",
    "annualBonusUnit", "annualBonusIncludedInSalary", "hasSocialInsurance", "socialInsuranceBaseType",
    "socialInsuranceBaseK", "housingFundRate", "probationMonths", "startDate", "otherBenefits",
    "options", "employmentForm", "employerName", "contractMonths", "overtimePolicy", "bonusGuarantee",
    "equityType", "equityVesting", "commuteMinutes", "cityCostLevel", "jobNature",
  ];
  return patchKeys.some((key) => input[key] !== undefined && input[key] !== null && input[key] !== "");
}

function mergeOfferSnapshots(
  existing: OfferSnapshot,
  incoming: OfferSnapshot,
  rawInput: Record<string, unknown>,
  offerText: string,
): OfferSnapshot {
  const hasText = offerText.trim().length >= 10;
  const keepUnknownEnum = <T extends string>(val: T | undefined, fallback: T | undefined): T | undefined =>
    val && val !== "unknown" ? val : fallback;
  const pickNullableNum = (val: number | null, existingVal: number | null): number | null =>
    val !== null ? val : existingVal;
  const pickNullableBool = (val: boolean | null, existingVal: boolean | null): boolean | null =>
    val !== null ? val : existingVal;
  const bonusUpdated = rawInput.annualBonus !== undefined || (hasText && incoming.annualBonus !== null);
  return normalizeOfferSnapshot({
    ...existing,
    offerId: existing.offerId,
    company: stringValue(rawInput.company) || (incoming.company && incoming.company !== "未知公司" ? incoming.company : existing.company),
    role: stringValue(rawInput.role) || (incoming.role && incoming.role !== "未知岗位" ? incoming.role : existing.role),
    location: incoming.location || existing.location,
    level: incoming.level || existing.level,
    monthlySalary: incoming.monthlySalary > 0 ? incoming.monthlySalary : existing.monthlySalary,
    monthsPerYear: rawInput.monthsPerYear !== undefined || (hasText && /(1[2-6])\s*(?:薪|个月)|[kK]\s*(?:\*|x|×)\s*(1[2-6])/.test(offerText))
      ? incoming.monthsPerYear
      : existing.monthsPerYear,
    annualBonus: bonusUpdated ? incoming.annualBonus : existing.annualBonus,
    annualBonusUnit: bonusUpdated ? incoming.annualBonusUnit : existing.annualBonusUnit,
    annualBonusIncludedInSalary: rawInput.annualBonusIncludedInSalary !== undefined || (hasText && incoming.annualBonusIncludedInSalary)
      ? incoming.annualBonusIncludedInSalary
      : existing.annualBonusIncludedInSalary,
    hasSocialInsurance: pickNullableBool(incoming.hasSocialInsurance, existing.hasSocialInsurance),
    socialInsuranceBaseType: keepUnknownEnum(incoming.socialInsuranceBaseType, existing.socialInsuranceBaseType) || "unknown",
    socialInsuranceBaseK: incoming.socialInsuranceBaseK || existing.socialInsuranceBaseK,
    housingFundRate: pickNullableNum(incoming.housingFundRate, existing.housingFundRate),
    probationMonths: pickNullableNum(incoming.probationMonths, existing.probationMonths),
    startDate: incoming.startDate || existing.startDate || extractStartDateFromOfferText(`${incoming.otherBenefits || ""}\n${offerText}`),
    otherBenefits: sanitizeOfferBenefits(incoming.otherBenefits) || sanitizeOfferBenefits(existing.otherBenefits),
    options: incoming.options || existing.options,
    employmentForm: keepUnknownEnum(incoming.employmentForm, existing.employmentForm) || "unknown",
    employerName: incoming.employerName || existing.employerName,
    contractMonths: incoming.contractMonths || existing.contractMonths,
    overtimePolicy: keepUnknownEnum(incoming.overtimePolicy, existing.overtimePolicy) || "unknown",
    bonusGuarantee: keepUnknownEnum(incoming.bonusGuarantee, existing.bonusGuarantee) || "unknown",
    equityType: keepUnknownEnum(incoming.equityType, existing.equityType) || "unknown",
    equityVesting: incoming.equityVesting || existing.equityVesting,
    commuteMinutes: incoming.commuteMinutes || existing.commuteMinutes,
    cityCostLevel: keepUnknownEnum(incoming.cityCostLevel, existing.cityCostLevel) || "unknown",
    jobNature: incoming.jobNature || existing.jobNature,
    applicationId: incoming.applicationId || existing.applicationId,
  });
}

async function resolveOfferSnapshot(
  principal: ExecutionPrincipal,
  input: OfferAgentEvaluationInput,
  adapters: OfferAgentAdapters,
): Promise<{ snapshot: OfferSnapshot; offerText: string; offerRow?: Record<string, unknown>; updatedExisting?: boolean; textIgnored?: boolean; linkApplicationId?: number }> {
  const offerId = numberValue(input.offerId);
  let offerText = stringValue(input.offerText);
  let enriched: Record<string, unknown> = { ...input };
  const images = Array.isArray(input.images)
    ? input.images.filter((value): value is string => typeof value === "string" && value.startsWith("data:image/")).slice(0, 5)
    : [];
  if (offerText.length < 10 && images.length > 0) {
    const extracted = await adapters.inspectImages(images);
    offerText = extracted.offerText;
    enriched = { ...extracted.structured, ...input, offerText };
    if (offerText.length < 10 && !hasOfferFields(enriched)) {
      const details = extracted.errors.slice(0, 2).join("；");
      throw new OfferAgentInputError(`未能从截图中提取到有效 Offer 信息${details ? `（${details}）` : ""}`);
    }
  }

  if (offerId > 0) {
    const row = await adapters.repositories.offers.get(offerId, principal.userId);
    if (!row) throw new OfferAgentInputError(`未找到 Offer #${offerId}`);
    const existingSnapshot = rowToSnapshot(row);
    let textIgnored = false;
    // F-12/F-16：重新评估时模型可能把对话里另一家公司的 JD 当作 offerText。
    // 文本既不含本 Offer 的公司也不含岗位时，不能拿它覆盖已落库的快照。
    if (offerText.length >= 10 && !offerTextMatchesOffer(offerText, stringValue(row.company), stringValue(row.role))) {
      offerText = "";
      textIgnored = true;
    }
    const requestedApplicationId = optionalNumber(enriched.applicationId);
    const linkApplicationId = requestedApplicationId && requestedApplicationId !== Number(row.application_id)
      ? requestedApplicationId
      : undefined;
    const hasPatch = offerText.length >= 10 || hasOfferUpdateFields(enriched);
    if (!hasPatch) {
      return { snapshot: existingSnapshot, offerText: "", offerRow: row, updatedExisting: false, textIgnored, linkApplicationId };
    }
    const patchSnapshot = offerText.length >= 10
      ? parseOfferText(offerText, enriched)
      : normalizeOfferSnapshot(paramsToSnapshot(enriched));
    return {
      snapshot: mergeOfferSnapshots(existingSnapshot, patchSnapshot, enriched, offerText),
      offerText,
      offerRow: row,
      updatedExisting: true,
      textIgnored,
      linkApplicationId,
    };
  }

  let incomingSnapshot: OfferSnapshot | null = null;
  if (offerText.length >= 10) {
    incomingSnapshot = parseOfferText(offerText, enriched);
  } else if (hasOfferFields(enriched)) {
    incomingSnapshot = normalizeOfferSnapshot(paramsToSnapshot(enriched));
  }
  if (!incomingSnapshot) {
    throw new OfferAgentInputError("请提供 offerId、Offer 原文/截图，或公司、岗位和薪资等关键字段");
  }

  const existingOffers = await adapters.repositories.offers.list(principal.userId);
  const existingRow = existingOffers.find(
    (row) => stringValue(row.company).toLowerCase() === incomingSnapshot!.company.trim().toLowerCase()
      && stringValue(row.role).toLowerCase() === incomingSnapshot!.role.trim().toLowerCase(),
  );
  if (existingRow) {
    return {
      snapshot: mergeOfferSnapshots(rowToSnapshot(existingRow), incomingSnapshot, enriched, offerText),
      offerText,
      offerRow: existingRow,
      updatedExisting: true,
    };
  }
  return { snapshot: incomingSnapshot, offerText };
}

async function reconcileLatestReport(
  repositories: Pick<DataRepositories, "offers" | "offerReports">,
  userId: string,
  offerRow: Record<string, unknown> | undefined,
  reportInput: Record<string, unknown>,
): Promise<number | null> {
  const latestReportId = numberValue(offerRow?.latest_report_id);
  if (latestReportId <= 0) return null;
  const latest = await repositories.offerReports.get(latestReportId, userId);
  return offerReportReadBackMatches(latest, reportInput, latestReportId) ? latestReportId : null;
}

async function persistOfferReportInput(
  principal: ExecutionPrincipal,
  reportInput: Record<string, unknown>,
  repositories: Pick<DataRepositories, "offers" | "offerReports">,
  linkedOffer?: Record<string, unknown>,
): Promise<SaveOfferReportResult> {
  const reconciledReportId = await reconcileLatestReport(
    repositories,
    principal.userId,
    linkedOffer,
    reportInput,
  );
  const id = reconciledReportId || await repositories.offerReports.insert(reportInput, principal.userId);
  const [readBack, offerReadBack] = await Promise.all([
    repositories.offerReports.get(id, principal.userId),
    reportInput.offer_id ? repositories.offers.get(Number(reportInput.offer_id), principal.userId) : Promise.resolve(undefined),
  ]);
  const readBackVerified = offerReportReadBackMatches(readBack, reportInput, id);
  const linkedOfferReadBackVerified = reportInput.offer_id ? offerLatestReportMatches(offerReadBack, id) : true;
  if (!readBackVerified || !linkedOfferReadBackVerified) {
    throw new Error("Offer 评估报告持久化后读回校验失败");
  }
  return { id, readBackVerified: true, linkedOfferReadBackVerified: true };
}

function defaultAdapters(): OfferAgentAdapters {
  const repositories = getDataRepositories();
  return {
    repositories,
    async inspectImages(images) {
      const result = await inspectDocumentImages(images, { preferredDocumentType: "offer" });
      const structured = objectValue(result.structured);
      return {
        offerText: usableOfferText(structured.offerText || result.extractedText),
        structured,
        errors: result.errors || (result.reason ? [result.reason] : []),
      };
    },
    getMemoryContext(principal, snapshot) {
      return assembleAgentMemoryContext({
        userId: principal.userId,
        task: "offer_evaluation",
        agentId: "offer",
        query: `${snapshot.company} ${snapshot.role} ${snapshot.location || ""} salary compensation offer preference`,
        budgetChars: 1000,
        semanticTopK: 5,
      });
    },
  };
}

function parseOvertimePolicy(text: string, explicitValue: unknown): OfferSnapshot["overtimePolicy"] {
  // 文案优先于模型近似值：Offer 只写大小周时，不能因为模型传了 intense
  // 就把用户的 996 底线也算成命中（N-18）。
  if (/(?:^|[^不无没])(?:996|007)/.test(text)) return "intense";
  if (/大小周|单休|每周六/.test(text)) return "common";
  if (typeof explicitValue === "string" && ["none", "occasional", "common", "intense"].includes(explicitValue)) {
    return explicitValue as OfferSnapshot["overtimePolicy"];
  }
  if (/(?:双休|周末双休|不加班)/.test(text) && !/不(?:确定|明确)是否双休/.test(text)) return "none";
  return "unknown";
}

function parseContractMonths(text: string, explicitValue: unknown): number | undefined {
  const explicit = optionalNumber(explicitValue);
  if (explicit) return explicit;
  const yearMatch = text.match(/合同(?:期限)?(?:签|为|是|[：:\s])*\s*(\d+(?:\.\d+)?)\s*年/);
  if (yearMatch) {
    const months = Math.round(Number(yearMatch[1]) * 12);
    if (months > 0) return months;
  }
  const monthMatch = text.match(/合同(?:期限)?(?:签|为|是|[：:\s])*\s*(\d+)\s*(?:个)?月/);
  if (monthMatch) {
    const months = Number(monthMatch[1]);
    if (months > 0) return months;
  }
  return undefined;
}

function parseSocialInsuranceBaseType(text: string, explicitValue: unknown): OfferSnapshot["socialInsuranceBaseType"] {
  if (typeof explicitValue === "string" && ["full_salary", "minimum_base"].includes(explicitValue)) {
    return explicitValue as OfferSnapshot["socialInsuranceBaseType"];
  }
  if (/full\s*-?\s*(salary|base)|actual\s+salary|全额|足额|按实际工资|按工资全额/i.test(text)) return "full_salary";
  if (/minimum\s*-?\s*base|lowest\s*-?\s*base|low\s*-?\s*base|最低|下限|最低基数|低基数/i.test(text)) return "minimum_base";
  return "unknown";
}

function parseOfferText(text: string, params: Record<string, unknown>): OfferSnapshot {
  const salaryMatch = text.match(/(\d+(?:\.\d+)?)\s*[kK]\s*(?:\*|x|×)?\s*(1[2-6])?/);
  const salaryWanMatch = text.match(/月薪\s*(\d+(?:\.\d+)?)\s*万/);
  const monthsMatch = text.match(/(1[2-6])\s*(?:薪|个月)/);
  const fundMatch = text.match(/公积金[^\d\n]{0,12}(\d{1,2})\s*%/);
  const probationMatch = text.match(/试用期[^\d\n]{0,6}(\d)\s*(?:个)?月/);
  return normalizeOfferSnapshot({
    ...paramsToSnapshot(params),
    company: stringValue(params.company) || extractCompany(text) || "未知公司",
    role: stringValue(params.role) || extractRole(text) || "未知岗位",
    location: stringValue(params.location) || text.match(/(?:地点|城市|base)[:：]\s*([^\n，,]+)/i)?.[1]?.trim() || "",
    monthlySalary: numberValue(params.monthlySalary, salaryMatch ? Number(salaryMatch[1]) : salaryWanMatch ? Number(salaryWanMatch[1]) * 10 : 0),
    monthsPerYear: numberValue(params.monthsPerYear, salaryMatch?.[2] ? Number(salaryMatch[2]) : monthsMatch ? Number(monthsMatch[1]) : 12),
    ...parseOfferBonus(text, params),
    hasSocialInsurance: offerSocialInsuranceFromText(text, params.hasSocialInsurance),
    socialInsuranceBaseType: parseSocialInsuranceBaseType(text, params.socialInsuranceBaseType),
    housingFundRate: nullableOfferNumber(params.housingFundRate ?? fundMatch?.[1]),
    probationMonths: nullableOfferNumber(params.probationMonths ?? probationMatch?.[1]),
    contractMonths: parseContractMonths(text, params.contractMonths),
    startDate: stringValue(params.startDate) || extractStartDateFromOfferText(text),
    otherBenefits: sanitizeOfferBenefits(params.otherBenefits),
    options: stringValue(params.options) || text.match(/(?:期权|RSU|股票)[:：]?\s*([^\n]+)/i)?.[1]?.trim() || "",
    employmentForm: offerEmploymentFromText(text),
    equityType: offerEquityType(text, params.equityType),
    overtimePolicy: parseOvertimePolicy(text, params.overtimePolicy),
  });
}

function paramsToSnapshot(params: Record<string, unknown>): OfferSnapshot {
  return {
    company: stringValue(params.company) || "未知公司",
    role: stringValue(params.role) || "未知岗位",
    location: stringValue(params.location),
    level: stringValue(params.level),
    monthlySalary: numberValue(params.monthlySalary),
    monthsPerYear: numberValue(params.monthsPerYear, 12),
    annualBonus: nullableOfferNumber(params.annualBonus),
    annualBonusUnit: normalizeOfferBonusUnit(params.annualBonusUnit),
    annualBonusIncludedInSalary: params.annualBonusIncludedInSalary === true,
    hasSocialInsurance: nullableOfferBoolean(params.hasSocialInsurance),
    socialInsuranceBaseType: enumValue(params.socialInsuranceBaseType, ["full_salary", "minimum_base", "unknown"], "unknown") as OfferSnapshot["socialInsuranceBaseType"],
    socialInsuranceBaseK: optionalNumber(params.socialInsuranceBaseK),
    housingFundRate: nullableOfferNumber(params.housingFundRate),
    probationMonths: nullableOfferNumber(params.probationMonths),
    startDate: stringValue(params.startDate),
    otherBenefits: sanitizeOfferBenefits(params.otherBenefits),
    options: stringValue(params.options),
    employmentForm: enumValue(params.employmentForm, ["direct_hire", "dispatch", "outsourcing", "intern", "contractor", "unknown"], "unknown") as OfferSnapshot["employmentForm"],
    employerName: stringValue(params.employerName),
    contractMonths: optionalNumber(params.contractMonths),
    overtimePolicy: enumValue(params.overtimePolicy, ["none", "occasional", "common", "intense", "unknown"], "unknown") as OfferSnapshot["overtimePolicy"],
    bonusGuarantee: enumValue(params.bonusGuarantee, ["guaranteed", "partial", "uncertain", "none", "unknown"], "unknown") as OfferSnapshot["bonusGuarantee"],
    equityType: stringValue(params.equityType),
    equityVesting: stringValue(params.equityVesting),
    commuteMinutes: optionalNumber(params.commuteMinutes),
    cityCostLevel: enumValue(params.cityCostLevel, ["low", "medium", "high", "very_high", "unknown"], "unknown") as OfferSnapshot["cityCostLevel"],
    jobNature: stringValue(params.jobNature),
    applicationId: optionalNumber(params.applicationId),
  };
}

function rowToSnapshot(row: Record<string, unknown>): OfferSnapshot {
  return normalizeOfferSnapshot({
    offerId: numberValue(row.id),
    company: stringValue(row.company),
    role: stringValue(row.role),
    location: stringValue(row.location),
    level: stringValue(row.level),
    monthlySalary: numberValue(row.monthly_salary),
    monthsPerYear: numberValue(row.months_per_year, 12),
    annualBonus: nullableOfferNumber(row.annual_bonus),
    annualBonusUnit: normalizeOfferBonusUnit(row.annual_bonus_unit),
    annualBonusIncludedInSalary: nullableOfferBoolean(row.annual_bonus_included_in_salary) === true,
    socialInsuranceBaseType: (row.social_insurance_base_type || "unknown") as OfferSnapshot["socialInsuranceBaseType"],
    socialInsuranceBaseK: optionalNumber(row.social_insurance_base_k),
    hasSocialInsurance: nullableOfferBoolean(row.has_social_insurance),
    housingFundRate: nullableOfferNumber(row.housing_fund_rate),
    probationMonths: nullableOfferNumber(row.probation_months),
    startDate: stringValue(row.start_date) || extractStartDateFromOfferText(row.other_benefits),
    otherBenefits: sanitizeOfferBenefits(row.other_benefits),
    options: stringValue(row.options),
    employmentForm: stringValue(row.employment_form) as OfferSnapshot["employmentForm"],
    employerName: stringValue(row.employer_name),
    contractMonths: optionalNumber(row.contract_months),
    overtimePolicy: stringValue(row.overtime_policy) as OfferSnapshot["overtimePolicy"],
    bonusGuarantee: stringValue(row.bonus_guarantee) as OfferSnapshot["bonusGuarantee"],
    equityType: stringValue(row.equity_type),
    equityVesting: stringValue(row.equity_vesting),
    commuteMinutes: optionalNumber(row.commute_minutes),
    cityCostLevel: stringValue(row.city_cost_level) as OfferSnapshot["cityCostLevel"],
    jobNature: stringValue(row.job_nature),
    applicationId: optionalNumber(row.application_id),
  });
}

function snapshotToRow(snapshot: OfferSnapshot): Record<string, unknown> {
  return {
    company: snapshot.company,
    role: snapshot.role,
    monthly_salary: snapshot.monthlySalary,
    months_per_year: snapshot.monthsPerYear,
    annual_bonus: snapshot.annualBonus,
    annual_bonus_unit: snapshot.annualBonusUnit,
    annual_bonus_included_in_salary: snapshot.annualBonusIncludedInSalary === true,
    social_insurance_base_type: snapshot.socialInsuranceBaseType,
    social_insurance_base_k: snapshot.socialInsuranceBaseK ?? null,
    has_social_insurance: snapshot.hasSocialInsurance,
    housing_fund_rate: snapshot.housingFundRate,
    options: snapshot.options || null,
    probation_months: snapshot.probationMonths,
    start_date: snapshot.startDate || null,
    other_benefits: snapshot.otherBenefits || null,
    location: snapshot.location || "",
    level: snapshot.level || "",
    benefits: {},
    employment_form: snapshot.employmentForm || "unknown",
    employer_name: snapshot.employerName || null,
    contract_months: snapshot.contractMonths || null,
    overtime_policy: snapshot.overtimePolicy || "unknown",
    bonus_guarantee: snapshot.bonusGuarantee || "unknown",
    equity_type: snapshot.equityType || null,
    equity_vesting: snapshot.equityVesting || null,
    commute_minutes: snapshot.commuteMinutes || null,
    city_cost_level: snapshot.cityCostLevel || "unknown",
    job_nature: snapshot.jobNature || null,
    application_id: snapshot.applicationId || null,
  };
}

function reportToRow(report: OfferEvaluationReport): Record<string, unknown> {
  return {
    title: `${report.company} Offer 评估报告`,
    report_type: "single",
    model_version: report.modelVersion,
    offer_id: report.offerId,
    overall_score: report.overallScore,
    verdict: report.verdict,
    summary: report.summary,
    offer_snapshot_json: report.offerSnapshot,
    modules_json: report.modules,
    red_flags_json: report.redFlags,
    missing_info_json: report.missingInfo,
    negotiation_levers_json: report.negotiationLevers,
    hr_questions_json: report.hrQuestions,
    assumptions_json: report.assumptions,
    take_home_json: report.takeHomeEstimate || {},
    offers_json: [report.offerSnapshot],
    report_markdown: reportToMarkdown(report),
    num_offers: 1,
  };
}

function hasOfferFields(value: Record<string, unknown>): boolean {
  return Boolean(stringValue(value.company) || stringValue(value.role) || numberValue(value.monthlySalary) > 0);
}

function usableOfferText(value: unknown): string {
  const text = stringValue(value).replace(/【缺失】/g, "").trim();
  return text.length >= 10 ? text : "";
}

function extractCompany(text: string): string {
  return text.match(/(?:公司|company)[:：]\s*([^\n，,。；;]+)/i)?.[1]?.trim()
    || text.match(/([^\n，,。；;]{2,40}?(?:有限责任公司|股份有限公司|科技有限公司|有限公司|公司))/)?.[1]?.trim()
    || text.match(/([^\n，,。；;]{2,40}?)(?:的)?(?:Offer|offer)/)?.[1]?.trim()
    || "";
}

function extractRole(text: string): string {
  return text.match(/(?:岗位|职位|role|title)[:：]\s*([^\n，,。；;]+)/i)?.[1]?.trim()
    || text.match(/(?:岗位|职位|职务|offer|Offer)\s*(?:是|为|:|：)?\s*([^\n，,。；;]{2,40})/)?.[1]?.trim()
    || "";
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberValue(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNumber(value: unknown): number | undefined {
  const parsed = numberValue(value);
  return parsed > 0 ? parsed : undefined;
}

function enumValue(value: unknown, allowed: readonly string[], fallback: string): string {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return objectValue(parsed);
  } catch {
    return {};
  }
}

function parseJsonStrings(value: unknown): string[] {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function parseJsonArray(value: unknown): unknown[] {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
