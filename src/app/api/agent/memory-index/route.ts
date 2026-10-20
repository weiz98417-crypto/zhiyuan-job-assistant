import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabaseDriver, isPostgresConfigured } from "@/lib/postgres";
import { prepareMemorySourceBestEffort, upsertEmbeddedMemoryChunks } from "@/lib/memory/postgres-memory";
import { MEMORY_SOURCE_TYPES, type MemorySourceType } from "@/lib/memory/vector-memory";
import { acquireAgentMemoryCaptureScope, loadAgentMemorySource } from "@/lib/server/agent-memory-source";

const SOURCE_TYPES = new Set<string>(MEMORY_SOURCE_TYPES);

export async function POST(request: Request) {
  let releaseScope: (() => Promise<void>) | undefined;
  try {
    const user = await getCurrentUser();
    const body = await request.json().catch(() => ({})) as {
      sourceType?: string;
      sourceId?: string | number;
      text?: string;
      title?: string;
      metadata?: Record<string, unknown>;
      sessionId?: string | number;
      runId?: string;
      requestId?: string;
    };

    if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) {
      return NextResponse.json({ success: true, skipped: true, reason: "PostgreSQL memory is not configured" });
    }

    if (!body.sourceType || !SOURCE_TYPES.has(body.sourceType)) {
      return NextResponse.json({ success: false, error: "Invalid sourceType" }, { status: 400 });
    }
    if (body.sourceId === undefined || body.sourceId === null || !String(body.sourceId).trim()) {
      return NextResponse.json({ success: false, error: "sourceId is required" }, { status: 400 });
    }
    if (!body.text || body.text.trim().length < 20) {
      return NextResponse.json({ success: false, error: "text must be at least 20 chars" }, { status: 400 });
    }

    const source = await loadAgentMemorySource(user.userId, body);
    if (!source || body.sourceType === "session") {
      return NextResponse.json({ success: false, error: "来源未通过服务端核验，普通对话候选不能直接建立检索索引" }, { status: 422 });
    }

    const chunks = await prepareMemorySourceBestEffort({
      userId: user.userId,
      sourceType: body.sourceType as MemorySourceType,
      sourceId: body.sourceId,
      text: source.text,
      title: "",
      metadata: { sourceVerified: true },
    });
    releaseScope = await acquireAgentMemoryCaptureScope(user.userId, body);
    const currentSource = await loadAgentMemorySource(user.userId, body);
    if (!currentSource || currentSource.text !== source.text) {
      return NextResponse.json({ success: false, error: "来源或采集授权已变更，请重新核验" }, { status: 422 });
    }
    await upsertEmbeddedMemoryChunks(chunks);

    const embedded = chunks.filter((chunk) => chunk.embeddingStatus === "embedded").length;
    const failed = chunks.filter((chunk) => chunk.embeddingStatus === "failed").length;
    return NextResponse.json({ success: true, data: { chunks: chunks.length, embedded, failed, readBackVerified: true } });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Not authenticated" || message === "Invalid or expired token") {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    console.error("[agent/memory-index] failed:", message);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  } finally {
    await releaseScope?.();
  }
}
