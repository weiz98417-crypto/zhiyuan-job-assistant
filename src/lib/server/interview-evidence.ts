import { classifyInterviewControl } from "@/lib/agent/interview/engine";
import { findMissingEvidence } from "@/lib/server/interview-rubric";

export function interviewAnswerSegments(answer: Record<string, unknown>): string[] {
  const followups = Array.isArray(answer.followups) ? answer.followups.map(interviewRecord) : [];
  return [answer.primaryAnswer || answer.answer, ...followups.map((followup) => followup.answer)]
    .filter((segment): segment is string => typeof segment === "string" && !!segment.trim());
}

export function verifiedInterviewWeakBand(value: unknown, dimension: string, band?: number): boolean {
  const state = interviewRecord(value);
  if (state.status !== "completed" || state.phase !== "done" || interviewRecord(state.legacyRecovery).requiresReview) return false;
  const questions = Array.isArray(state.questions) ? state.questions.map(interviewRecord) : [];
  const answers = Array.isArray(state.answers) ? state.answers.map(interviewRecord) : [];
  return answers.some((answer) => {
    const rubric = interviewRecord(answer.rubric);
    const bands = interviewRecord(rubric.bands);
    const actual = bands[dimension];
    if (typeof actual !== "number" || !Number.isInteger(actual) || actual < 0 || actual > 1
      || band !== undefined && actual !== band || typeof answer.score !== "number" || !Number.isFinite(answer.score)
      || !questions.some((question) => question.id === answer.questionId && question.text === answer.question)) return false;
    const followups = Array.isArray(answer.followups) ? answer.followups.map(interviewRecord) : [];
    if (followups.length && !answer.primaryAnswer) return false;
    const segments = interviewAnswerSegments(answer);
    if (!segments.length || segments.some((segment) => classifyInterviewControl(segment))) return false;
    return findMissingEvidence(rubric, segments.join("\n\n"), segments).length === 0;
  });
}

export function interviewRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { return interviewRecord(JSON.parse(value)); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
