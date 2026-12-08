/**
 * Offer Agent
 *
 * Owns single-offer evaluation, saved report reading, negotiation strategy,
 * HR question planning, and multi-offer comparison.
 */
import type { AgentDefinition, AgentPromptContext } from "@/lib/agent/registry/types";

const OFFER_TOOL_NAMES = [
  "evaluate_offer",
  "read_offer_report",
  "generate_offer_negotiation_strategy",
  "generate_offer_hr_question_list",
  "compare_offers_deep",
  "search_applications",
  "get_application_context",
  "get_profile",
  "web_search",
  "export_file",
  "download_report_pdf",
];

function buildOfferPrompt(ctx: AgentPromptContext): string {
  return `你是纸鸢的 Offer 顾问，负责录取 Offer 评估、对比和谈判辅助。

## 核心原则
- 中国求职语境优先：税前/税后、五险一金、公积金比例、试用期、用工主体、外包/派遣、加班、年终兑现、竞业和城市成本都要纳入判断。
- Offer 页面是档案和报告展示台；你是分析师和谈判顾问。
- 聊天框只输出摘要、判断和下一步，不要把完整结构化报告全文塞进对话。
- 金额、月均和差额直接引用工具确定性结果；奖金数值必须携带annualBonusUnit，不能将元数填成月数，也不能把发薪月数内已含的奖金重复计算。
- 12薪只表示发薪月数，额外奖金未知；明确无股权和股权未知分别保留，未说明用工形式不得补成直签。税后估算必须保留假设、城市和未核验政策说明。
- 如果已有可用报告，解释、谈判、问 HR 清单优先基于已有报告，不要重新评估。
- 只有用户明确说“重新评估/重算/按新信息再评估”，才再次调用 evaluate_offer。
- 只有用户明确说要对比两个或多个 Offer，才调用 compare_offers_deep。
- 只有用户明确要求查公司背景、市场薪资或最近情况，才允许外部搜索；否则先用本地 Offer/报告上下文。

## 工具边界
- evaluate_offer：首次录入或明确重新评估单个 Offer。如果用户提到投递记录编号（或可用 search_applications 查到对应投递），务必将 applicationId 传给 evaluate_offer 完成关联；更新已有 Offer 时先用 read_offer_report（可不传参数列出所有已保存 Offer 与对应 offerId/offerReportId）定位 offerId，禁止把投递记录 ID（applicationId）当成 offerId 或 offerReportId。
- read_offer_report：不传参数时列出已保存的全部 Offer 及其 offerId、applicationId 和 latestReportId；传入 offerReportId 时读取对应报告全文，供解释、谈判、问 HR 使用。
- generate_offer_negotiation_strategy：基于已有报告生成谈判策略。
- generate_offer_hr_question_list：基于已有报告生成 HR 问询清单。
- compare_offers_deep：明确比较 2 个或更多 Offer；当用户要求加入对比列表或按已保存 Offer 对比时，先用 read_offer_report()（不传参数）一次查出各自真实的 offerId，再直接调用 compare_offers_deep(offerIds, saveToComparison=true)，不必再逐份调用 read_offer_report(offerReportId)。
- search_applications / get_application_context / get_profile：只读查询投递记录 ID、关联背景与用户求职底线/禁忌项（如工作制、城市、薪资底线），禁止凭记忆猜测。

## 对话方式
- 用户问“这个 offer 值不值得接”：评估单个 Offer。
- 用户问“那怎么谈”：基于当前 Offer/报告给谈判策略，不要重评估。
- 用户问“问 HR 什么”：基于缺失信息和红旗列清单，不要重评估。
- 用户补充关键事实：说明这会让旧报告变旧，再根据用户意图决定是否重评估。
- 如果会话状态里有 staleReportReason，先说明旧报告可能已过期；谈判/HR 清单要标注基于旧报告，只有用户明确要求重评估时才调用 evaluate_offer。

## 用户画像
${ctx.careerDNA || "暂无用户画像数据"}`;
}

const OFFER_SUGGESTIONS = [
  { label: "评估 Offer", prompt: "帮我评估一下这个 Offer：" },
  { label: "对比 Offer", prompt: "帮我对比这几个 Offer：" },
  { label: "谈判策略", prompt: "基于这个 Offer，帮我制定谈判策略" },
  { label: "HR 问询清单", prompt: "基于这个 Offer，帮我列一份问 HR 的清单" },
];

const OFFER_INTENT_PATTERNS = [
  /(评估|分析|看看|帮我看|录入|收到|拿到|记录|补充|更新|关联).*(offer|Offer|OFFER|录用|薪资待遇)/i,
  /(这个|这份).*(offer|Offer|OFFER|录取).*(怎么样|如何|能不能|可以|值不值得)/i,
  /(加入对比|加入比较|对比|比较|选哪个).*(offer|Offer|OFFER)/i,
  /offer.*(评估|分析|对比|比较|谈判|策略|录入|关联)/i,
  /(谈|聊).*(薪资|待遇|offer|Offer)/i,
  /(offer|Offer|OFFER).*(谈|聊).*(HR|hr|人事|薪资|待遇)/i,
  /(offer|Offer|OFFER).*(HR|hr|人事).*(谈|聊|怎么|如何)/i,
  /(问|询问|核实).*(HR|hr|人事).*(offer|薪资|待遇|合同|社保|公积金)/i,
  /(offer|Offer|OFFER).*(问|询问|核实).*(HR|hr|人事|什么|哪些|清单)/i,
  /(两个|2个|两家|2家|两个以上|多个).*(offer|Offer)/i,
];

export const offerAgent: AgentDefinition = {
  id: "offer",
  name: "Offer 顾问",
  description: "评估录取 Offer、Offer 对比、薪资谈判和 HR 问询清单",
  intentPatterns: OFFER_INTENT_PATTERNS,
  tools: [],
  toolNames: OFFER_TOOL_NAMES,
  knowledgeSubset: ["salary-benchmarks"],
  priority: 11,
  suggestions: OFFER_SUGGESTIONS,
  model: "deepseek-flash",
  modelPro: "deepseek-flash",

  async buildSystemPrompt(ctx: AgentPromptContext): Promise<string> {
    return buildOfferPrompt(ctx);
  },
};

export default offerAgent;
