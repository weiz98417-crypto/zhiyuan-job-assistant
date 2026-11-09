import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import {
  getDurableAgentRuntime,
  isDurableAgentRuntimeAvailable,
} from "@/lib/agent/runtime/runtime-factory";
import type { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { readUserRunEventBatch, UserRunEventReader } from "@/lib/agent/runtime/run-event-projection";
import { runEventBroadcast } from "@/lib/agent/runtime/run-event-broadcast";

// Ticket 10: terminal AND idle-waiting runs release the SSE connection; the client
// replays from its saved cursor when the run resumes.
const STREAM_CLOSE_STATUSES = new Set(["succeeded", "failed", "cancelled", "waiting_user", "paused"]);
const BACKSTOP_POLL_MS = 2_000;
const PING_INTERVAL_MS = 15_000;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await currentUserOrNull();
    if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    if (!isDurableAgentRuntimeAvailable()) {
      return NextResponse.json({ success: false, error: "Durable Agent Runtime unavailable" }, { status: 503 });
    }

    const rawAfter = new URL(request.url).searchParams.get("after") || "0";
    const lastEventId = Number(request.headers.get("Last-Event-ID") || "0");
    const afterCursor = Math.max(
      Number(rawAfter),
      Number.isFinite(lastEventId) ? lastEventId : 0,
    );
    if (!Number.isFinite(afterCursor) || afterCursor < 0) {
      return NextResponse.json({ success: false, error: "Invalid event cursor" }, { status: 400 });
    }

    const { id } = await params;
    const runtime = getDurableAgentRuntime();
    const principal = { userId: user.userId };
    if (request.headers.get("Accept")?.includes("text/event-stream")) {
      return streamRunEvents(request, runtime, principal, id, Math.floor(afterCursor));
    }
    const events = await readUserRunEventBatch(runtime, principal, id, Math.floor(afterCursor));
    const cursor = events.at(-1)?.sequence ?? Math.floor(afterCursor);
    return NextResponse.json({ success: true, data: { events, cursor } });
  } catch (error) {
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}

function streamRunEvents(
  request: Request,
  runtime: DurableAgentRunService,
  principal: { userId: string },
  runId: string,
  afterCursor: number,
): Response {
  const encoder = new TextEncoder();
  const eventsReader = new UserRunEventReader(runtime, principal, runId);
  let cancelStream: () => void = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let cursor = afterCursor;
      let closed = false;
      let reading = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let lastFrameAt = Date.now();
      let trackedStatus: string | null = null;
      let unsubscribe: () => void = () => {};

      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        unsubscribe();
        try { controller.close(); } catch {}
      };
      cancelStream = close;
      request.signal.addEventListener("abort", close, { once: true });

      const enqueue = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
          lastFrameAt = Date.now();
        } catch {
          close();
        }
      };

      const schedule = (milliseconds: number) => {
        if (closed) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void read(), milliseconds);
      };

      const read = async () => {
        if (closed || reading) return;
        reading = true;
        try {
          const events = await eventsReader.read(cursor);
          if (closed) return;
          let frames = "";
          for (const event of events) {
            cursor = Math.max(cursor, event.sequence);
            if (event.type === "run.status_changed") {
              const status = String(event.payload.status || "");
              if (status) trackedStatus = status;
            } else if (event.type === "run.paused") {
              trackedStatus = "paused";
            } else if (event.type === "run.resumed" || event.type === "run.input_accepted") {
              trackedStatus = "queued";
            }
            frames += `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          }
          if (frames) enqueue(frames);
          if (trackedStatus && STREAM_CLOSE_STATUSES.has(trackedStatus)) {
            close();
            return;
          }
          if (Date.now() - lastFrameAt >= PING_INTERVAL_MS) enqueue("event: ping\ndata: {}\n\n");
          schedule(BACKSTOP_POLL_MS);
        } catch (error) {
          if (!closed) {
            closed = true;
            if (timer) clearTimeout(timer);
            unsubscribe();
            try { controller.error(error); } catch {}
          }
        } finally {
          reading = false;
        }
      };

      void (async () => {
        // Replay first: the newest lifecycle event in the log is authoritative.
        await read();
        if (closed) return;
        if (trackedStatus === null) {
          // Cursor is already past every lifecycle event (e.g. reconnect after
          // terminal): ask the run itself whether this stream should stay open.
          try {
            const run = await runtime.getRun(principal, runId);
            if (closed) return;
            if (!run) { close(); return; }
            trackedStatus = run.status;
            if (STREAM_CLOSE_STATUSES.has(run.status)) { close(); return; }
          } catch {
            if (closed) return;
          }
        }
        unsubscribe = runEventBroadcast.subscribe((notifiedRunId) => {
          if (notifiedRunId === runId) void read();
        });
        schedule(BACKSTOP_POLL_MS);
      })();
    },
    cancel() {
      cancelStream();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

async function currentUserOrNull() {
  try {
    return await getCurrentUser();
  } catch {
    return null;
  }
}