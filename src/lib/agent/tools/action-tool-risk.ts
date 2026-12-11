export type ActionToolRisk = "read-only" | "low-risk-write" | "high-risk-write" | "destructive-write";

export type DurableMutationTarget =
  | "cv"
  | "jd"
  | "report"
  | "offer"
  | "profile"
  | "memory"
  | "session"
  | "file"
  | "scan"
  | "application";

export interface ActionToolRiskRecord {
  toolName: string;
  risk: ActionToolRisk;
  targets: DurableMutationTarget[];
  summary: string;
  requiresVerifiedWrite: boolean;
}

export const ACTION_TOOL_RISK_AUDIT: ActionToolRiskRecord[] = [
  {
    toolName: "transfer_to_agent",
    risk: "read-only",
    targets: [],
    summary: "Transfers run responsibility along a legal task-journey edge; no data writes.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "delegate_research",
    risk: "read-only",
    targets: [],
    summary: "Inline read-only research subtask with an intersected allowlist; never writes user data.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "analyze_jd_risks",
    risk: "read-only",
    targets: [],
    summary: "Analyzes JD risk from supplied text without durable writes.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "apply_resume_edit_proposal",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Applies an approved resume edit proposal into the canonical CV store inside a transaction.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "check_health",
    risk: "read-only",
    targets: [],
    summary: "Runs diagnostic checks without mutating user data.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "commit_resume_draft",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Commits an approved zero-start base resume draft into the canonical CV store inside a transaction.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "compare_offers_deep",
    risk: "low-risk-write",
    targets: ["offer", "application"],
    summary: "Compares supplied or fetched offers and optionally persists comparison membership.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "create_resume_draft",
    risk: "low-risk-write",
    targets: ["cv"],
    summary: "Persists a recoverable zero-start base resume draft in resume_drafts without mutating the canonical CV.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "create_resume_edit_proposal",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Persists a pending resume edit proposal; it does not mutate the canonical CV until approved.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "discard_resume_edit_proposal",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Marks a pending resume edit proposal as discarded after user rejection without changing CV content.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "download_report_pdf",
    risk: "low-risk-write",
    targets: ["file"],
    summary: "Creates or downloads a report artifact; file existence and size should be verified.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "evaluate_jd",
    risk: "read-only",
    targets: [],
    summary: "Legacy JD evaluator returns assessment data without durable persistence.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "evaluate_jd_full",
    risk: "high-risk-write",
    targets: ["jd", "report", "profile", "memory", "application", "scan"],
    summary: "Runs JD evaluation and persists report, JD, evaluated application, and linked discovery status; optional profile/memory/scan writes remain separately constrained.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "evaluate_offer",
    risk: "high-risk-write",
    targets: ["offer", "report", "profile", "memory"],
    summary: "Evaluates offer content and may persist offer records, reports, profile signals, or memory.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "export_file",
    risk: "low-risk-write",
    targets: ["file"],
    summary: "Exports a file artifact; success requires existence/size/hash evidence.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "fetch_jd_content",
    risk: "low-risk-write",
    targets: ["jd"],
    summary: "Fetches JD content and may hand it to later persistence flows.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "generate_cv",
    risk: "read-only",
    targets: [],
    summary: "Generates or formats CV output without replacing the canonical CV store.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "generate_interview_questions",
    risk: "read-only",
    targets: [],
    summary: "Generates the next interview question; no durable write expected.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "generate_offer_hr_question_list",
    risk: "read-only",
    targets: [],
    summary: "Builds an HR question checklist from an existing offer report without mutating it.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "generate_offer_negotiation_strategy",
    risk: "read-only",
    targets: [],
    summary: "Builds a negotiation strategy from an existing offer report without mutating it.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "save_jd",
    risk: "low-risk-write",
    targets: ["jd"],
    summary: "Saves a JD body to the JD library without producing an evaluation report.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "import_resume",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Persists a canonical resume document and may activate a new CV version.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "parse_resume",
    risk: "read-only",
    targets: [],
    summary: "Parses provided resume material without durable writes.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "mine_profile",
    risk: "high-risk-write",
    targets: ["profile", "memory"],
    summary: "Writes profile goals/signals based on user answers.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "guide_profile",
    risk: "read-only",
    targets: [],
    summary: "Advances the positioning questionnaire without writing the profile.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "save_profile",
    risk: "high-risk-write",
    targets: ["profile", "memory", "session"],
    summary: "Persists the user-confirmed positioning result and verifies it by read-back.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "save_profile_facts",
    risk: "high-risk-write",
    targets: ["profile", "memory", "session"],
    summary: "Records user-quoted profile facts into the positioning draft or profile and verifies by read-back.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "preview_positioning",
    risk: "read-only",
    targets: ["profile", "session"],
    summary: "Builds a reviewable positioning draft from recorded facts without writing the profile.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "save_profile_constraints",
    risk: "high-risk-write",
    targets: ["profile", "memory", "session"],
    summary: "Persists the user's stated city, salary floor and exclusions, then verifies by read-back.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "optimize_resume_section",
    risk: "low-risk-write",
    targets: ["cv"],
    summary: "Persists resume section draft variants in resume_drafts without mutating the canonical CV.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "prepare_interview_full",
    risk: "low-risk-write",
    targets: ["session"],
    summary: "Prepares interview state for a session; should not overwrite JD/CV source context silently.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "rollback_resume_edit_proposal",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Restores original resume section content for an applied proposal when rollback can be verified safely.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "manage_application_reminder",
    risk: "low-risk-write",
    targets: ["application"],
    summary: "Creates or cancels an application follow-up reminder with read-back evidence.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "save_application_interview",
    risk: "low-risk-write",
    targets: ["application"],
    summary: "Saves or updates an application interview schedule round with read-back evidence.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "merge_applications",
    risk: "high-risk-write",
    targets: ["application"],
    summary: "Merges a duplicate application into the canonical one and migrates interviews, reminders and events.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "save_reference_resume",
    risk: "high-risk-write",
    targets: ["cv", "memory"],
    summary: "Persists excellent/reference resume material for future retrieval.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "save_resume_section",
    risk: "high-risk-write",
    targets: ["cv"],
    summary: "Legacy-safe wrapper that creates a verified pending resume edit proposal instead of directly overwriting CV content.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "scan_portals",
    risk: "high-risk-write",
    targets: ["scan", "jd"],
    summary: "Enqueues or records job discovery scan state and discovered JD links.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "score_interview_answer",
    risk: "read-only",
    targets: ["session", "memory"],
    summary: "Scores an interview answer; verified session weakness events and thresholded memory candidates are separately guarded.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "self_positioning",
    risk: "low-risk-write",
    targets: ["profile"],
    summary: "Creates positioning guidance that can feed profile updates.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "start_interview_session",
    risk: "high-risk-write",
    targets: ["session"],
    summary: "Starts or updates durable interview session state.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "track_application",
    risk: "high-risk-write",
    targets: ["application"],
    summary: "Creates or updates an application record and its workflow event with read-back evidence.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "log_rejection_notice",
    risk: "low-risk-write",
    targets: ["memory"],
    summary: "Parses a pasted rejection notice into a closed label set and writes a candidate memory; activation requires user confirmation.",
    requiresVerifiedWrite: false,
  },
  {
    toolName: "update_application_status",
    risk: "high-risk-write",
    targets: ["application"],
    summary: "Changes an application workflow state and must return the persisted record and event evidence.",
    requiresVerifiedWrite: true,
  },
  {
    toolName: "update_report_metadata",
    risk: "high-risk-write",
    targets: ["report"],
    summary: "Mutates report metadata and must verify read-back state.",
    requiresVerifiedWrite: true,
  },
];

export function getActionToolRisk(toolName: string): ActionToolRiskRecord | undefined {
  return ACTION_TOOL_RISK_AUDIT.find((record) => record.toolName === toolName);
}

export function listHighRiskActionTools(): ActionToolRiskRecord[] {
  return ACTION_TOOL_RISK_AUDIT.filter((record) => record.risk === "high-risk-write");
}
