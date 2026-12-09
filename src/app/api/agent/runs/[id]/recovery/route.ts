import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDurableAgentRuntime, isDurableAgentRuntimeAvailable } from "@/lib/agent/runtime/runtime-factory";
import { runReceipt } from "@/lib/agent/runtime/run-receipt";
import type { AgentRunRecoveryAction } from "@/lib/agent/runtime/durable-agent-run";

const RECOVERY_ACTIONS = new Set(["retry_reconcile", "abandon_and_continue", "manual_resolve"]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!isDurableAgentRuntimeAvailable()) {
      return NextResponse.json({ success: false, error: "Durable Agent Runtime unavailable" }, { status: 503 });
    }
    const body = await request.json().catch(() => ({}));
    const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
    const action = typeof body.action === "string" ? body.action.trim() : "";
    if (!requestId) return NextResponse.json({ success: false, error: "requestId is required" }, { status: 400 });
    if (!RECOVERY_ACTIONS.has(action)) {
      return NextResponse.json({ success: false, error: "Unknown recovery action" }, { status: 400 });
    }
    const { id } = await params;
    const run = await getDurableAgentRuntime().requestRecovery(
      { userId: user.userId },
      id,
      action as AgentRunRecoveryAction,
      requestId,
    );
    return NextResponse.json({ success: true, data: { run: runReceipt(run) } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message === "Agent Run not found" ? 404 : 500;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}
