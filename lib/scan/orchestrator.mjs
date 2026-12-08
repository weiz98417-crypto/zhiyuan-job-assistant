// @ts-check
/**
 * Scan orchestrator — shared logic between API routes and worker.
 */
import { createHash } from 'crypto';
import { filterRoleQuality, matchesExpandedJob } from './query-expansion.mjs';

const TRACKING_PARAM_NAMES = new Set([
  'campaign',
  'fbclid',
  'from',
  'gclid',
  'msclkid',
  'ref',
  'ref_src',
  'share',
  'share_source',
  'source',
  'spm',
  'track',
  'tracking',
]);

/**
 * @param {string} name
 * @returns {boolean}
 */
function isTrackingParam(name) {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || TRACKING_PARAM_NAMES.has(key);
}

/**
 * Canonicalize a discovered job URL for strong deduplication while preserving
 * the raw URL on the stored job for display and navigation.
 * @param {string} url
 */
export function normalizeJobUrl(url) {
  const input = String(url || '').trim();
  if (!input) return '';

  try {
    const parsed = new URL(input);
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = '';
    if (
      (parsed.protocol === 'https:' && parsed.port === '443') ||
      (parsed.protocol === 'http:' && parsed.port === '80')
    ) {
      parsed.port = '';
    }
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');

    /** @type {Array<[string, string]>} */
    const params = [];
    parsed.searchParams.forEach((value, key) => {
      if (!isTrackingParam(key)) params.push([key, value]);
    });
    params.sort(([leftKey, leftValue], [rightKey, rightValue]) => (
      leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue)
    ));

    parsed.search = '';
    for (const [key, value] of params) parsed.searchParams.append(key, value);
    return parsed.toString();
  } catch {
    return input.replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

/** @param {string} url */
export function makeDedupKey(url) {
  return createHash('sha256').update(normalizeJobUrl(url)).digest('hex');
}

/**
 * Load title_filter from portals.yml
 * @param {string} [projectRoot]
 * @returns {Promise<{positive: string[], negative: string[]}>}
 */
export async function loadTitleFilter(projectRoot) {
  const root = projectRoot || process.cwd();
  const { readFileSync } = await import('fs');
  const path = await import('path');
  const yaml = await import('js-yaml');
  const content = readFileSync(path.join(root, 'portals.yml'), 'utf-8');
  const config = /** @type {any} */ (yaml.load(content));
  return {
    positive: config.title_filter?.positive || [],
    negative: config.title_filter?.negative || [],
  };
}

/**
 * Apply title filter to a list of jobs
 * @param {Array<import('./adapters/types.mjs').RawJob>} jobs
 * @param {{positive: string[], negative: string[]}} titleFilter
 * @returns {Array<import('./adapters/types.mjs').RawJob>}
 */
export function applyTitleFilter(jobs, titleFilter) {
  if (!titleFilter.positive.length && !titleFilter.negative.length) return jobs;
  return filterRoleQuality(jobs.filter(job => matchesExpandedJob(job, titleFilter)));
}

const OVERSEAS_LOCATION_PATTERNS = [
  /海外|境外|国外|全球|亚太|北美|欧洲|欧美|拉美|中东|非洲|东南亚/,
  /远程|全远程|居家|remote|work\s*from\s*home|wfh/i,
  /美国|加拿大|英国|德国|法国|荷兰|西班牙|意大利|瑞士|瑞典|澳洲|澳大利亚|日本|韩国|新加坡|马来西亚|泰国|越南|印度|印尼|菲律宾|迪拜|阿联酋/,
  /United States|USA|Canada|UK|Germany|France|Netherlands|Spain|Italy|Switzerland|Sweden|Australia|Japan|Korea|Singapore|Malaysia|Thailand|Vietnam|India|Indonesia|Philippines|Dubai|UAE/i,
  /\bUS\b|\bEU\b|\bEMEA\b|\bAPAC\b/i,
];

const DOMESTIC_LOCATION_PATTERNS = [
  /中国|大陆|内地|全国|北京|上海|广州|深圳|杭州|南京|苏州|成都|武汉|西安|重庆|天津|郑州|长沙|合肥|厦门|福州|青岛|济南|大连|沈阳|长春|哈尔滨|宁波|无锡|佛山|东莞|珠海|中山|惠州|南昌|昆明|贵阳|南宁|海口|石家庄|太原|呼和浩特|兰州|银川|西宁|乌鲁木齐|拉萨|香港|澳门|台湾/,
  /Beijing|Shanghai|Guangzhou|Shenzhen|Hangzhou|Nanjing|Suzhou|Chengdu|Wuhan|Xi'an|Xian|Chongqing|Tianjin|Zhengzhou|Changsha|Hefei|Xiamen|Fuzhou|Qingdao|Jinan|Dalian|Shenyang|Ningbo|Wuxi|Foshan|Dongguan|Zhuhai|China|Mainland China|Hong Kong|Macau|Taiwan/i,
];

/**
 * Keep domestic jobs by default. Unknown/empty locations are kept because many
 * company career pages omit city text; explicit overseas/remote locations are
 * rejected before results are persisted.
 * @param {Array<import('./adapters/types.mjs').RawJob>} jobs
 * @returns {Array<import('./adapters/types.mjs').RawJob>}
 */
export function applyDomesticLocationGuard(jobs) {
  return jobs.filter((job) => {
    const text = [job.location, job.title, job.department, job.company].filter(Boolean).join(' ').trim();
    if (!text) return true;
    if (OVERSEAS_LOCATION_PATTERNS.some((pattern) => pattern.test(text))) {
      return DOMESTIC_LOCATION_PATTERNS.some((pattern) => pattern.test(text));
    }
    return true;
  });
}

/**
 * Apply a location filter without discarding jobs whose location cannot be read.
 * @param {Array<import('./adapters/types.mjs').RawJob>} jobs
 * @param {string} location
 * @returns {Array<import('./adapters/types.mjs').RawJob>}
 */
export function applyLocationFilter(jobs, location) {
  const loc = (location || '').trim();
  if (!loc) return jobs;
  const locations = loc.split(/[,，、]/).map((city) => city.trim()).filter(Boolean);
  return jobs.filter(job => {
    const jobLocation = (job.location || '').trim();
    return !jobLocation || locations.some((city) => jobLocation.includes(city));
  });
}

/**
 * Load portals.yml (compatible with both Node ESM and Next.js environments)
 * @param {string} [projectRoot]
 * @returns {Promise<Array<import('./adapters/types.mjs').PortalCompany>>}
 */
export async function loadPortals(projectRoot) {
  const root = projectRoot || process.cwd();
  const { readFileSync } = await import('fs');
  const path = await import('path');
  const yaml = await import('js-yaml');
  const content = readFileSync(path.join(root, 'portals.yml'), 'utf-8');
  const config = /** @type {any} */ (yaml.load(content));
  return (config.tracked_companies || []).map((/** @type {any} */ c) => ({
    name: c.name,
    aliases: c.aliases || [],
    careers_url: c.careers_url || c.url || '',
    ats_type: c.ats_type || 'custom',
    selectors: c.selectors,
    limits: c.limits,
    ...(c.api_config ? { api_config: c.api_config } : {}),
  }));
}
