// 用工形式过滤（#9 / 6.4）。默认关闭：字段先贯穿 criteria → 卡片 → scan_queue，
// 需要时用 SCAN_EMPLOYMENT_FORM_FILTER=1 打开。只排除“明确声明为其他形式”的岗位，
// 没有写明形式的岗位保留，避免把未知误判成不匹配。

const EXPLICIT_FORMS = [
  ["intern", /实习|intern(?:ship)?/i],
  ["dispatch", /劳务派遣|派遣|dispatch/i],
  ["outsourcing", /外包|驻场|outsourc/i],
  ["contract", /合同制|项目制|contract(?:or)?/i],
  ["full_time", /全职|正式员工|正式岗|社招|校招|full[\s-]?time/i],
];

/** @param {{title?: string, jd_snippet?: string, department?: string}} job */
export function inferEmploymentForm(job) {
  const text = `${job?.title || ""}\n${job?.department || ""}\n${job?.jd_snippet || ""}`;
  for (const [form, pattern] of EXPLICIT_FORMS) {
    if (pattern.test(text)) return form;
  }
  return null;
}

/**
 * @param {Array<{title?: string, jd_snippet?: string, department?: string}>} jobs
 * @param {string | null | undefined} employmentForm
 * @param {{enabled?: boolean}} [options]
 */
export function applyEmploymentFormFilter(jobs, employmentForm, options = {}) {
  const enabled = options.enabled ?? process.env.SCAN_EMPLOYMENT_FORM_FILTER === "1";
  if (!enabled || !employmentForm || employmentForm === "unknown") return jobs;
  return jobs.filter((job) => {
    const declared = inferEmploymentForm(job);
    return !declared || declared === employmentForm;
  });
}
