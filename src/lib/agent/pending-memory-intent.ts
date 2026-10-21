export function requestsPendingRejectionCandidate(text: string): boolean {
  const instruction = text.split(/拒信原文[：:]/)[0];
  return /拒信|拒绝原因|rejection/i.test(instruction)
    && /(?:记录|保存|创建|加入).{0,20}(?:pending|候选|待确认)|(?:pending|候选|待确认).{0,20}(?:记录|保存|创建|加入)/i.test(instruction)
    && !/(?:不要|禁止|不允许).{0,12}(?:候选|pending|记忆)|仅本会话|仅会话|任何写入/i.test(instruction);
}
