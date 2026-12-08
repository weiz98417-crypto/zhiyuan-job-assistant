// @ts-check
/**
 * Scan adapter types (JSDoc, usable from both .mjs and .ts)
 *
 * @typedef {Object} PortalCompany
 * @property {string} name
 * @property {string[]} [aliases]
 * @property {string} careers_url
 * @property {'moka'|'beisen'|'feishu_hire'|'tencent'|'meituan'|'netease'|'xiaohongshu'|'jd'|'greenhouse'|'lever'|'custom'} ats_type
 * @property {Record<string, any>} [api_config]
 * @property {Object} [selectors]
 * @property {Object} [limits]
 * @property {number} [limits.max_jobs] max jobs per company
 * @property {number} [limits.max_scrolls] max scrolls (moka) or pages (beisen)
 * @property {number} [limits.scroll_wait_ms] wait between scrolls (moka) or pages (beisen)
 */

/**
 * @typedef {Object} ScanSearchContext
 * @property {{ positive?: string[]; negative?: string[] }} [titleFilter]
 * @property {string} [location]
 * @property {number} [maxResults]
 */

/**
 * @typedef {Object} RawJob
 * @property {string} title
 * @property {string} url
 * @property {string} company
 * @property {string} [location]
 * @property {string} [department]
 * @property {string} [jd_snippet]
 * @property {string} [source_name]
 * @property {string} [source_type]
 * @property {string} [source_url]
 * @property {string} [verification_status]
 * @property {string} [match_confidence]
 * @property {Object} [source_metadata]
 * @property {string} discovered_at
 */

/**
 * @typedef {Object} ScanAdapter
 * @property {string} name
 * @property {boolean} supportsAPI
 * @property {function(PortalCompany, ScanSearchContext=): Promise<RawJob[]>} [fetchJobsAPI]
 * @property {function(PortalCompany, import('playwright').Page): Promise<RawJob[]>} fetchJobsPlaywright
 */

export {};
