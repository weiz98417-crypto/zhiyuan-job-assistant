import type { DataRepositories } from "@/lib/data-repositories";
import type { TaskWriteDomain } from "@/lib/agent/task-operation";
import type { DurableMutationTarget } from "@/lib/agent/tools/action-tool-risk";
import { assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";

type WriteRule = { domain: TaskWriteDomain; target: DurableMutationTarget; ownerIndex: number };
const rules = {
  cv: { upsert: ["resume", "cv", 0], upsertIfCurrent: ["resume", "cv", 0] },
  resumeDocuments: { createIntake: ["resume", "cv", 1] },
  resumeDrafts: { createArtifact: ["resume_proposal", "cv", 1], updateStatus: ["resume_proposal", "cv", 2] },
  resumeEditProposals: { create: ["resume_proposal", "cv", 1], apply: ["resume", "cv", 1],
    discard: ["resume_proposal", "cv", 1], rollback: ["resume", "cv", 1] },
  applications: { upsert: ["application", "application", 1], updateStatus: ["application", "application", 2], insertEvent: ["application", "application", 1] },
  reports: { upsert: ["report", "report", 1], updateMetadata: ["report", "report", 2], delete: ["report", "report", 1] },
  jds: { insert: ["report", "jd", 1], update: ["report", "jd", 2], delete: ["report", "jd", 1] },
  profiles: { upsert: ["profile", "profile", 0], deleteSignals: ["profile", "profile", 0] },
  signals: { insert: ["profile", "profile", 1], insertMany: ["profile", "profile", 1], update: ["profile", "profile", 2], delete: ["profile", "profile", 1] },
  referenceResumes: { insert: ["reference_resume", "cv", 1], update: ["reference_resume", "cv", 2], delete: ["reference_resume", "cv", 1] },
  sessions: { create: ["interview_session", "session", 1], update: ["interview_session", "session", 1] },
  stories: { create: ["memory_candidate", "memory", 1] },
  offers: { upsert: ["report", "offer", 1], update: ["report", "offer", 2], delete: ["report", "offer", 1] },
  offerReports: { insert: ["report", "report", 1], delete: ["report", "report", 1] },
  preferences: { record: ["profile", "profile", 1] },
  agentPreferences: { upsert: ["profile", "profile", 1] },
} satisfies Partial<{ [Repository in keyof DataRepositories]: Partial<Record<keyof DataRepositories[Repository], readonly [TaskWriteDomain, DurableMutationTarget, number]>> }>;

export function guardAgentRepositoryWrites(repositories: DataRepositories): DataRepositories {
  for (const [repositoryName, methods] of Object.entries(rules)) {
    const repository = repositories[repositoryName as keyof DataRepositories] as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const [methodName, tuple] of Object.entries(methods)) {
      const [domain, target, ownerIndex] = tuple;
      const rule: WriteRule = { domain, target, ownerIndex };
      const original = repository[methodName];
      repository[methodName] = async (...args: unknown[]) => {
        await assertAgentWriteAllowed(rule.domain, rule.target, typeof args[rule.ownerIndex] === "string" ? args[rule.ownerIndex] as string : undefined);
        return original.apply(repository, args);
      };
    }
  }
  return repositories;
}
