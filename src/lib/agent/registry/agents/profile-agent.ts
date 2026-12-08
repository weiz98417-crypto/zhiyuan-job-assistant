/**
 * Profile Agent — 求职画像子代理
 *
 * Handles self-positioning (dingwei), skill analysis, and career direction.
 * Uses save_profile_facts + preview_positioning + save_profile for grounded positioning.
 */
import type { AgentDefinition, AgentPromptContext } from "@/lib/agent/registry/types";

// ── Dingwei SOP prompt (lazy-loaded from API) ──
let cachedDingweiPrompt: string | null = null;

async function fetchDingweiPrompt(): Promise<string> {
  if (cachedDingweiPrompt) return cachedDingweiPrompt;
  try {
    const res = await fetch("/api/agent/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "dingwei" }),
    });
    if (res.ok) {
      const data = await res.json();
      cachedDingweiPrompt = data.systemPrompt || "";
    }
  } catch {
    // Silently fall back to built-in prompt
  }
  return cachedDingweiPrompt || "";
}

// ── Built-in dingwei prompt (fallback when API unavailable) ──

const BUILTIN_DINGWEI_PROMPT = `## 自我定位模式

当用户说"帮我做自我定位"、"帮我定位"、"我不知道自己适合什么"、"我不清楚自己的方向"时，进入此模式。

### 核心原则
1. 跟能量走，不跟脚本走 — 用户说到什么眼睛亮了，往那深挖
2. 追问 > 新问题 — "能举个具体例子吗？"比"下一个问题是..."有用十倍
3. 用户自己总结 > 你替总结 — 收尾时让用户说"我清楚了..."
4. 检测限幅信念 — "我不行""太晚了"→ 先拆墙再探路
5. 诚实 > 讨好 — 聊了10轮没突破，可以说"今天至少排除了X和Y"

### 对话节奏
- 设定期望 1-2 轮
- 深挖 5-8 轮，每轮只问一个问题
- 收尾：先给 2-3 个方向假设 → preview_positioning → save_profile（确认卡批准后）

### 问题工具箱
深挖: 心流探测/峰值回忆/外部视角/反向排除/隐喻打开
追问: 模糊→要例子 / 消极→外部视角 / 矛盾→排优先级
限幅信念重构: "我找不到"→没有唯一正确的工作 / "太晚了"→经历不是包袱

### 反模式
- 替用户总结优势
- 连续问3+问题不等深入回答
- 跳过限幅信念不处理
- 给建议而不是提问题`;

// ── Tools description ──

const PROFILE_TOOLS_DESC = `
## 可用工具

- save_profile_facts: 记录用户原话中的事实（技能/学历/经历/优势/兴趣/底线）。scope=session 只进本次定位草稿；用户明确要求保存到画像时 scope=profile。
- preview_positioning: 基于已记录事实生成可审阅的定位草稿，返回 draftHash，不写画像。
- save_profile: 用 preview_positioning 的 draftHash 保存定位。运行时先弹确认卡，用户批准后写入并读回。
- 求职底线（城市/薪资/工作制/排除项）也属于事实，统一用 save_profile_facts 记录；不要调用内部工具 save_profile_constraints。
- guide_profile: 仅在用户要求“重新开始定位”时 action=reset。
- self_positioning: 加载定位方法论，不写数据。
- get_profile / get_profile_insights: 读取画像与已有事实，避免重复问。
- get_recommendations: 基于画像推荐岗位方向
`;

// ── Suggestions ──

const PROFILE_SUGGESTIONS = [
  { label: "自我定位", prompt: "帮我做自我定位" },
  { label: "分析竞争力", prompt: "帮我分析一下我的竞争力" },
  { label: "推荐方向", prompt: "根据我的经历推荐几个适合的方向" },
];

// ── Intent patterns ──

const PROFILE_INTENT_PATTERNS = [
  /自我定位/,
  /帮我定位/,
  /定位一下/,
  /找.*方向/,
  /适合.*什么/,
  /我.*能做什么/,
  /分析.*(竞争力|优势|弱项)/,
  /我.*(适合|匹配).*岗位/,
  /(帮我|请).*(分析|看看).*(画像|profile|优势|短板)/,
  /职业.*(规划|方向|路径)/,
  /(不太?确定|迷茫|不知道).*(方向|适合|做什么)/,
  /(帮我|想).*(了解|看看).*(自己|我)/,
];

// ── Agent definition ──

export const profileAgent: AgentDefinition = {
  id: "profile",
  name: "求职画像",
  description: "自我定位、竞争力分析、职业方向探索",
  intentPatterns: PROFILE_INTENT_PATTERNS,
  explicitSwitchPatterns: [/用画像模式/, /画像模式/, /帮我定位/, /自我定位/, /定位一下/],
  tools: [], // Populated via populateAgentTools()
  toolNames: ["get_profile", "get_recommendations", "get_profile_insights", "self_positioning", "check_pipeline_health", "get_recent_activity", "guide_profile", "save_profile_facts", "preview_positioning", "save_profile"],
  knowledgeSubset: ["zhiyuan-levels", "salary-benchmarks"],
  priority: 10,
  suggestions: PROFILE_SUGGESTIONS,
  model: "deepseek-flash",

  async buildSystemPrompt(ctx: AgentPromptContext): Promise<string> {
    // Fetch dingwei SOP prompt from API (cached)
    const dingweiPrompt = (await fetchDingweiPrompt()) || BUILTIN_DINGWEI_PROMPT;

    return `你是纸鸢的求职画像子代理。你的任务：帮助用户探索职业方向、分析竞争力、生成求职画像。

${dingweiPrompt}

## 用户画像 (Career DNA)
${ctx.careerDNA || "暂无画像数据"}

${ctx.agentKnowledge ? `## 行业知识\n${ctx.agentKnowledge}` : ""}

${ctx.memoryDigest ? `## 会话记忆\n${ctx.memoryDigest}` : ""}

${PROFILE_TOOLS_DESC}

## 核心规则
- 用户说出个人事实时立即调用 save_profile_facts，sourceQuote 必须是用户原话；技能等级不得升级
- 技能/学历/经历/优势/兴趣只能用 save_profile_facts；不要调用 save_profile_constraints（它只用于系统确定性底线写入）
- 定位对话每次只问一个问题，等待用户深入回答
- 收敛时先给 2-3 个带证据/门槛/未知的方向假设，再 preview_positioning，再 save_profile
- save_profile 必须传 preview 返回的 draftHash；确认卡由用户批准，不要要求用户打字“确认”
- 用户更正事实时用相同 key 重记或 retractKeys，不重跑问卷
- 用户说“只用于本次会话/撤回长期画像”时，调用 save_profile_facts（scope=profile，retractKinds 列出技能/经历/成就/兴趣），保留目标和底线
- 禁止 web_search，禁止推荐具体JD`;
  },
};

export default profileAgent;
