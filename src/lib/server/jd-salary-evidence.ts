import { extractSalaryFromJD } from "./salary-extraction";
import type { SalaryBenchmarkEntry } from "./salary-benchmarks-store";

export async function loadJDSalaryEvidence(jdText: string, options: { city?: string; role?: string; language?: "zh" | "en" } = {}): Promise<{ text: string; sourceLabel?: string }> {
  let benchmark: SalaryBenchmarkEntry | null = null;
  try {
    const { lookupBenchmark, detectLevelBand } = await import("./salary-benchmarks-store");
    const { familyForRole } = await import("./question-bank");
    const city = options.city || ["北京", "上海", "深圳", "广州", "杭州", "成都", "武汉", "南京", "苏州", "西安", "长沙", "天津", "重庆", "郑州", "东莞", "青岛", "沈阳", "宁波", "昆明"].find((name) => jdText.includes(name));
    benchmark = await lookupBenchmark(city, familyForRole(options.role || jdText), detectLevelBand(jdText));
  } catch {
    benchmark = null;
  }
  return { text: buildJDSalaryEvidence(jdText, benchmark, options.language), sourceLabel: benchmark?.sourceLabel };
}

export function buildJDSalaryEvidence(jdText: string, benchmark: SalaryBenchmarkEntry | null, language: "zh" | "en" = "zh"): string {
  const localize = (zh: string, en: string) => language === "en" ? en : zh;
  const salary = extractSalaryFromJD(jdText);
  const lines: string[] = [];
  if (salary?.minMonthly !== null && salary?.minMonthly !== undefined && salary.maxMonthly !== null) {
    const matchIndex = jdText.indexOf(salary.matched);
    const salaryContext = jdText.slice(Math.max(0, matchIndex - 10), matchIndex + salary.matched.length + 5);
    const taxBasis = /税后/.test(salaryContext) && !/税前/.test(salaryContext) ? "税后"
      : /税前/.test(salaryContext) && !/税后/.test(salaryContext) ? "税前" : "税前/税后未说明";
    lines.push(localize(`[原文事实] JD 薪资：${salary.minMonthly}–${salary.maxMonthly} 元/月（CNY/month，${taxBasis}）。`,
      `[Source fact] JD salary: ${salary.minMonthly}–${salary.maxMonthly} CNY/month (${taxBasis === "税后" ? "net" : taxBasis === "税前" ? "gross" : "tax basis unspecified"}).`),
    localize(`原文摘录：“${salary.matched}”。区间中点 ${(salary.minMonthly + salary.maxMonthly) / 2} 元/月，是区间算术值，不是市场中位数。`,
      `Source quote: "${salary.matched}". The arithmetic midpoint ${(salary.minMonthly + salary.maxMonthly) / 2} CNY/month is not a market median.`));
  } else {
    lines.push(salary?.negotiable ? localize("[原文事实] JD 薪资面议。", "[Source fact] JD salary is negotiable.")
      : localize("[未知] JD 未提供可安全规范化的人民币月薪区间，币种与周期须核对。", "[Unknown] The JD has no safely normalizable CNY monthly range. Confirm currency and period."));
    const sourceQuote = jdText.split(/[。\n]/).find((clause) => /薪资|月薪|年薪|salary|compensation/i.test(clause));
    if (sourceQuote) lines.push(localize(`原文摘录：“${sourceQuote.trim().slice(0, 200)}”。`, `Source quote: "${sourceQuote.trim().slice(0, 200)}".`));
  }
  if (!benchmark) {
    lines.push(localize("[未知] 市场数据不足：暂无可核验的匹配来源、日期和岗位族，不给出精确市场中位数。", "[Unknown] Insufficient market data: no verifiable matching source, date and job family. No precise market median is available."));
  } else {
    lines.push(localize(`市场数据来源：${benchmark.sourceLabel}。`, `Market source: ${benchmark.sourceLabel}.`),
      localize(`参考范围：城市 ${benchmark.city}；岗位族 ${benchmark.family}；层级 ${benchmark.levelBand || "未指定"}；币种与周期 ${benchmark.unit}。`,
        `Reference scope: city ${benchmark.city}; family ${benchmark.family}; level ${benchmark.levelBand || "unspecified"}; currency/period ${benchmark.unit}.`),
      localize(`采样时间：${benchmark.windowStart || "静态参考，日期见来源标注"} 至 ${benchmark.windowEnd || "日期见来源标注"}。`,
        `Sample window: ${benchmark.windowStart || "static reference; see source date"} to ${benchmark.windowEnd || "see source date"}.`));
    if (benchmark.isStale) {
      lines.push(localize("[估算/方向参考] 数据已过时效，仅作方向参考，不据此输出精确市场数字或谈薪目标。", "[Estimate/directional] Stale data; directional reference only. No precise market amount or negotiation target is justified."));
    } else if (benchmark.source === "static_seed") {
      lines.push(localize(`[估算] 静态参考区间 ${benchmark.p25 ?? "未知"}–${benchmark.p75 ?? "未知"} ${benchmark.unit}；参考中值 ${benchmark.p50 ?? "未知"}，并非经样本验证的市场中位数。`,
        `[Estimate] Static reference range ${benchmark.p25 ?? "unknown"}–${benchmark.p75 ?? "unknown"} ${benchmark.unit}; reference center ${benchmark.p50 ?? "unknown"}, not a sample-verified market median.`));
    } else {
      lines.push(localize(`[已核数据] 岗位机会池 ${benchmark.sampleSize} 条样本：P25 ${benchmark.p25 ?? "未知"}，样本中位数 ${benchmark.p50 ?? "未知"}，P75 ${benchmark.p75 ?? "未知"} ${benchmark.unit}。样本代表性仍需核对。`,
        `[Observed data] Opportunity pool, ${benchmark.sampleSize} samples: P25 ${benchmark.p25 ?? "unknown"}, sample median ${benchmark.p50 ?? "unknown"}, P75 ${benchmark.p75 ?? "unknown"} ${benchmark.unit}. Representativeness requires review.`));
    }
  }
  lines.push(localize("[建议] 核对工作地点、职级、薪资构成和发薪月数，再结合有效的同类岗位样本讨论谈薪区间。", "[Recommendation] Confirm location, level, compensation components and payment months before discussing negotiation using valid comparable samples."),
    localize("本板块为证据参考，未评分，不参与总分。", "This block is an unscored evidence reference, excluded from the overall score."));
  return lines.join("\n\n");
}
