import { NextResponse } from "next/server";
import { getCurrentUser, verifyTokenVersion } from "@/lib/auth";
import { getDatabaseDriver, isPostgresConfigured } from "@/lib/postgres";
import { admitMemory } from "@/lib/memory/admission";
import { acquireAgentMemoryCaptureScope, loadAgentMemorySource } from "@/lib/server/agent-memory-source";

const PENDING_CANDIDATE_RESPONSE = { status: "candidate" as const, readBackVerified: true as const };

export async function POST(request: Request) {
  let releaseScope: (() => Promise<void>) | undefined;
  try {
    const user = await getCurrentUser();
    await verifyTokenVersion(user);
    const body = await request.json().catch(() => ({})) as {
      memoryType?: string;
      canonicalText?: string;
      sourceType?: string;
      sourceId?: string | number;
      quote?: string;
      confidence?: number;
      importance?: number;
      extractionMethod?: string;
      metadata?: Record<string, unknown>;
      sessionId?: string | number;
      runId?: string;
      requestId?: string;
    };

    if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) {
      return NextResponse.json({ success: true, skipped: true, reason: "PostgreSQL memory is not configured" });
    }

    const canonicalText = (body.canonicalText || "").trim();
    if (!canonicalText || canonicalText.length < 8) {
      return NextResponse.json({ success: false, error: "canonicalText is required" }, { status: 400 });
    }
    const sourceId = String(body.sourceId ?? "").trim();
    if (!sourceId) {
      return NextResponse.json({ success: false, error: "sourceId is required" }, { status: 400 });
    }

    releaseScope = await acquireAgentMemoryCaptureScope(user.userId, body);
    const source = await loadAgentMemorySource(user.userId, body);
    const quote = (body.quote || "").trim();
    if (!source || !quote || !source.text.includes(quote) || source.personal && !source.text.includes(canonicalText)) {
      return NextResponse.json({ success: false, error: "记忆原文未通过服务端来源核验" }, { status: 422 });
    }
    const admittedText = source.personal ? canonicalText : quote;

    const result = await admitMemory({
      userId: user.userId,
      agentId: "profile",
      kind: source.personal ? "session_observation" : "source_document",
      sourceType: body.sourceType || "agent",
      sourceId,
      fact: {
        partition: "core",
        subject: `${body.sourceType || "agent"}:${sourceId}`,
        predicate: `${body.sourceType}_observation`,
        object: { observation: admittedText },
        canonicalText: admittedText,
        confidence: 0.55,
        importance: 0.5,
      },
      evidence: {
        quote,
        extractionMethod: "source_verified_writeback",
        isDocument: !source.personal,
        isQuotation: !source.personal,
        metadata: { sourceVerified: true, ...(source.captureScope ? { captureScope: source.captureScope } : {}) },
      },
    });
    const statusResponse = result.outcome === "candidate"
      ? PENDING_CANDIDATE_RESPONSE
      : { status: result.outcome, readBackVerified: false as const };
    if (result.outcome === "rejected" || result.outcome === "clarify" || result.outcome === "behavior_signal") {
      return NextResponse.json({
        success: false,
        error: result.reason,
        data: { ...statusResponse, admissionReason: result.reason, readBackVerified: false },
      }, { status: result.outcome === "clarify" ? 400 : 422 });
    }
    return NextResponse.json({
      success: true,
      data: {
        itemId: result.candidate?.id,
        ...statusResponse,
        admissionReason: result.reason,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Not authenticated" || message === "Invalid or expired token" || message === "Token has been revoked") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    console.error("[agent/memory-writeback] failed:", message);
    return NextResponse.json({ success: false, error: "Memory admission failed" }, { status: 500 });
  } finally {
    await releaseScope?.();
  }
}
