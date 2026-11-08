import { describe, expect, it } from "vitest";
import {
  createAgentTaskContract,
  inferCompletedCriteriaFromToolResult,
  resolveTaskContractRunOutcome,
  type AgentTaskType,
} from "@/lib/agent/task-contract";

const ADVISORY_TASKS: AgentTaskType[] = [
  "general_chat",
  "career_positioning_guidance",
  "interview_coaching",
];

const USER_INPUT_TASKS: AgentTaskType[] = [
  "resume_query",
  "resume_diagnosis",
  "jd_evaluation",
  "offer_evaluation",
  "reference_resume_save",
];

const VERIFIED_EFFECT_TASKS: AgentTaskType[] = [
  "resume_edit",
  "profile_update",
  "file_export",
  "job_search",
];

describe("Run Contract delivery outcome", () => {
  it.each(ADVISORY_TASKS)("does not mark %s succeeded while required evidence is missing", (taskType) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [], {
      hasAssistantResponse: true,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.gate.canClaimSuccess).toBe(false);
    expect(outcome.gate.unmetCriteria).toEqual(contract.successCriteria);
    expect(outcome.replaceAssistantMessage).toBe(true);
  });

  it.each(ADVISORY_TASKS)("does not treat an internal %s tool result as user-visible delivery", (taskType) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [], {
      hasAssistantResponse: false,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.gate.canClaimSuccess).toBe(false);
    expect(outcome.replaceAssistantMessage).toBe(true);
  });

  it.each(VERIFIED_EFFECT_TASKS)("keeps %s fail-closed when its verified effect is unmet", (taskType) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [], {
      hasAssistantResponse: true,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.gate.canClaimSuccess).toBe(false);
    expect(outcome.replaceAssistantMessage).toBe(true);
  });

  it.each(USER_INPUT_TASKS)("asks for usable input when %s has no source or answer", (taskType) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [], { hasAssistantResponse: false });

    expect(outcome.status).toBe("waiting_user");
    expect(outcome.gate.canClaimSuccess).toBe(false);
    expect(outcome.replaceAssistantMessage).toBe(true);
    expect(outcome.safeMessage).not.toMatch(/契约|校验|落库|成功条件|report persisted/);
  });

  it.each<{
    taskType: AgentTaskType;
    completedCriteria: string[];
    readBackCriterion: string;
  }>([
    { taskType: "jd_evaluation", completedCriteria: ["source content extracted or fetched", "A-G evaluation generated", "report persisted"],
      readBackCriterion: "saved report read-back verification passes" },
    { taskType: "offer_evaluation", completedCriteria: ["offer content extracted or fetched", "offer modules generated", "offer/report persisted"],
      readBackCriterion: "saved offer/report read-back verification passes" },
    { taskType: "reference_resume_save", completedCriteria: ["source resume content present", "role category confirmed", "reference resume persisted"],
      readBackCriterion: "reference resume read-back verification passes" },
    { taskType: "profile_update", completedCriteria: ["candidate signals extracted", "signal validator passes"],
      readBackCriterion: "profile or memory write read-back verification passes" },
    { taskType: "profile_update", completedCriteria: ["candidate signals extracted"],
      readBackCriterion: "profile or memory write read-back verification passes" },
  ])("recovers an unverified $taskType write instead of asking the user to repair it", ({ taskType, completedCriteria, readBackCriterion }) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, completedCriteria);

    expect(outcome.status).toBe("failed");
    expect(outcome.gate.canClaimSuccess).toBe(false);
    expect(outcome.gate.completedCriteria).toEqual(completedCriteria);
    expect(outcome.gate.unmetCriteria).toContain(readBackCriterion);
  });

  it.each<{
    taskType: AgentTaskType;
    persistedCriterion: string;
  }>([
    { taskType: "jd_evaluation", persistedCriterion: "report persisted" },
    { taskType: "offer_evaluation", persistedCriterion: "offer/report persisted" },
    { taskType: "reference_resume_save", persistedCriterion: "reference resume persisted" },
  ])("does not ask for a new source after an unverified $taskType write", ({ taskType, persistedCriterion }) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [persistedCriterion]);

    expect(outcome.status).toBe("failed");
    expect(outcome.gate.completedCriteria).toEqual([persistedCriterion]);
    expect(outcome.gate.unmetCriteria.length).toBeGreaterThan(0);
  });

  it.each<AgentTaskType>(["jd_evaluation", "offer_evaluation", "reference_resume_save", "profile_update"])(
    "preserves an explicit material or approval request for %s",
    (taskType) => {
      const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
      const outcome = resolveTaskContractRunOutcome(contract, [], { requiresClarification: true, hasAssistantResponse: true });

      expect(outcome.status).toBe("waiting_user");
      expect(outcome.replaceAssistantMessage).toBe(false);
      expect(outcome.safeMessage).toBeUndefined();
    },
  );

  it("does not downgrade a read-back verified report to a missing JD", () => {
    const contract = createAgentTaskContract({ taskType: "jd_evaluation", target: "评估字节跳动 JD" });
    const completedCriteria = inferCompletedCriteriaFromToolResult(contract, {
      toolName: "evaluate_jd_full",
      toolSuccess: true,
      data: {
        reportNum: 15,
        reportReadBackVerified: true,
        jdReadBackVerified: true,
      },
      readBackVerified: true,
    });

    expect(completedCriteria).toEqual(expect.arrayContaining(contract.successCriteria));
    const outcome = resolveTaskContractRunOutcome(contract, completedCriteria, {
      hasAssistantResponse: true,
      hasUserVisibleArtifact: true,
    });

    expect(outcome.status).toBe("succeeded");
    expect(outcome.replaceAssistantMessage).toBe(false);
    expect(outcome.safeMessage).toBeUndefined();
  });

  it.each(ADVISORY_TASKS)("still recovers %s when no user-visible output exists", (taskType) => {
    const contract = createAgentTaskContract({ taskType, target: `test:${taskType}` });
    const outcome = resolveTaskContractRunOutcome(contract, [], {
      hasAssistantResponse: false,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.replaceAssistantMessage).toBe(true);
  });

  it("never exposes generic success-criterion names over a general chat answer", () => {
    const contract = createAgentTaskContract({ taskType: "general_chat", target: "帮我做自我定位" });
    const outcome = resolveTaskContractRunOutcome(contract, [], {
      hasAssistantResponse: false,
      hasUserVisibleArtifact: false,
    });

    expect(outcome.status).toBe("failed");
    expect(outcome.replaceAssistantMessage).toBe(true);
  });
});
