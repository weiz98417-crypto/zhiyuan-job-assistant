/** LF-13/14: values the user keeps session-only must not land in the stored
 *  profile, including inside source quotes copied into evidence. */
const SESSION_ONLY_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/(?:我|本人)?(?:今年)?\s*\d{1,2}\s*岁/g, "[年龄仅会话]"],
  [/(?:大约|约|还有|剩下|仅有)?\s*\d+\s*个?月(?:的)?\s*(?:经济)?缓冲/g, "[经济缓冲仅会话]"],
  [/每周\s*\d+\s*小时(?:的)?\s*(?:学习安排|学习|安排)/g, "[学习安排仅会话]"],
];

export function redactSessionOnlyProfileText(text: string): string {
  return SESSION_ONLY_VALUE_PATTERNS.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    text,
  );
}
