/**
 * 零起点简历请求：用户没有旧简历，需要先逐段采集事实。
 * 这类请求不是 resume_edit（没有可优化正文），不应被强制产出优化草稿。
 */
export function isZeroStartResumeRequest(text: string): boolean {
  return /(?:没有|没|无|还没有|从未).{0,8}(?:旧|现有|已有)?(?:简历|履历|\bCV\b)|第一份(?:简历|履历|\bCV\b)|零起点|从零(?:开始|起草|写)|简历(?:还是|是)?空的|(?:简历|CV).{0,6}为空/i.test(text);
}
