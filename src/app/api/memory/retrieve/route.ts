import { NextResponse } from "next/server";
import { getCurrentUser, verifyTokenVersion } from "@/lib/auth";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { normalizeMemorySourceFilters, type MemorySourceFilter } from "@/lib/memory/vector-memory";
import { enforceAgentMemoryPolicy } from "@/lib/agent/memory-context";
import { resolveAgentMemoryPolicy } from "@/lib/agent/memory-policy";
import { retrieveGovernedMemory } from "@/lib/memory/retrieval";
import { resolveGovernedFactSourceType } from "@/lib/memory/source-policy";

const ALLOWED_FILTERS = new Set([
  "resume",
  "jd",
  "offer",
  "interview",
  "report",
  "profile",
  "cv",
  "reference_resume",
  "jd_report",
  "offer_report",
  "session",
  "story",
  "profile_signal",
]);

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const body: unknown = await request.json().catch(() => null);
    if (!isRetrieveBody(body)) {
      return NextResponse.json({ success: false, error: "Invalid memory retrieval request" }, { status: 400 });
    }

    const trustedContext = resolveTrustedAgentContext(request);
    if ((body.task?.trim() || body.agentId?.trim()) && !trustedContext) {
      return NextResponse.json({ success: false, error: "Trusted agent execution context required" }, { status: 403 });
    }
    const task = trustedContext?.task;
    const agentId = trustedContext?.agentId || "user";

    const query = body.query.trim();

    const policy = resolveAgentMemoryPolicy(task);
    const requestedSourceTypes = normalizeMemorySourceFilters(normalizeSourceTypes(body.sourceTypes));
    const sourceTypes = body.sourceTypes !== undefined
      ? policy.allowedSourceTypes.filter((sourceType) => requestedSourceTypes.includes(sourceType))
      : policy.allowedSourceTypes;
    if (policy.semanticTopK <= 0 || sourceTypes.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          snippets: [],
          facts: [],
          profile: [],
          policyId: policy.id,
          task: policy.task,
          deniedSources: [],
          warnings: ["semantic_memory_denied_by_policy"],
        },
      });
    }

    const governed = await retrieveGovernedMemory({
      principal: { userId: user.userId },
      agentId,
      query,
      sourceTypes,
      limit: Math.min(body.limit || policy.semanticTopK, policy.maxSemanticSnippets),
    });
    if (governed.warnings.some(warning => ["facts:unavailable", "profile:unavailable", "provenance:unavailable"].includes(warning))) {
      return memoryUnavailableResponse();
    }
    const enforced = enforceAgentMemoryPolicy({
      policy,
      agentId,
      structuredFacts: [],
      semanticSnippets: governed.snippets,
    });

    return NextResponse.json({
      success: true,
      data: {
        snippets: enforced.semanticSnippets,
        facts: governed.facts.filter((fact) => {
          const sourceType = resolveGovernedFactSourceType(fact.sourceType);
          return sourceType !== null && policy.allowedSourceTypes.includes(sourceType);
        }),
        profile: governed.profile,
        deniedSources: enforced.deniedSources,
        policyId: policy.id,
        task: policy.task,
        warnings: governed.warnings,
      },
    });
  } catch (error: unknown) {
    if (isAuthenticationError(error)) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const databaseCode = (error as { code?: unknown } | null)?.code;
    console.error("[memory/retrieve] unavailable:", typeof databaseCode === "string" && /^[0-9A-Z]{5}$/.test(databaseCode) ? databaseCode : "MEMORY_RETRIEVAL_UNAVAILABLE");
    return memoryUnavailableResponse();
  }
}

function memoryUnavailableResponse() {
  return NextResponse.json({ success: false, error: "Memory retrieval is temporarily unavailable. Please retry.", code: "MEMORY_RETRIEVAL_UNAVAILABLE", retryable: true }, { status: 503 });
}

function resolveTrustedAgentContext(request: Request): { agentId: string; task?: string } | null {
  const token = process.env.AGENT_INTERNAL_TOKEN?.trim();
  const suppliedToken = request.headers.get("x-agent-internal-token")?.trim();
  const agentId = request.headers.get("x-agent-id")?.trim();
  if (!token || !suppliedToken || suppliedToken !== token || !agentId) return null;
  if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(agentId)) return null;
  const task = request.headers.get("x-agent-task")?.trim() || undefined;
  return { agentId, task };
}

function normalizeSourceTypes(sourceTypes: string[] | undefined): MemorySourceFilter[] {
  if (!Array.isArray(sourceTypes)) return [];
  return sourceTypes
    .map((item) => item.trim())
    .filter((item): item is MemorySourceFilter => ALLOWED_FILTERS.has(item));
}

interface RetrieveBody {
  query: string;
  sourceTypes?: string[];
  limit?: number;
  task?: string;
  agentId?: string;
}

function isRetrieveBody(value: unknown): value is RetrieveBody {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  return typeof body.query === "string" && body.query.trim().length > 0
    && (body.task === undefined || typeof body.task === "string")
    && (body.agentId === undefined || typeof body.agentId === "string")
    && (body.limit === undefined || (typeof body.limit === "number" && Number.isSafeInteger(body.limit) && body.limit > 0))
    && (body.sourceTypes === undefined || (Array.isArray(body.sourceTypes)
      && body.sourceTypes.every(item => typeof item === "string")));
}
