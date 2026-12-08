// @ts-check
/**
 * Shared helpers for API-first ATS adapters.
 */

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Pick up to `maxKeywords` concise search keywords from scan searchContext.
 * Returns `['']` when no positive keywords are specified so the adapter fetches latest jobs.
 *
 * @param {{ titleFilter?: { positive?: string[]; negative?: string[] }; location?: string; maxResults?: number } | undefined} searchContext
 * @param {number} [maxKeywords=3]
 * @returns {string[]}
 */
export function selectApiKeywords(searchContext, maxKeywords = 3) {
  const positives = Array.isArray(searchContext?.titleFilter?.positive)
    ? searchContext.titleFilter.positive.map((v) => String(v || '').trim()).filter(Boolean)
    : [];
  if (!positives.length) return [''];

  const seen = new Set();
  const out = [];
  for (const kw of positives) {
    const key = kw.replace(/\s+/g, '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
    if (out.length >= maxKeywords) break;
  }
  return out.length ? out : [''];
}

/**
 * Collapse whitespace and join non-empty JD fragments into a bounded snippet.
 *
 * @param {Array<string | null | undefined>} parts
 * @param {number} [maxLen=500]
 * @returns {string}
 */
export function buildJdSnippet(parts, maxLen = 500) {
  return parts
    .map((p) => String(p || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ')
    .slice(0, maxLen);
}

/**
 * Deduplicate RawJob records by URL while preserving order.
 *
 * @template {{ url?: string }} T
 * @param {T[]} jobs
 * @param {number} [limit=100]
 * @returns {T[]}
 */
export function dedupJobsByUrl(jobs, limit = 100) {
  const seen = new Set();
  const out = [];
  for (const job of jobs) {
    if (!job?.url || seen.has(job.url)) continue;
    seen.add(job.url);
    out.push(job);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Fetch wrapper with AbortController timeout and standard desktop User-Agent.
 *
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
export async function fetchWithTimeout(url, init = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      ...(init.headers || {}),
    };
    return await fetch(url, { ...init, headers, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted'))) {
      throw new Error(`ATS API timeout after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
