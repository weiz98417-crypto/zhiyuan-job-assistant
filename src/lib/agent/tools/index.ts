import { ToolRegistry } from "./registry";

// Query tools
import { searchApplications } from "./query/search-applications";
import { getReportDetail } from "./query/get-report-detail";
import { getProfile } from "./query/get-profile";
import { getRecentActivity } from "./query/get-recent-activity";
import { getRecentJDContext } from "./query/get-recent-jd-context";
import { getRecommendations } from "./query/get-recommendations";
import { getPipelineStatus } from "./query/get-pipeline-status";
import { getApplicationContextTool } from "./query/get-application-context";
import { getExportSnapshotTool } from "./query/get-export-snapshot";
import { decodeBlackMarketTerms } from "./query/decode-terms";
import { checkPipelineHealth } from "./query/check-pipeline-health";
import { getProfileInsights } from "./query/get-profile-insights";
import { detectSkillGaps } from "./query/detect-skill-gaps";
import { checkATS } from "./query/ats-check";
import { readOfferReport } from "./query/read-offer-report";

// Action tools
import { evaluateJD } from "./action/evaluate-jd";
import { evaluateOffer } from "./action/evaluate-offer";
import { generateCV } from "./action/generate-cv";
import { scanPortals } from "./action/scan-portals";
import { checkHealth } from "./action/check-health";
import { fetchJDContent } from "./action/fetch-jd-content";
import { exportFile } from "./action/export-file";
import { importResume } from "./action/import-resume";
import { parseResume } from "./action/parse-resume";
import { guideProfile } from "./action/guide-profile";
import { mineProfile } from "./action/mine-profile";
import { saveProfile } from "./action/save-profile";
import { saveProfileFacts } from "./action/save-profile-facts";
import { previewPositioning } from "./action/preview-positioning";
import { saveProfileConstraints } from "./action/save-profile-constraints";
import { saveJdTool } from "./action/save-jd";
import { evaluateJDFull } from "./action/evaluate-jd-full";
import { analyzeJDRisks } from "./action/analyze-jd-risks";
import { selfPositioning } from "./action/self-positioning";
import { prepareInterviewFull } from "./action/prepare-interview-full";
import { compareOffersDeep } from "./action/compare-offers-deep";
import { generateOfferNegotiationStrategy } from "./action/generate-offer-negotiation-strategy";
import { generateOfferHRQuestionList } from "./action/generate-offer-hr-question-list";
import { startInterviewSession } from "./action/start-interview-session";
import { optimizeResumeSection } from "./action/optimize-resume-section";
import { createResumeDraft } from "./action/create-resume-draft";
import { commitResumeDraft } from "./action/commit-resume-draft";
import { createResumeEditProposal } from "./action/create-resume-edit-proposal";
import { applyResumeEditProposal } from "./action/apply-resume-edit-proposal";
import { discardResumeEditProposal } from "./action/discard-resume-edit-proposal";
import { rollbackResumeEditProposal } from "./action/rollback-resume-edit-proposal";
import { saveResumeSection } from "./action/save-resume-section";
import { saveReferenceResume } from "./action/save-reference-resume";
import { getReferenceDetail } from "./query/get-reference-detail";
import { readFile } from "./query/read-file";
import { getJobDigestTool } from "./query/get-job-digest";
import { getScanStatus } from "./query/get-scan-status";
import { downloadReportPDF } from "./action/download-report-pdf";
import { updateReportMetadata } from "./action/update-report-metadata";
import { trackApplicationTool } from "./action/track-application";
import { updateApplicationStatusTool } from "./action/update-application-status";
import { saveApplicationInterviewTool } from "./action/save-application-interview";
import { mergeApplicationsTool } from "./action/merge-applications";
import { manageApplicationReminderTool } from "./action/manage-application-reminder";
import { transferToAgent } from "./action/transfer-to-agent";
import { delegateResearch } from "./action/delegate-research";
import { logRejectionNotice } from "./action/log-rejection-notice";

// Interview tools
import { generateInterviewQuestions, scoreInterviewAnswer } from "./interview-tools";

// MCP tool shims (browser-compatible, proxy to server-side MCP)
import { webSearch } from "./mcp/web-search";
import { getWeather, searchPlace, getDirections } from "./mcp/baidu-map";
import { searchJobs } from "./mcp/job-search";

import type { ToolDefinition, ToolResult } from "./types";
import type { ToolExecutionContext } from "./types";

/* ── Singleton registry ── */

const registry = new ToolRegistry();

// Query tools
registry.register(searchApplications);
registry.register(getReportDetail);
registry.register(getReferenceDetail);
registry.register(readFile);
registry.register(getJobDigestTool);
registry.register(getScanStatus);
registry.register(getProfile);
registry.register(getRecentActivity);
registry.register(getRecentJDContext);
registry.register(getRecommendations);
registry.register(getPipelineStatus);
registry.register(getApplicationContextTool);
registry.register(getExportSnapshotTool);
registry.register(decodeBlackMarketTerms);
registry.register(checkPipelineHealth);
registry.register(getProfileInsights);
registry.register(detectSkillGaps);
registry.register(checkATS);
registry.register(readOfferReport);

// Action tools
registry.register(evaluateJD);
registry.register(evaluateOffer);
registry.register(generateCV);
registry.register(scanPortals);
registry.register(checkHealth);
registry.register(fetchJDContent);
registry.register(exportFile);
registry.register(importResume);
registry.register(parseResume);
registry.register(guideProfile);
// mine_profile 是拆分前的旧名薄适配，保留给既有提示词、历史 Run 与外部调用；
// 它在 ACTION_TOOL_RISK_AUDIT / tool-governance 中仍有登记，必须可被注册表解析。
registry.register(mineProfile);
registry.register(saveProfile);
registry.register(saveProfileFacts);
registry.register(previewPositioning);
registry.register(saveProfileConstraints);
registry.register(saveJdTool);
registry.register(evaluateJDFull);
registry.register(analyzeJDRisks);
registry.register(selfPositioning);
registry.register(prepareInterviewFull);
registry.register(compareOffersDeep);
registry.register(generateOfferNegotiationStrategy);
registry.register(generateOfferHRQuestionList);
registry.register(startInterviewSession);
registry.register(optimizeResumeSection);
registry.register(createResumeDraft);
registry.register(commitResumeDraft);
registry.register(createResumeEditProposal);
registry.register(applyResumeEditProposal);
registry.register(discardResumeEditProposal);
registry.register(rollbackResumeEditProposal);
registry.register(saveResumeSection);
registry.register(saveReferenceResume);
registry.register(downloadReportPDF);
registry.register(updateReportMetadata);
registry.register(trackApplicationTool);
registry.register(updateApplicationStatusTool);
registry.register(saveApplicationInterviewTool);
registry.register(mergeApplicationsTool);
registry.register(manageApplicationReminderTool);
registry.register(logRejectionNotice);
registry.register(transferToAgent);
registry.register(delegateResearch);

// Interview tools
registry.register(generateInterviewQuestions);
registry.register(scoreInterviewAnswer);

// MCP tool shims (proxy to server-side MCP)
registry.register(webSearch);
registry.register(getWeather);
registry.register(searchPlace);
registry.register(getDirections);
registry.register(searchJobs);

registry.seal();

/* ── Backward-compatible exports ── */

/**
 * Populate agent.tools arrays from the ToolRegistry based on agent.toolNames.
 * Called once at startup after all tools and agents are registered.
 */
export function populateAgentTools(agents: Array<{ tools: ToolDefinition[]; toolNames?: string[] }>): void {
  for (const agent of agents) {
    if (agent.tools.length > 0) continue; // Already populated (e.g., interview-agent)
    const names = agent.toolNames?.length ? agent.toolNames : registry.getAll().map((t) => t.name);
    agent.tools = names.map((n) => registry.get(n)).filter(Boolean) as ToolDefinition[];
  }
}

export { registry, ToolRegistry };
export type { ToolDefinition, ToolResult };

export function getTool(name: string): ToolDefinition | undefined {
  return registry.get(name);
}

export function getAllTools(): ToolDefinition[] {
  return registry.getAll();
}

export function getToolsByCategory(category: "query" | "action"): ToolDefinition[] {
  return registry.getByCategory(category);
}

export async function executeTool(
  name: string,
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  return registry.execute(name, params, context);
}

export function buildToolListForLLM(): string {
  return registry.buildToolListText();
}

/**
 * Build tool list text filtered to specific tool names.
 * Used by sub-agents to only list their allowed tools in the system prompt.
 */
export function buildToolListForAgent(toolNames: string[]): string {
  const tools = toolNames.map((n) => registry.get(n)).filter(Boolean);
  if (tools.length === 0) return "";
  const lines = tools.map((t) => {
    const paramsStr = Object.entries(t!.parameters)
      .map(([k, p]) => `${k}${p.required ? "" : "?"}: ${p.description}`)
      .join(", ");
    return `- ${t!.name}: ${t!.description}${paramsStr ? ` (${paramsStr})` : ""}`;
  });
  return `\n## 可用工具\n\n${lines.join("\n")}`;
}

export function formatToolResult(result: ToolResult, toolName: string): string {
  return registry.formatResult(result, toolName);
}

export default registry;
