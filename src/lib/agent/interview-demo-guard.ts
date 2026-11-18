const STRONG_DEMO_MARKER = /(?:改进示范|示范答案|参考答案|完整示范|示范回答|可背下来的版本)/;
const ANY_DEMO_MARKER = /(?:改进示范|示范答案|参考答案|完整示范|示范回答|可背下来的版本|示例|示范)/;
const USER_ASKS_FOR_DEMO = /(?:示例|示范|参考答案|参考说法|怎么答|怎么说|帮我组织|举个例子|给个说法)/;
const DEMO_BLOCK_RE = /(^|\n)((?:\*\*)?(?:改进示范|示范答案|参考答案|完整示范|示范回答|可背下来的版本)(?:\*\*)?[^\n]*\n?)([\s\S]*?)(?=\n(?:---|\*\*下一题|\*\*题型|下一题|###|##)|$)/;

export const INTERVIEW_DEMO_SAFE_NOTE = "（这里不直接给示范，避免把未提供的细节写成你的经历。需要示例的话，请告诉我哪些数字、团队、结果或产出可以用于虚构示例。）";
export const INTERVIEW_DEMO_LABEL = "**示例（虚构，仅演示表达，不作为你的经历或回答）**";
export const INTERVIEW_DEMO_GUIDANCE = "（示例中的数字、团队规模、版本数量、耗时和产出，凡是你没有提供的，请用【待补】替换；不得当作你的真实经历。）";

/**
 * EXEC-002: never let an unprompted first-person demo invent the user's facts.
 * A requested demo is kept but must be labeled as fictional and use placeholders.
 */
export function guardInterviewDemo(text: string, userContent: string): string {
  if (!text || !ANY_DEMO_MARKER.test(text)) return text;

  if (!USER_ASKS_FOR_DEMO.test(userContent)) {
    if (!STRONG_DEMO_MARKER.test(text)) return text;
    const withoutDemo = text.replace(DEMO_BLOCK_RE, `$1${INTERVIEW_DEMO_SAFE_NOTE}\n`).trim();
    return withoutDemo || INTERVIEW_DEMO_SAFE_NOTE;
  }

  let out = text;
  if (!out.includes("示例（虚构")) {
    out = out.replace(/(^|\n)((?:\*\*)?(?:改进示范|示范答案|参考答案|完整示范|示范回答|可背下来的版本)(?:\*\*)?[^\n]*)/, `$1${INTERVIEW_DEMO_LABEL}\n$2`);
  }
  if (!out.includes("【待补】")) out = `${out}\n\n${INTERVIEW_DEMO_GUIDANCE}`;
  return out;
}
