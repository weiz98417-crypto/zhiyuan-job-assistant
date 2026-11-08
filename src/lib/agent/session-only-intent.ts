export function hasSessionOnlyIntent(text: string): boolean {
  return /仅(?:本)?会话|只在本会话|(?:只|仅).{0,12}(?:当前|本次|这次|这个|本).{0,6}(?:会话|对话).{0,8}(?:使用|保留|有效|分析|讨论|评估)|(?:只|仅).{0,8}(?:用于|用在|限于|作为).{0,10}(?:当前|本次|这次|这个|本).{0,6}(?:会话|对话|聊天)|(?:只|仅)在(?:当前|本次|这次|这个|本)对话(?:中)?(?:分析|讨论|评估|使用|处理)|\b(?:only|solely)\b.{0,20}\b(?:this|current)\b.{0,12}\b(?:chat|conversation|session)\b/i.test(text);
}
