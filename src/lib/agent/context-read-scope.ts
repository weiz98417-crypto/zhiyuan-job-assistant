export const PRIVATE_CONTEXT_SOURCES = ["profile", "cv", "jd", "jd_report", "offer", "offer_report", "reference_resume", "interview", "story", "memory", "application", "history", "project_file"] as const;
export type PrivateContextSource = typeof PRIVATE_CONTEXT_SOURCES[number];

export interface ContextReadScope {
  version: "context-read/v1";
  allowedSources: PrivateContextSource[];
}

const SOURCE_NAMES: Array<[PrivateContextSource, RegExp]> = [
  ["reference_resume", /参考简历|reference\s*resume/i],
  ["jd_report", /jd\s*报告|岗位评估报告|jd\s*report/i],
  ["offer_report", /offer\s*报告|录用报告|offer\s*report/i],
  ["profile", /画像|个人档案|profile|career\s*dna/i], ["cv", /简历|履历|\b(?:cv|resume|résumé)\b/i],
  ["jd", /\bjd\b|职位描述|岗位描述/i],
  ["offer", /\boffer\b|录用条件/i], ["interview", /面试记录|interview/i],
  ["story", /故事|story/i], ["memory", /记忆|\bmemor(?:y|ies)\b/i],
  ["application", /投递|application|pipeline/i], ["history", /历史|旧对话|之前的对话|history|previous\s*(?:chat|conversation)/i],
  ["project_file", /项目文件|project\s*files?/i],
];

function namedSources(clause: string): PrivateContextSource[] {
  let remaining = clause;
  return SOURCE_NAMES.filter(([, name]) => {
    const found = name.test(remaining);
    remaining = remaining.replace(new RegExp(name.source, "gi"), "");
    return found;
  }).map(([source]) => source);
}

function instructionText(content: string): string {
  return content.replace(/```[\s\S]*?```/g, "").replace(/“[^”]*”|「[^」]*」|"[^"\n]*"/g, "");
}

export function resetsContextInputBoundary(content: string): boolean {
  return /(?:只|仅).{0,8}(?:根据|使用|基于|依据).{0,8}(?:本轮|当前|这条|本条|本次).{0,6}(?:输入|消息|材料|文字)|\b(?:only|solely)\b.{0,30}\b(?:current|this)\s+(?:input|message|turn)\b/i.test(instructionText(content));
}

export function unrestrictedContextReadScope(): ContextReadScope {
  return { version: "context-read/v1", allowedSources: [...PRIVATE_CONTEXT_SOURCES] };
}

export function isRestrictedContextReadScope(scope?: ContextReadScope): boolean {
  return Boolean(scope && PRIVATE_CONTEXT_SOURCES.some((source) => !scope.allowedSources.includes(source)));
}

export function resolveContextReadScope(content: string, previous = unrestrictedContextReadScope()): ContextReadScope {
  const allowed = new Set(previous.allowedSources);
  const text = instructionText(content);
  for (const clause of text.split(/[，,。；！？;!\n]/)) {
    if (/^(?:\s*)(?:引用|材料原文|JD原文|示例|quoted|example)\s*[:：]/i.test(clause)) continue;
    const currentOnly = resetsContextInputBoundary(clause);
    // "不用保存资料" must not backtrack to the bare "不" + the "用" inside "不用",
    // which would read as a blanket "do not use data" and clear every source.
    const deny = /(?:不要|请勿|禁止|不允许|不用|无需|别|不(?!用))(?:再|去|主动|自动)?\s*(?:读取|读|看|访问|查询|查|加载|使用|用|参考|调用)|\b(?:do not|don['’]t|never)\s+(?:read|access|load|use|retrieve|consult)\b/i.test(clause);
    const permit = /(?:现在|本轮|接下来)?(?:可以|允许|同意|授权).{0,8}(?:读取|读|看|访问|查询|加载|使用)|\b(?:now\s+)?(?:you may|allow|authorize|permit)\b.{0,16}\b(?:read|access|load|use|retrieve)\b/i.test(clause);
    const broad = /资料|私人资料|个人资料|任何资料|已存资料|已保存的资料|所有资料|private\s+(?:data|information|materials)|personal\s+(?:data|information)|stored\s+(?:data|information)/i.test(clause);
    const sources = namedSources(clause);
    const allPrivate = /私人资料|个人资料|任何资料|所有资料|全部资料|已存资料|已保存的资料|private\s+(?:data|information|materials)|personal\s+(?:data|information)|stored\s+(?:data|information)/i.test(clause);
    if (currentOnly || deny && (allPrivate || broad && sources.length === 0)) allowed.clear();
    if (!deny && !permit) continue;
    const onlyGrant = permit && !deny && /(?:只|仅)|\bonly\b/i.test(clause);
    if (onlyGrant) allowed.clear();
    for (const source of sources) {
      if (onlyGrant) allowed.add(source);
      else if (deny) allowed.delete(source);
      else allowed.add(source);
    }
    if (permit && !deny && broad && sources.length === 0 && !/(?:只|仅)|\bonly\b/i.test(clause)) PRIVATE_CONTEXT_SOURCES.forEach((source) => allowed.add(source));
  }
  return { version: "context-read/v1", allowedSources: PRIVATE_CONTEXT_SOURCES.filter((source) => allowed.has(source)) };
}

export function contextSourceAllowed(scope: ContextReadScope | undefined, source: PrivateContextSource): boolean {
  return !scope || scope.allowedSources.includes(source);
}

export function memorySourceAllowed(scope: ContextReadScope | undefined, source: string): boolean {
  const category = source === "profile_signal" ? "memory" : source === "session" ? "history" : source;
  return PRIVATE_CONTEXT_SOURCES.includes(category as PrivateContextSource) && contextSourceAllowed(scope, category as PrivateContextSource);
}

export function intersectContextReadScopes(left: ContextReadScope | undefined, right: ContextReadScope): ContextReadScope {
  if (!left) return { version: "context-read/v1", allowedSources: [...right.allowedSources] };
  return { version: "context-read/v1", allowedSources: right.allowedSources.filter((source) => left.allowedSources.includes(source)) };
}

export function contextToolAllowed(scope: ContextReadScope | undefined, tool: string, params: Record<string, unknown> = {}): boolean {
  if (!isRestrictedContextReadScope(scope)) return true;
  if (PUBLIC_TOOLS.includes(tool) || tool === "delegate_research" || tool === "transfer_to_agent") return true;
  const sources = contextToolSources(tool, params);
  return sources.length > 0 && (tool === "get_profile"
    ? sources.some((source) => contextSourceAllowed(scope, source))
    : sources.every((source) => contextSourceAllowed(scope, source)));
}

const PUBLIC_TOOLS = ["web_search", "fetch_jd_content", "get_weather", "search_place", "parse_resume", "decode_black_market_terms", "search_jobs", "export_file"];
export function contextToolSources(tool: string, params: Record<string, unknown> = {}): PrivateContextSource[] {
  if (tool === "get_profile") return ["profile", "cv", "reference_resume", "memory"];
  if (PUBLIC_TOOLS.includes(tool)) return [];
  if (tool === "read_file") {
    const path = String(params.path || params.file || "");
    return [/参考|reference/i.test(path) ? "reference_resume" : /简历|resume|\bcv\b/i.test(path) ? "cv" : "project_file"];
  }
  if (tool === "read_base_resume_draft" || tool === "revise_base_resume_draft" || tool === "apply_base_resume_draft" || tool === "export_base_resume") return ["cv"];
  if (tool === "get_scan_status") return ["jd"];
  if (tool === "preview_offer_decision" || tool === "record_offer_decision") return ["offer_report", "application"];
  if (tool === "delegate_research" || tool === "transfer_to_agent") return [...PRIVATE_CONTEXT_SOURCES];
  const source: PrivateContextSource | undefined = /reference/.test(tool) ? "reference_resume"
    : /profile|positioning|directions/.test(tool) ? "profile"
      : /offer/.test(tool) ? "offer_report" : /report/.test(tool) ? "jd_report"
        : /jd_context/.test(tool) ? "jd" : /application|pipeline/.test(tool) ? "application" : undefined;
  return source ? [source] : [];
}
