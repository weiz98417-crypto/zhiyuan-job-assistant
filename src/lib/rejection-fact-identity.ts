/** Rejection facts belong to a company and role, not to the whole company. */
export function rejectionFactSubject(company: string, role: string): string {
  return JSON.stringify([company.trim() || "未知公司", role.trim()]);
}

/** Normalize legacy pending candidates only when their owner explicitly confirms them. */
export function normalizeConfirmedRejection<T extends { subject: string; predicate: string; object: Record<string, unknown> }>(fact: T): T {
  if (fact.predicate !== "rejection_reason" || typeof fact.object.role !== "string" || !fact.object.role.trim()) return fact;
  const company = typeof fact.object.company === "string" ? fact.object.company : fact.subject;
  return { ...fact, subject: rejectionFactSubject(company, fact.object.role), object: { ...fact.object, company } };
}
