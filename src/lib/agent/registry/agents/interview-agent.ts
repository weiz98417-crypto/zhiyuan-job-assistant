/**
 * Interview Agent — 面试教练子代理
 *
 * Migrated from Phase 1 coach overlay pattern:
 * - buildInterviewCoachOverlay() imported directly (unchanged)
 * - INTERVIEW_TOOLS imported directly (unchanged)
 * - detectCoachIntent() patterns migrated to intentPatterns
 */
import type { AgentDefinition, AgentPromptContext } from "@/lib/agent/registry/types";
import { buildInterviewCoachOverlay } from "@/lib/agent/interview-coach-prompt";
import { INTERVIEW_TOOLS } from "@/lib/agent/tools/interview-tools";
import { inferCoachMode } from "@/lib/agent/knowledge/registry/company-mode-map";
import type { CoachMode } from "@/types";
import { COACH_MODES } from "@/types";

const inferMode = inferCoachMode;

// ── Build tools description text (only interview tools) ──

function buildInterviewToolListText(): string {
  const lines = [
    ...INTERVIEW_TOOLS.map(
      (t) =>
        `- ${t.name}: ${t.description} (${Object.entries(t.parameters)
          .map(([k, p]) => `${k}${p.required ? "" : "?"}: ${p.description}`)
          .join(", ")})`,
    ),
    "- delegate_research: 用户明确授权后，把只读研究委派给岗位评估或简历专家的独立持久化 Run；required 结果必须纳入备战计划。",
    "- get_application_context: 读取指定申请绑定的 JD、报告、事件和投递快照，专家研究前先锁定正确来源。",
  ];
  return `\n## 可用工具\n\n${lines.join("\n")}`;
}

// ── Suggestions ──

const INTERVIEW_SUGGESTIONS = [
  { label: "出面试题", prompt: "帮我出几道面试题" },
  { label: "JD专项", prompt: "根据我投过的JD出专项面试题" },
  { label: "项目深挖", prompt: "针对我简历里的项目深挖提问" },
  { label: "搜面经", prompt: "帮我搜一下目标公司的面经" },
  { label: "模拟面试", prompt: "帮我做一次模拟面试练习" },
  { label: "评分回答", prompt: "帮我评一下刚才的回答" },
];

// ── Intent patterns (migrated from detectCoachIntent) ──

const INTERVIEW_INTENT_PATTERNS = [
  /面试.*(练习|模拟|准备|教练|训练)/,
  /(准备|练习|模拟|训练).*面试/,
  /帮我.*出.*(题|面试)/,
  /怎么.*(答|说|面)/,
  /(这个|这份|刚才|上面|之前).*(JD|jd|岗位|职位).*(代码|编程|准备|重点|考察|面试)/,
  /(代码|编程).*(考|考察|准备).*(JD|jd|岗位|职位|这个|这份)/,
  /(练习一下|练一练|练一下).*面/,
  /(面经|面试题)/,
  /帮我.*(评分|打分).*(回答|面试)/,
];

const SESSION_STATE_RULES = `
## 面试会话状态优先级

- 如果提示里存在 "Active Interview Session"，它就是当前模拟面试的事实源。
- 只能使用该 session 的 planSnapshot、questionGraph、transcript、scoreArtifacts 和 recap 推进面试。
- 不要因为用户纠正“一次一题”等格式问题而丢失原 JD/简历绑定。
- 已有 active session 时，不要重新生成整套题目计划；每轮只推进当前题、一个追问或一个新的主问题。
- 用户请求评分或复盘时，优先使用已保存 transcript 和 questionGraph，不要要求用户重新粘贴已经回答过的内容。
- 用户提到另一份 JD/简历时，不能静默切换；只有显式且高置信匹配时才允许切换或重开，否则作为补充上下文或先问一句澄清。
`;

// ── Agent definition ──

export const interviewAgent: AgentDefinition = {
  id: "interview",
  name: "面试教练",
  description: "出题、模拟面试、回答评分",
  intentPatterns: INTERVIEW_INTENT_PATTERNS,
  explicitSwitchPatterns: [/用面试教练/, /切换到面试/, /面试模式/],
  tools: INTERVIEW_TOOLS,
  toolNames: [...INTERVIEW_TOOLS.map(t => t.name), "start_interview_session", "prepare_interview_full", "delegate_research", "get_application_context", "save_interview", "create_reminder", "read_file", "get_reference_detail", "get_recent_jd_context", "search_applications", "get_report_detail"],
  knowledgeSubset: ["interview-styles"],
  priority: 10,
  suggestions: INTERVIEW_SUGGESTIONS,
  model: "deepseek-flash",

  async buildSystemPrompt(ctx: AgentPromptContext): Promise<string> {
    // Load soul from agent.md
    const { loadAgentMD } = await import("@/lib/agent/load-agent-md");
    const soul = loadAgentMD("interview");

    // Extract company/role from messages for coach overlay
    const allUserText = ctx.currentMessages.filter(m => m.role === "user").map(m => m.content).join("\n");
    const companyMatch = allUserText.match(/(?:面试|准备|应聘|投).*(?:字节|腾讯|阿里|百度|美团|小米|京东|拼多多|快手|小红书|滴滴|B站|网易|华为|微软|谷歌)/)?.[0]
      || allUserText.match(/(?:公司|企业).*?是[「「]?(.{2,12})[」」]?/)?.[1];
    const roleMatch = allUserText.match(/(?:岗位|职位|应聘|投|面).*?(?:是|的|为)[「「]?(.{2,20}工程师|.{2,10}经理|.{2,10}设计师|.{2,10}产品|.{2,10}运营)[」」]?/)?.[1]
      || allUserText.match(/(.{2,10})(?:岗位|职位|方向)/)?.[1];
    const mode = inferMode(companyMatch || "");

    // Build coach overlay (cvText comes from session binding at tool layer; the
    // former browser-storage read here was dead server-side code — removed in Spec 25)
    const coachOverlay = buildInterviewCoachOverlay({ jdCompany: companyMatch, jdRole: roleMatch, mode });

    const parts = [soul.body, "", SESSION_STATE_RULES, "", coachOverlay, "", "## 用户画像 (Career DNA)", ctx.careerDNA || "暂无画像数据", ""];
    if (ctx.agentKnowledge) parts.push("## 面试知识", ctx.agentKnowledge, "");
    if (ctx.memoryDigest) parts.push("## 会话记忆", ctx.memoryDigest, "");

    const toolsText = buildInterviewToolListText();
    if (toolsText) parts.push(toolsText);

    return parts.join("\n");
  },
};

export default interviewAgent;
