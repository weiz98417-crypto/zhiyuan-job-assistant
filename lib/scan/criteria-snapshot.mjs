import { createHash } from 'node:crypto';

export function hashScanCriteriaSnapshot(criteria) {
  return createHash('sha256').update(canonicalJson(criteria)).digest('hex');
}

export function readScanCriteriaSnapshot(config) {
  if (!config.criteria_json && !config.criteria_hash) return null;
  const criteria = typeof config.criteria_json === 'string' ? JSON.parse(config.criteria_json) : config.criteria_json;
  if (!criteria || !config.criteria_hash
    || hashScanCriteriaSnapshot(criteria) !== config.criteria_hash) {
    throw new Error('岗位发现条件快照校验失败，请重新确认后创建任务。');
  }
  return criteria;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
