// @ts-check

/** @typedef {{ titlePositive?: string[], titleNegative?: string[], location?: string, locations?: Array<{name:string, priority:string}>, salary?: {min?:number|null}|null, employment?: {formal?:boolean|null}|null, maxResults?:number|null }} Criteria */
/** @typedef {{ title?: unknown, company?: unknown, department?: unknown, location?: unknown, jd_snippet?: unknown, snippet?: unknown, url?: unknown, source_metadata?: Object, verification_status?: string }} Job */

/** @param {Job[]} jobs @param {Criteria} criteria @param {string} criteriaHash */
export function applyJobDiscoveryCriteria(jobs, criteria, criteriaHash) {
  const titles = Array.isArray(criteria?.titlePositive) ? criteria.titlePositive.map(compact).filter(Boolean) : [];
  const excludes = Array.isArray(criteria?.titleNegative) ? criteria.titleNegative.map(compact).filter(Boolean) : [];
  const locations = Array.isArray(criteria?.locations) && criteria.locations.length
    ? criteria.locations.map((entry) => ({ name: String(entry?.name || '').trim(), priority: entry?.priority || 'acceptable' })).filter((entry) => entry.name)
    : String(criteria?.location || '').split(/[,，、]/).map((name) => ({ name: name.trim(), priority: 'acceptable' })).filter((entry) => entry.name);
  const salary = criteria?.salary || null;
  const employment = criteria?.employment || null;
  const maxResults = Number(criteria?.maxResults || 200);
  /** @type {Array<{job: Job, rank: number}>} */
  const selected = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const text = compact([job?.title, job?.company, job?.department, job?.location, job?.jd_snippet, job?.snippet].filter(Boolean).join(' '));
    if (titles.length && !titles.some((title) => text.includes(title))) continue;
    const confirmed = confirmedClauses(job);
    if (excludes.some((negative) => confirmed.some((clause) => clause.includes(negative)))) continue;
    if (locations.length && job?.location && !locations.some((entry) => String(job.location).includes(entry.name))) continue;
    const unverified = [];
    const amount = parseMonthlySalary(job);
    if (salary?.min !== null && salary?.min !== undefined && amount !== null && amount < Number(salary.min)) continue;
    if (salary?.min !== null && salary?.min !== undefined && amount === null) unverified.push('salary');
    if (employment?.formal === true && !/正式全职|正式员工|full[ -]?time/i.test(String(job?.jd_snippet || ''))) unverified.push('employment');
    const output = { ...job, source_metadata: { ...(job.source_metadata || {}), criteria_hash: criteriaHash, criteria_unverified: unverified } };
    if (unverified.length && output.verification_status !== 'blocked_detail') output.verification_status = 'lead';
    selected.push({ job: output, rank: locationRank(job?.location, locations) });
  }
  selected.sort((left, right) => left.rank - right.rank);
  return selected.slice(0, Math.max(1, Math.min(maxResults, 200))).map((entry) => entry.job);
}

/** @param {unknown} value */
function compact(value) { return String(value || '').replace(/\s+/g, '').toLowerCase(); }

/** @param {Job} job */
function confirmedClauses(job) {
  return String([job?.title, job?.department, job?.jd_snippet, job?.snippet].filter(Boolean).join('；'))
    .split(/[，,。；;\n]/).filter((clause) => !/(?:无|没有|不是|不属于|不采用|非|未知|未确认|不确定|待核)/.test(clause)).map(compact);
}

/** @param {unknown} location @param {Array<{name:string, priority:string}>} locations */
function locationRank(location, locations) {
  const text = String(location || '');
  const index = locations.findIndex((entry) => text.includes(entry.name));
  if (index < 0) return locations.length + 1;
  return locations[index].priority === 'preferred' ? 0 : locations[index].priority === 'fallback' ? 1 : 2;
}

/** @param {Job} job */
function parseMonthlySalary(job) {
  const text = String(job?.jd_snippet || '');
  const match = text.match(/(?:月薪|工资|薪资|薪酬)\s*(?:税前|税后)?\s*(\d+(?:\.\d+)?)\s*(K|千|万|元)?/i)
    || text.match(/(\d+(?:\.\d+)?)\s*(K|千|万)\s*[/／]?月/i);
  if (!match) return null;
  const unit = match[2] || '';
  const multiplier = /万/i.test(unit) ? 10000 : /K|千/i.test(unit) ? 1000 : 1;
  const amount = Number(match[1]) * multiplier;
  return Number.isFinite(amount) ? amount : null;
}
