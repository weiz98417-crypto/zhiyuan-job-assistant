import { createHash } from "crypto";

export function readCollaborationAuthorization(messages: unknown[], kind: "research" | "handoff",
  targetAgentId: string, goal: string): { turnId: string; quote: string; hash: string } {
  const user = [...messages].reverse().map(record).find((entry) => entry.role === "user");
  const quote = typeof user?.content === "string" ? user.content : "";
  const turnId = typeof user?.id === "string" ? user.id : typeof user?.itemId === "string" ? user.itemId : "";
  const aliases: Record<string, string[]> = { general: ["general", "通用"], resume: ["resume", "简历"], evaluate: ["evaluate", "岗位评估", "JD评估"] };
  const stripQuoted = (value: string) => value.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'|‘[^’]*’|`[^`]*`/g, "");
  const command = kind === "research" ? "(?:委派|委托|交给|delegate)" : "(?:交接|移交|交给|handoff|transfer)";
  // The model may wrap the authorized scope in parenthetical examples; compare the
  // core text so a faithful expansion of the user's request is not rejected.
  const normalize = (value: string) => value.replace(/[（(][^（）()]*[）)]/g, "").replace(/\s/g, "");
  const segments = quote.split(/[。！？；;\n]/);
  const authorized = segments.some((segment) => {
    const unquoted = stripQuoted(segment);
    const action = new RegExp(command, "i").exec(unquoted);
    const prefix = action ? unquoted.slice(0, action.index) : "";
    const suffix = action ? unquoted.slice(action.index) : "";
    const direct = /^(?:\s|可选辅助研究[：:]|辅助研究[：:])*(?:(?:请|麻烦|现在|立即|直接|帮我|我想让你|请你|请帮我|麻烦你|我授权|我明确授权并|授权)\s*|please\s+)?(?:(?:先|实际|现在|立即|直接)\s*)*(?:(?:将|把)[^，,:：]{1,80})?$/i.test(prefix);
    const conditional = /(?:如果|假如|假设|倘若|除非|暂不|不要|不允许|不得|请勿|do not|don't|unless|\bif\b)/i.test(unquoted.replace(goal, ""));
    if (conditional || /[?？]/.test(quote)) return false;
    const aliasExplicit = Boolean(action) && Boolean(aliases[targetAgentId]?.some((alias) => new RegExp("^" + command + "(?:\\s|给|to\\s+)*" + alias
      + "(?=\\s|专家|代理|Agent|研究|继续|解释|评估|[，,:：]|$)", "i").test(suffix)));
    if (action && direct && aliasExplicit && normalize(segment).includes(normalize(goal))) return true;
    if (kind !== "research") return false;
    // A natural "请（业务）专家研究…市场/薪资/来源…" request is an explicit research
    // authorization even without the literal 委派 verb; keep the target/scope guards.
    const researchRequest = /(?:请|让|找|麻烦)?(?:(?:先|实际|现在|立即|直接)\s*)?(?:相关|专业|业务)?(?:专家|general|通用)(?:实际)?(?:研究|调研|分析|查|核对|解释)/i.test(unquoted)
      && /(?:市场|薪资|工作内容|来源|证据|门槛|岗位|要求|简历|故事|经历)/i.test(unquoted);
    const aliasPresent = targetAgentId === "general"
      ? /专家|general|通用/i.test(unquoted)
      : targetAgentId === "resume"
        ? /简历专家|resume\s*专家/i.test(unquoted)
        : targetAgentId === "evaluate"
          ? /岗位(?:评估)?专家|evaluate\s*专家/i.test(unquoted)
          : false;
    return researchRequest && aliasPresent;
  });
  if (!turnId || quote.length > 8_000 || goal.length < 4 || goal.length > 500 || !authorized) {
    throw new Error(kind === "research" ? "研究委派需要当前持久化用户消息明确执行目标专家和研究范围"
      : "主责交接需要当前持久化用户消息明确执行目标专家和目标");
  }
  return { turnId, quote, hash: createHash("sha256").update(quote).digest("hex") };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
