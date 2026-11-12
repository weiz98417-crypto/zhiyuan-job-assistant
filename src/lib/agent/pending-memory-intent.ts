export function requestsPendingRejectionCandidate(text: string): boolean {
  const instruction = text.split(/拒信原文[：:]/)[0];
  return /拒信|拒绝原因|rejection/i.test(instruction)
    && /(?:记录|保存|创建|加入).{0,20}(?:pending|候选|待确认)|(?:pending|候选|待确认).{0,20}(?:记录|保存|创建|加入)/i.test(instruction)
    && !/(?:不要|禁止|不允许).{0,12}(?:候选|pending|记忆)|仅本会话|仅会话|任何写入/i.test(instruction);
}

// Ticket 22 F23: an explicit "请记住 X" request should reach the memory-candidate channel, not
// mine_profile mining. Grants only the memory_candidate write scope to the current task.
export function requestsExplicitMemoryRemember(text: string): boolean {
  const instruction = text.split(/(?:\bJD|\bOffer|岗位描述|简历原文|拒信原文)\s*[：:]/i)[0];
  if (/(?:不要|别|不用|禁止|无需|不需要).{0,8}(?:记住|记下|记录|记忆)/.test(instruction)) return false;
  if (/[?？]/.test(instruction)) return false;
  return /(?:请|帮我|麻烦你?|你能|可以)?\s*(?:记住|记一下|记下|记录一下)/.test(instruction);
}
