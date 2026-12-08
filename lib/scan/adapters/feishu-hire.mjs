// @ts-check
/**
 * Feishu Hire (飞书招聘) public API adapter.
 * Supports both `jobs.bytedance.com` and `*.jobs.feishu.cn` career portals.
 */

import { buildJdSnippet, dedupJobsByUrl, fetchWithTimeout, selectApiKeywords } from './search-keywords.mjs';

const FETCH_TIMEOUT_MS = 10_000;

/**
 * Parse host and website-path portal slug from a Feishu Hire careers URL or api_config.
 *
 * @param {import('./types.mjs').PortalCompany} company
 * @returns {{ host: string; portal: string; isByteDance: boolean }}
 */
export function parseFeishuPortal(company) {
  const parsed = new URL(company.careers_url);
  const host = parsed.host;
  const isByteDance = host === 'jobs.bytedance.com' || host.endsWith('.bytedance.com');
  const configuredPortal = company.api_config?.website_path;
  if (configuredPortal) {
    return { host, portal: String(configuredPortal), isByteDance };
  }
  const firstSegment = parsed.pathname.split('/').filter(Boolean)[0] || '';
  if (isByteDance) {
    return { host, portal: firstSegment === 'campus' ? 'campus' : 'society', isByteDance: true };
  }
  return { host, portal: firstSegment || 'index', isByteDance: false };
}

/**
 * Build a clickable official job detail URL for a Feishu Hire posting.
 *
 * @param {{ host: string; portal: string; isByteDance: boolean }} portalInfo
 * @param {string | number} id
 * @returns {string}
 */
export function buildFeishuJobUrl(portalInfo, id) {
  if (portalInfo.isByteDance) {
    return `https://${portalInfo.host}/experienced/position/${id}/detail`;
  }
  return `https://${portalInfo.host}/${portalInfo.portal}/position/${id}/detail`;
}

/**
 * Fetch CSRF token + session cookie from Feishu Hire public endpoint.
 *
 * @param {string} host
 * @param {string} portal
 * @returns {Promise<{ token: string; cookies: string }>}
 */
async function fetchCsrfSession(host, portal) {
  const res = await fetchWithTimeout(
    `https://${host}/api/v1/csrf/token`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'website-path': portal,
      },
      body: '{}',
    },
    FETCH_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new Error(`Feishu Hire CSRF endpoint returned ${res.status} for ${host}`);
  }
  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    : String(res.headers.get('set-cookie') || '').split(';')[0];
  const json = await res.json().catch(() => ({}));
  const token = json?.data?.token || '';
  if (!token) {
    throw new Error(`Feishu Hire CSRF token missing for ${host}`);
  }
  return { token, cookies };
}

/**
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
export async function fetchJobsAPI(company, searchContext) {
  const portalInfo = parseFeishuPortal(company);
  const { token, cookies } = await fetchCsrfSession(portalInfo.host, portalInfo.portal);
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 150);
  const keywords = selectApiKeywords(searchContext, 3);
  const perQueryLimit = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 50);

  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const keyword of keywords) {
    const res = await fetchWithTimeout(
      `https://${portalInfo.host}/api/v1/search/job/posts`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'website-path': portalInfo.portal,
          'x-csrf-token': token,
          ...(cookies ? { Cookie: cookies } : {}),
        },
        body: JSON.stringify({
          keyword,
          limit: perQueryLimit,
          offset: 0,
          job_category_id_list: [],
          location_code_list: [],
          subject_id_list: [],
          recruitment_id_list: [],
          portal_type: 2,
          portal_entrance: 1,
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new Error(`Feishu Hire search API returned ${res.status} for ${company.name}`);
    }
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.data?.job_post_list) ? json.data.job_post_list : [];
    const now = new Date().toISOString();

    for (const item of list) {
      if (!item?.id || !item?.title) continue;
      const cityNames = Array.isArray(item.city_list) && item.city_list.length
        ? item.city_list.map((/** @type {any} */ c) => c?.name).filter(Boolean)
        : (item.city_info?.name ? [item.city_info.name] : []);
      collected.push({
        title: String(item.title).trim(),
        url: buildFeishuJobUrl(portalInfo, item.id),
        company: company.name,
        location: cityNames.join('、') || String(company.api_config?.default_location || ''),
        department: String(item.job_category?.name || item.job_function?.name || '').trim(),
        jd_snippet: buildJdSnippet([item.description, item.requirement]),
        discovered_at: now,
      });
    }
  }

  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * Playwright fallback (only used if explicitly invoked).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('playwright').Page} page
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
export async function fetchJobsPlaywright(company, page) {
  await page.goto(company.careers_url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);
  const jobs = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('a[href*="/position/"]'))
      .map((a) => ({
        title: (a.textContent || '').replace(/\s+/g, ' ').trim(),
        url: /** @type {HTMLAnchorElement} */ (a).href,
        company: '',
        location: '',
        department: '',
        jd_snippet: '',
        discovered_at: new Date().toISOString(),
      }))
      .filter((j) => j.title.length >= 3 && j.url);
  });
  return jobs.map((j) => ({ ...j, company: company.name }));
}

export const feishuHireAdapter = {
  name: 'feishu_hire',
  supportsAPI: true,
  fetchJobsAPI,
  fetchJobsPlaywright,
};
