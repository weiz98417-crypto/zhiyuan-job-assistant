import { hashScanCriteriaSnapshot } from './criteria-snapshot.mjs';

const companyKey = (name) => String(name || '').normalize('NFKC').trim().toLocaleLowerCase('en-US');

export class ScanCompanyScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScanCompanyScopeError';
  }
}

export function resolveCompany(companies, name) {
  const key = companyKey(name);
  const matches = companies.filter((company) => [company.name, ...(company.aliases || [])]
    .some((label) => companyKey(label) === key));
  return matches.length === 1 ? matches[0] : null;
}

export function createCompanyScope(companies, requestedNames) {
  const explicit = requestedNames !== undefined && requestedNames !== null;
  if (explicit && (!Array.isArray(requestedNames) || requestedNames.length === 0)) {
    throw new ScanCompanyScopeError('公司范围为空，请选择公司后重新确认。');
  }
  const selected = explicit ? requestedNames.map((name) => {
    const company = resolveCompany(companies, name);
    if (!company) throw new ScanCompanyScopeError(`公司“${name}”没有唯一的已配置来源，请核对公司名称或别名。`);
    return company;
  }) : companies;
  const seen = new Set();
  const sources = selected.filter((company) => {
    if (!companyKey(company.name) || seen.has(companyKey(company.name))) return false;
    seen.add(companyKey(company.name));
    return true;
  }).map((company) => JSON.parse(JSON.stringify({
    name: company.name, careers_url: company.careers_url || '', ats_type: company.ats_type || 'custom',
    aliases: company.aliases || [], selectors: company.selectors, limits: company.limits,
    ...(company.api_config ? { api_config: company.api_config } : {}),
  })));
  if (!sources.length) throw new ScanCompanyScopeError('没有可执行的公司来源，请配置来源后重新确认。');
  return { version: 1, selection: explicit ? 'explicit' : 'configured', requestedNames: explicit ? [...requestedNames] : null, companies: sources };
}

export function readCompanyScope(config) {
  let scope;
  try {
    scope = typeof config.company_scope_json === 'string' ? JSON.parse(config.company_scope_json) : config.company_scope_json;
  } catch {
    throw new ScanCompanyScopeError('公司范围快照损坏，请重新确认后创建任务。');
  }
  if (!scope || scope.version !== 1 || !Array.isArray(scope.companies) || !scope.companies.length
    || !['explicit', 'configured'].includes(scope.selection)
    || !config.company_scope_hash || hashScanCriteriaSnapshot(scope) !== config.company_scope_hash
    || scope.companies.length !== Number(config.companies_total)) {
    throw new ScanCompanyScopeError('任务缺少可信的公司范围，请重新确认后创建任务。');
  }
  return scope;
}
