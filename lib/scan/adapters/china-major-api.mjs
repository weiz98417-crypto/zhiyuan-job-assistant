// @ts-check
/**
 * Public JSON API adapters for major Chinese internet company career portals:
 * Tencent, Meituan, NetEase, Xiaohongshu, and JD.
 */

import { buildJdSnippet, dedupJobsByUrl, fetchWithTimeout, selectApiKeywords } from './search-keywords.mjs';
import { customAdapter } from './custom.mjs';

const FETCH_TIMEOUT_MS = 10_000;

/**
 * Tencent Careers public JSON API (`careers.tencent.com`).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
async function fetchTencentAPI(company, searchContext) {
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 120);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 50);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const params = new URLSearchParams({
      timestamp: String(Date.now()),
      keyword: kw,
      pageIndex: '1',
      pageSize: String(pageSize),
      language: 'zh-cn',
      area: 'cn',
    });
    const res = await fetchWithTimeout(
      `https://careers.tencent.com/tencentcareer/api/post/Query?${params.toString()}`,
      {},
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`Tencent API returned ${res.status}`);
    const json = await res.json().catch(() => ({}));
    const posts = Array.isArray(json?.Data?.Posts) ? json.Data.Posts : [];
    const now = new Date().toISOString();

    for (const p of posts) {
      const title = String(p?.RecruitPostName || '').trim();
      const postId = p?.PostId || p?.RecruitPostId;
      const url = p?.PostURL || (postId ? `https://careers.tencent.com/jobdesc.html?postId=${postId}` : '');
      if (!title || !url) continue;
      collected.push({
        title,
        url: String(url).replace(/^http:\/\//i, 'https://'),
        company: company.name,
        location: String(p?.LocationName || '').trim(),
        department: [p?.BGName, p?.CategoryName].filter(Boolean).join(' / '),
        jd_snippet: buildJdSnippet([p?.Responsibility]),
        discovered_at: now,
      });
    }
  }
  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * Meituan Careers public JSON API (`zhaopin.meituan.com`).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
async function fetchMeituanAPI(company, searchContext) {
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 120);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 50);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const res = await fetchWithTimeout(
      'https://zhaopin.meituan.com/api/official/job/getJobList',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          page: { pageNo: 1, pageSize },
          jobShareType: '1',
          keywords: kw,
          cityList: [],
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`Meituan API returned ${res.status}`);
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.data?.list) ? json.data.list : [];
    const now = new Date().toISOString();

    for (const item of list) {
      const title = String(item?.name || '').trim();
      const id = item?.jobUnionId;
      if (!title || !id) continue;
      const cities = Array.isArray(item.cityList)
        ? item.cityList.map((/** @type {any} */ c) => c?.name).filter(Boolean)
        : [];
      const dept = Array.isArray(item.department) && item.department[0]?.name
        ? item.department[0].name
        : (item.jobFamily || '');
      collected.push({
        title,
        url: `https://zhaopin.meituan.com/web/position/detail?jobUnionId=${id}&highlightType=social`,
        company: company.name,
        location: cities.join('、'),
        department: String(dept).trim(),
        jd_snippet: buildJdSnippet([item.jobDuty, item.jobRequirement]),
        discovered_at: now,
      });
    }
  }
  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * NetEase Careers public JSON API (`hr.163.com`).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
async function fetchNetEaseAPI(company, searchContext) {
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 120);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 50);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const res = await fetchWithTimeout(
      'https://hr.163.com/api/hr163/position/queryPage',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPage: 1,
          pageSize,
          keyword: kw,
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`NetEase API returned ${res.status}`);
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.data?.list) ? json.data.list : [];
    const now = new Date().toISOString();

    for (const item of list) {
      const title = String(item?.name || '').trim();
      const id = item?.id;
      if (!title || !id) continue;
      const locs = Array.isArray(item.workPlaceNameList) ? item.workPlaceNameList.filter(Boolean) : [];
      collected.push({
        title,
        url: `https://hr.163.com/position/detail.html?id=${id}`,
        company: company.name,
        location: locs.join('、'),
        department: String(item.firstDepName || item.productName || '').trim(),
        jd_snippet: buildJdSnippet([item.description, item.requirement]),
        discovered_at: now,
      });
    }
  }
  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * Xiaohongshu Careers public JSON API (`job.xiaohongshu.com`).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
async function fetchXiaohongshuAPI(company, searchContext) {
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 60), 10), 100);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 15), 20);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const res = await fetchWithTimeout(
      'https://job.xiaohongshu.com/websiterecruit/position/pageQueryPosition',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://job.xiaohongshu.com',
          Referer: 'https://job.xiaohongshu.com/social/position',
        },
        body: JSON.stringify({
          pageNum: 1,
          pageSize,
          positionName: kw,
          recruitType: 'social',
        }),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`Xiaohongshu API returned ${res.status}`);
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.data?.list) ? json.data.list : [];
    const now = new Date().toISOString();

    for (const item of list) {
      const title = String(item?.positionName || '').trim();
      const id = item?.positionId;
      if (!title || !id) continue;
      collected.push({
        title,
        url: `https://job.xiaohongshu.com/social/position/${id}`,
        company: company.name,
        location: String(item.workplace || '').trim(),
        department: String(item.jobType || item.directionName || '').trim(),
        jd_snippet: buildJdSnippet([item.duty, item.qualification]),
        discovered_at: now,
      });
    }
  }
  return dedupJobsByUrl(collected, maxJobs);
}

/**
 * JD Careers public JSON API (`zhaopin.jd.com`).
 * @param {import('./types.mjs').PortalCompany} company
 * @param {import('./types.mjs').ScanSearchContext} [searchContext]
 * @returns {Promise<import('./types.mjs').RawJob[]>}
 */
async function fetchJdAPI(company, searchContext) {
  const maxJobs = Math.min(Math.max(Number(company.limits?.max_jobs || 80), 10), 120);
  const keywords = selectApiKeywords(searchContext, 3);
  const pageSize = Math.min(Math.max(Math.ceil(maxJobs / keywords.length), 20), 50);
  /** @type {import('./types.mjs').RawJob[]} */
  const collected = [];

  for (const kw of keywords) {
    const body = new URLSearchParams({
      pageIndex: '1',
      pageSize: String(pageSize),
      jobName: kw,
    });
    const res = await fetchWithTimeout(
      'https://zhaopin.jd.com/web/job/job_list',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      },
      FETCH_TIMEOUT_MS,
    );
    if (!res.ok) throw new Error(`JD API returned ${res.status}`);
    const list = await res.json().catch(() => []);
    if (!Array.isArray(list)) continue;
    const now = new Date().toISOString();

    for (const item of list) {
      const title = String(item?.positionName || '').trim();
      const id = item?.positionId || item?.id;
      if (!title || !id) continue;
      collected.push({
        title,
        url: `https://zhaopin.jd.com/web/job/job_info_list/3?positionId=${id}`,
        company: company.name,
        location: String(item.workCity || '').trim(),
        department: String(item.positionDeptName || item.jobType || '').trim(),
        jd_snippet: buildJdSnippet([item.workContent, item.qualification]),
        discovered_at: now,
      });
    }
  }
  return dedupJobsByUrl(collected, maxJobs);
}

export const tencentAdapter = {
  name: 'tencent',
  supportsAPI: true,
  fetchJobsAPI: fetchTencentAPI,
  fetchJobsPlaywright: customAdapter.fetchJobsPlaywright,
};

export const meituanAdapter = {
  name: 'meituan',
  supportsAPI: true,
  fetchJobsAPI: fetchMeituanAPI,
  fetchJobsPlaywright: customAdapter.fetchJobsPlaywright,
};

export const neteaseAdapter = {
  name: 'netease',
  supportsAPI: true,
  fetchJobsAPI: fetchNetEaseAPI,
  fetchJobsPlaywright: customAdapter.fetchJobsPlaywright,
};

export const xiaohongshuAdapter = {
  name: 'xiaohongshu',
  supportsAPI: true,
  fetchJobsAPI: fetchXiaohongshuAPI,
  fetchJobsPlaywright: customAdapter.fetchJobsPlaywright,
};

export const jdAdapter = {
  name: 'jd',
  supportsAPI: true,
  fetchJobsAPI: fetchJdAPI,
  fetchJobsPlaywright: customAdapter.fetchJobsPlaywright,
};
