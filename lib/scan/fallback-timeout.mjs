export const DEFAULT_FALLBACK_TIMEOUT_MS = 120_000;

/** @param {Record<string, string | undefined>} [env] */
export function resolveFallbackTimeoutMs(env = process.env) {
  const parsed = Number(env.SCAN_FALLBACK_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_FALLBACK_TIMEOUT_MS;
}

export function fallbackTimeoutMessage(timeoutMs) {
  return `平台补扫未完成（超过 ${Math.round(timeoutMs / 1000)} 秒），已保留已有结果；可稍后重试或手动补充岗位`;
}

export function isFallbackTimeoutError(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  return /超时|timeout/i.test(message);
}
