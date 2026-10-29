import { expect, vi } from "vitest";
import type { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";

export async function claimExactRun(runtime: DurableAgentRunService, workerId: string, runId: string) {
  // A PostgreSQL wake time can be ahead of the caller's millisecond clock.
  // Retry only an empty queue; exceptions and a different claimed run must fail.
  const claimed = await vi.waitUntil(() => runtime.claimNextRun({ workerId }), { timeout: 5_000, interval: 20 });
  expect(claimed.id).toBe(runId);
  return claimed;
}
