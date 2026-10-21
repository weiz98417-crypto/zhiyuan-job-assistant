import { createHash } from "crypto";
import type { BeginToolAttemptInput, ToolAttemptRecord } from "@/lib/agent/runtime/governed-tool-attempt";

export function hashToolInput(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function assertToolAttemptIdentity(attempt: ToolAttemptRecord, input: Pick<BeginToolAttemptInput,
  "principal" | "runId" | "toolName" | "argsHash">): void {
  if (attempt.userId !== input.principal.userId || attempt.runId !== input.runId
    || attempt.toolName !== input.toolName || attempt.argsHash !== input.argsHash
    || !attempt.args || hashToolInput(attempt.args) !== input.argsHash) {
    throw new Error("Tool attempt identity mismatch; result cannot be consumed");
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
