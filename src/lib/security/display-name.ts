export function isValidDisplayName(value: string): boolean {
  const normalized = value.trim();
  return [...normalized].length >= 1 && [...normalized].length <= 64
    && !/[\p{Cc}\p{Cs}]/u.test(normalized)
    && /[\p{L}\p{N}\p{P}\p{S}]/u.test(normalized);
}
