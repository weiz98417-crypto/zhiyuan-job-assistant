import type {
  AgentRunFactReference,
  ExecutionPrincipal,
} from "@/lib/agent/runtime/durable-agent-run";
import { contextSourceAllowed, isRestrictedContextReadScope, type ContextReadScope } from "@/lib/agent/context-read-scope";

export interface RunContextMessage {
  id?: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
}

export interface DurableRunContextMaterial {
  completedToolFacts: Array<{ toolName: string; summary: string; sourceRef?: AgentRunFactReference }>;
  scopedFacts?: boolean;
  recoveryObservations: Array<{ toolName: string; summary: string }>;
  evidence: Array<{ type: string; content: string }>;
  gates: Array<{
    gateId?: string;
    toolName: string;
    status: string;
    scopeHash: string;
    request?: Record<string, unknown>;
    resolvedAt?: string | null;
  }>;
  factRefs: AgentRunFactReference[];
}

export interface DurableRunContextSource {
  load(principal: ExecutionPrincipal, runId: string, scope?: ContextReadScope): Promise<DurableRunContextMaterial>;
}

export interface BuildRunContextInput {
  contract: unknown;
  checkpoint?: {
    messages?: RunContextMessage[];
    plan?: Record<string, unknown>;
    factRefs?: AgentRunFactReference[];
  } | null;
  conversationMessages?: RunContextMessage[];
  pendingInputs: RunContextMessage[];
  completedToolFacts: Array<{ toolName: string; summary: string }>;
  scopedFacts?: boolean;
  recoveryObservations?: Array<{ toolName: string; summary: string }>;
  evidence: Array<{ type: string; content: string }>;
  gates: DurableRunContextMaterial["gates"];
  factRefs?: AgentRunFactReference[];
  contextReadScope?: ContextReadScope;
}

export interface RebuiltRunContext {
  messages: RunContextMessage[];
  contract: unknown;
  plan: Record<string, unknown>;
  factRefs: AgentRunFactReference[];
  compacted: boolean;
}

export function buildRunContext(input: BuildRunContextInput): RebuiltRunContext {
  const checkpointMessages = input.checkpoint?.messages || [];
  const restricted = isRestrictedContextReadScope(input.contextReadScope);
  const baseMessages = restricted
    ? contextSourceAllowed(input.contextReadScope, "history") ? (input.conversationMessages || []).filter((message) => message.role === "user") : []
    : checkpointMessages.length > 0
    ? checkpointMessages
    : input.conversationMessages || [];
  const messages: RunContextMessage[] = [
    {
      role: "system",
      content: `Durable Run Contract:\n${JSON.stringify(input.contract)}`,
    },
    ...baseMessages.map(cloneMessage),
  ];

  for (const fact of restricted && !input.scopedFacts ? [] : input.completedToolFacts) {
    messages.push({
      role: "tool",
      content: `[VERIFIED_TOOL_FACT tool=${fact.toolName}] ${fact.summary}`,
    });
  }
  for (const observation of restricted ? [] : input.recoveryObservations || []) {
    messages.push({
      role: "system",
      content: `[RECOVERY_TOOL_OBSERVATION tool=${observation.toolName}] ${observation.summary}`,
    });
  }
  for (const item of restricted ? [] : input.evidence) {
    if (item.type !== "model.output_complete") continue;
    messages.push({ role: "assistant", content: item.content });
  }
  for (const gate of restricted ? [] : input.gates) {
    messages.push({
      role: "system",
      content: `[RUN_GATE tool=${gate.toolName} status=${gate.status} scope=${gate.scopeHash}]`,
    });
  }
  const seenInputIds = new Set(messages.flatMap((message) => message.id ? [message.id] : []));
  for (const pendingInput of input.pendingInputs) {
    if (pendingInput.id && seenInputIds.has(pendingInput.id)) continue;
    if (pendingInput.id) seenInputIds.add(pendingInput.id);
    messages.push(cloneMessage(pendingInput));
  }

  return {
    messages,
    contract: input.contract,
    plan: { ...(input.checkpoint?.plan || {}) },
    factRefs: deduplicateFactRefs([
      ...(restricted ? [] : input.checkpoint?.factRefs || []),
      ...(restricted && !input.scopedFacts ? [] : input.factRefs || []),
    ]),
    compacted: false,
  };
}

function cloneMessage(message: RunContextMessage): RunContextMessage {
  return {
    ...message,
    images: message.images ? [...message.images] : undefined,
  };
}

function deduplicateFactRefs(references: AgentRunFactReference[]): AgentRunFactReference[] {
  const byKey = new Map<string, AgentRunFactReference>();
  for (const reference of references) {
    byKey.set(`${reference.type}:${reference.id}:${reference.version}`, { ...reference });
  }
  return Array.from(byKey.values());
}
