/**
 * G-03：题目主题去重。
 *
 * 题干字符串去重挡不住“同一能力换个问法”。这里给每道主问题一个**单一主主题**，
 * 同一场同一主题最多出现 `maxPerTheme` 次；超过就让生成器换题或使用兜底题。
 */

export type InterviewQuestionTheme =
  | "self_intro"
  | "motivation"
  | "metric_caliber"
  | "review_retro"
  | "sql_data"
  | "bi_dashboard"
  | "reporting"
  | "cross_team"
  | "delivery_pressure"
  | "analysis_method"
  | "general";

const THEME_PATTERNS: Array<[InterviewQuestionTheme, RegExp]> = [
  ["self_intro", /自我介绍|介绍一下自己|1-2\s*分钟.*介绍/],
  ["motivation", /为什么(?:来|选择|想加入|看好)|岗位理解|职业规划|为什么这个岗位|怎么看这个岗位/],
  ["metric_caliber", /口径|指标定义|统计规则|同一指标|对齐.*口径|口径.*对齐/],
  ["review_retro", /复盘|大促|双11|双十一|活动.*总结/],
  ["cross_team", /跨团队|跨部门|协作|推动.*(?:团队|部门|IT)|沟通.*(?:分歧|不认可)|IT\s*(?:配合|部署)/],
  ["delivery_pressure", /催数|催得|很急|赶时间|时效|按时交付|顶住压力/],
  ["bi_dashboard", /Power\s*BI|PowerBI|Tableau|看板|BI\b|经营分析看板/],
  ["reporting", /周报|日报|月报|报表体系|报表产出/],
  ["sql_data", /\bSQL\b|取数|数据仓库|埋点|数据表|查询逻辑/],
  ["analysis_method", /拆解|归因|异常|转化率|GMV|分析模型|指标体系/],
];

/** 一道题只取一个主主题，避免一个问句同时打满多个主题配额。 */
export function classifyQuestionTheme(question: string): InterviewQuestionTheme {
  const text = String(question || "");
  for (const [theme, pattern] of THEME_PATTERNS) {
    if (pattern.test(text)) return theme;
  }
  return "general";
}

export function countQuestionThemes(questions: string[]): Map<InterviewQuestionTheme, number> {
  const counts = new Map<InterviewQuestionTheme, number>();
  for (const question of questions) {
    const theme = classifyQuestionTheme(question);
    counts.set(theme, (counts.get(theme) || 0) + 1);
  }
  return counts;
}

/** 这道题加入后会把某个主题顶过配额时，返回该主题。 */
export function saturatedThemeFor(
  question: string,
  previousQuestions: string[],
  maxPerTheme = 2,
): InterviewQuestionTheme | null {
  const theme = classifyQuestionTheme(question);
  if (theme === "general") return null;
  const used = countQuestionThemes(previousQuestions).get(theme) || 0;
  return used >= maxPerTheme ? theme : null;
}

export const THEME_LABELS: Record<InterviewQuestionTheme, string> = {
  self_intro: "自我介绍",
  motivation: "动机/岗位理解",
  metric_caliber: "指标口径",
  review_retro: "复盘",
  sql_data: "SQL/取数",
  bi_dashboard: "BI/看板",
  reporting: "报表体系",
  cross_team: "跨团队协作",
  delivery_pressure: "交付压力",
  analysis_method: "分析方法",
  general: "其他",
};

export function formatThemeCounts(counts: Map<InterviewQuestionTheme, number>): string {
  return [...counts.entries()].map(([theme, count]) => `${THEME_LABELS[theme]}×${count}`).join("、");
}

const FALLBACKS: Record<string, string[]> = {
  intro: ["请用 1-2 分钟做一个自我介绍，重点说明你与这个岗位最相关的一段经历，以及你在这段经历里具体负责的部分。"],
  tech: [
    "请举一个你用 SQL 定位数据异常并给出业务结论的例子，说明你取了哪些表、怎么验证。",
    "请介绍一次你搭建或维护报表体系的经历，说明你如何保证数据准确和按时交付。",
    "请介绍一次你推动指标口径统一的经历，说明分歧点和你最终怎么定规则。",
    "请介绍一次你做业务分析并影响业务决策的经历，说明你的判断依据和结果。",
  ],
  behavioral: [
    "请介绍一次你和同事在结论或方案上产生分歧的经历，你怎么处理、最后结果如何。",
    "请介绍一次时间很紧、需要顶住压力交付的经历，你怎么取舍和保证质量。",
    "请介绍一次你主动发现问题并推动改进的经历，谁参与、你怎么推进。",
  ],
  reverse: ["你最希望向面试官了解这个岗位或团队的哪一点？为什么？"],
};

/** 选一道不与已覆盖主题超限的兜底题。 */
export function pickFallbackQuestion(phase: string, previousQuestions: string[], maxPerTheme = 2): string {
  const pool = FALLBACKS[phase] || FALLBACKS.tech;
  for (const question of pool) {
    if (!saturatedThemeFor(question, previousQuestions, maxPerTheme)) return question;
  }
  return pool[pool.length - 1];
}
