// @ts-check
/** Beisen (北森) adapter — public JSON API with Playwright fallback */

import { buildJdSnippet, dedupJobsByUrl, fetchWithTimeout, selectApiKeywords } from './search-keywords.mjs';

const FETCH_TIMEOUT_MS = 10_000;

const DEFAULT_SELECTORS = {
  jobList: '[class*="job-list"], [class*="position-list"], .recruit-list, .list-container',
  jobCard: '[class*="job-item"], [class*="position-item"], .recruit-item, li',
  title: 'a[href], [class*="title"], h3, h4',
  location: '[class*="location"], [class*="city"], [class*="place"]',
  department: '[class*="department"], [class*="team"], [class*="category"]',
  nextPage: '[class*="next"], .pagination .next, a:has-text("下一页"), [rel="next"]',
};

/**
 * Fetch open positions via Beisen public JSON API (`*.zhiye.com/api/Jobad/GetJobAdPageList`).
 *
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
export async function fetchJobsAPI(company, searchContext) {
  const origin = new URL(company.careers_url).origin;
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 120);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 40);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const res = await fetchWithTimeout(
      `${origin}/api/Jobad/GetJobAdPageList`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          PageIndex: 0,
          PageSize: pageSize,
          KeyWords: kw,
          SpecialType: 0,
          PortalBrandType: 1,
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new Error(`Beisen API returned ${res.status} for ${company.name}`);
    }
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.Data) ? json.Data : [];
    const now = new Date().toISOString();

    for (const item of list) {
      const title = String(item?.JobAdNameWithoutJobCode || item?.JobAdName || '').trim();
      const jobAdId = item?.JobAdId || item?.Id;
      if (!title || !jobAdId) continue;
      const locNames = Array.isArray(item.LocNames) ? item.LocNames.filter(Boolean) : [];
      const location = locNames.join('、') || String(item.DetailAddress || company.api_config?.default_location || '').trim();
      const dept = String(item.Category || item.ClassificationOne || '').trim();
      const salaryPart = item.Salary ? `薪资：${item.Salary}` : '';
      collected.push({
        title,
        url: `${origin}/zpdetail/${jobAdId}`,
        company: company.name,
        location,
        department: dept,
        jd_snippet: buildJdSnippet([salaryPart, item.Duty, item.Require]),
        discovered_at: now,
      });
    }
  }

  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('playwright').Page} page
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
export async function fetchJobsPlaywright(company, page) {
  const selectors = { ...DEFAULT_SELECTORS, ...(company.selectors || {}) };
  const limits = { max_jobs: 200, max_scrolls: 50, scroll_wait_ms: 2000, ...(company.limits || {}) };

  await page.goto(company.careers_url, { waitUntil: 'networkidle', timeout: 30000 });

  const allJobs = [];
  let pageNum = 0;

  while (pageNum < limits.max_scrolls && allJobs.length < limits.max_jobs) {
    await page.waitForTimeout(limits.scroll_wait_ms);

    const cards = await page.$$(selectors.jobCard);
    for (const card of cards) {
      if (allJobs.length >= limits.max_jobs) break;
      try {
        const titleEl = await card.$(selectors.title);
        const link = await card.$('a[href]');
        const locEl = await card.$(selectors.location);
        const deptEl = await card.$(selectors.department);

        const url = link ? await link.getAttribute('href') : '';
        const title = titleEl ? (await titleEl.textContent() || '').trim() : '';

        if (!title || !url) continue;

        allJobs.push({
          title,
          url: resolveUrl(url, company.careers_url),
          company: company.name,
          location: locEl ? (await locEl.textContent() || '').trim() : '',
          department: deptEl ? (await deptEl.textContent() || '').trim() : '',
          jd_snippet: '',
          discovered_at: new Date().toISOString(),
        });
      } catch {
        // skip individual failures
      }
    }

    // Try to go to next page
    const nextBtn = await page.$(selectors.nextPage);
    if (nextBtn) {
      const isDisabled = await nextBtn.getAttribute('disabled');
      const classes = await nextBtn.getAttribute('class') || '';
      if (isDisabled !== null || classes.includes('disabled')) break;
      await nextBtn.click();
      pageNum++;
    } else {
      break; // no pagination found
    }
  }

  return allJobs;
}

/**
 * @param {string} url
 * @param {string} base
 */
function resolveUrl(url, base) {
  if (!url) return '';
  try { return new URL(url, base).href; } catch { return url; }
}

export const beisenAdapter = {
  name: 'beisen',
  supportsAPI: true,
  fetchJobsAPI,
  fetchJobsPlaywright,
};
