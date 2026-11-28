import { getToolGovernance, resolveToolEffectForCall, type ToolGovernance } from "@/lib/agent/tool-governance";
import type { ToolCapability } from "@/lib/agent/tools/types";

const BACKGROUND_TOOLS = new Set([
  "evaluate_jd_full",
  "scan_portals",
  "download_report_pdf",
  "export_file",
]);

const SERVER_EXECUTION_TOOLS = new Set([
  "search_applications",
  "get_pipeline_status",
  "get_profile",
  "get_recent_activity",
  "get_recent_jd_context",
  "get_reference_detail",
  "get_application_context",
  "check_pipeline_health",
  "detect_skill_gaps",
  "get_profile_insights",
  "get_recommendations",
  "analyze_jd_risks",
  "decode_black_market_terms",
  "fetch_jd_content",
  "check_ats_compatibility",
  "read_base_resume_draft",
  "create_base_resume_draft",
  "revise_base_resume_draft",
  "apply_base_resume_draft",
  "evaluate_offer",
  "preview_offer_correction",
  "apply_offer_correction",
  "preview_offer_decision",
  "record_offer_decision",
  "compare_offers_deep",
  "generate_offer_negotiation_strategy",
  "generate_offer_hr_question_list",
  "evaluate_jd",
  "self_positioning",
  "prepare_interview_full",
  "generate_interview_questions",
  "score_interview_answer",
  "start_interview_session",
  "mine_profile",
  // 票22 F23：remember_fact 以候选态写记忆，handler 需要 principal（服务端执行）。
  "remember_fact",
  "save_resume_section",
  "optimize_resume_section",
  "import_resume",
  "parse_resume",
  "save_reference_resume",
  "generate_cv",
  "get_report_detail",
  "read_file",
  "read_offer_report",
  "get_scan_status",
  "export_base_resume",
  "create_resume_edit_proposal",
  "apply_resume_edit_proposal",
  "discard_resume_edit_proposal",
  "rollback_resume_edit_proposal",
  "update_report_metadata",
  "track_application",
  "update_application_status",
  "save_interview",
  "create_reminder",
  // Spec 29: 拒信解析以候选态写记忆（用户确认后才激活），服务端执行。
  "log_rejection_notice",
  "check_health",
  "web_search",
  "get_weather",
  "search_place",
  "get_directions",
  "search_jobs",
  "transfer_to_agent",
  "delegate_research",
  // Spec 19: the digest run executes in the worker under a read-only contract.
  "get_job_digest",
]);

const WORKER_BACKGROUND_TOOLS = new Set([
  "evaluate_jd_full",
  "scan_portals",
  "export_file",
  "download_report_pdf",
]);

export function deriveToolCapability(
  toolName: string,
  governance?: ToolGovernance,
  params?: Record<string, unknown>,
): ToolCapability | undefined {
  if (!governance) return undefined;
  const backgroundCapable = BACKGROUND_TOOLS.has(toolName);
  const effect = params === undefined || !getToolGovernance(toolName) ? governance.effect : resolveToolEffectForCall(toolName, params);
  const isRead = effect === "read" || effect === "guide";
  const isHighRisk = effect === "high_risk_write" || effect === "admin";
  const requiresReadBack = !isRead && governance.requiresReadBack;
  // Research delegation waits for a read-only child run (model turns + searches),
  // so it needs more than the 30s foreground-read budget.
  const isResearchDelegation = toolName === "delegate_research";
  return {
    risk: isHighRisk ? "high" : isRead ? "low" : "medium",
    deadlineClass: backgroundCapable ? "background" : isRead ? "foreground_read" : "verified_write",
    deadlineMs: backgroundCapable ? 5 * 60_000 : isResearchDelegation ? 90_000 : isRead ? 30_000 : 60_000,
    cancellation: isRead ? "cooperative" : "after_dispatch_reconcile",
    idempotency: isRead ? "none" : "request_key",
    reconciliation: requiresReadBack ? "read_back" : isRead ? "none" : "manual",
    verification: requiresReadBack ? "read_back" : "none",
    backgroundCapable,
    workerExecution: backgroundCapable
      ? WORKER_BACKGROUND_TOOLS.has(toolName) ? "background" : "legacy"
      : SERVER_EXECUTION_TOOLS.has(toolName) ? "server" : "legacy",
  };
}

export function hasCompleteToolCapability(capability?: ToolCapability): capability is ToolCapability {
  return Boolean(
    capability
    && capability.deadlineMs > 0
    && capability.risk
    && capability.deadlineClass
    && capability.cancellation
    && capability.idempotency
    && capability.reconciliation
    && capability.verification
    && capability.workerExecution,
  );
}
