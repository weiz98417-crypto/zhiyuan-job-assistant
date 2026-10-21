import type { ExecutionConversationMessage } from "@/lib/agent/runtime/execution-session-service";
import { hasSessionOnlyIntent } from "@/lib/agent/session-only-intent";

export interface SessionPreferences {
  city?: string;
  monthlySalary?: string;
  sourceIds: string[];
}

export function projectSessionPreferences(messages: ExecutionConversationMessage[]): SessionPreferences | null {
  const preferences: SessionPreferences = { sourceIds: [] };
  let sessionOnly = false;
  for (const message of messages) {
    if (message.role !== "user" || /假设|虚构|示例|比如|朋友|同事/.test(message.content)) continue;
    const text = message.content.replace(/(?:不要|别)(?:记(?:住)?|保存|写入)[^，,。；;\n]*/g, "");
    if (hasSessionOnlyIntent(text)
      || /期望|目标城市/.test(text) && /不保存|不要记/.test(text)) sessionOnly = true;
    if (!sessionOnly) continue;
    if (/撤回|取消|忘记|不要再使用|不再使用/.test(text)) {
      if (/期望(?:月薪|薪资|工资)|目标月薪/.test(text)) delete preferences.monthlySalary;
      if (/目标城市|求职城市/.test(text)) delete preferences.city;
      continue;
    }
    if (/不要|别|禁止|不允许|不是|不改|不调整/.test(text)) continue;
    const city = /我想|我的?目标|目标城市|求职城市/.test(text)
      ? /(?:目标城市|在|去|城市[：:是为]?)\s*(北京|上海|杭州|深圳|广州|成都|南京|苏州|武汉|远程)/.exec(text) : null;
    const salary = /(?:期望(?:月薪|薪资|工资)?|目标月薪)\s*[：:为是]?\s*(\d+(?:\.\d+)?)\s*(K|千|万|元)(?!\s*[-~到至])/i.exec(text);
    const correction = preferences.monthlySalary
      ? /^(?:请)?(?:更正为|改为|改成|纠正为)\s*(\d+(?:\.\d+)?)\s*(K|千|万|元)(?!\s*[-~到至])/i.exec(text.trim()) : null;
    if (city) preferences.city = city[1];
    if (salary || correction) {
      const match = salary || correction!;
      preferences.monthlySalary = match[1] + match[2].toUpperCase();
    }
    if (city || salary || correction) preferences.sourceIds.push(message.id || message.itemId || `user-turn:${messages.indexOf(message)}`);
  }
  return preferences.sourceIds.length && (preferences.city || preferences.monthlySalary) ? preferences : null;
}

export function sessionPreferencesResponse(text: string, facts: SessionPreferences | null): string | null {
  if (!facts) return null;
  const correctionOnly = /^(?:请)?(?:更正为|改为|改成|纠正为)\s*\d+(?:\.\d+)?\s*(?:K|千|万|元)(?:[，,。\s]*(?:仅(?:本)?会话|不写入正式资料|不保存|不要记))*[。\s]*$/i.test(text);
  const queryOnly = /^(?:我(?:当前|现在)?的?|本会话的?)(?:目标城市(?:和|与|、))?(?:期望(?:月薪|薪资)|目标城市)(?:和期望月薪)?(?:是|为)?(?:多少|什么|哪里|哪座城市)[？?。\s]*$/.test(text);
  if (!correctionOnly && !queryOnly) return null;
  return `本会话${correctionOnly ? "已更正为" : "的目标是"}：${[facts.city, facts.monthlySalary ? "期望月薪" + facts.monthlySalary : ""].filter(Boolean).join("，")}。仅在当前会话使用。`;
}
