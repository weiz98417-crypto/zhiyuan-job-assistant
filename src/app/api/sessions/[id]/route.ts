import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isAuthenticationError } from "@/lib/security/auth-guards";
import { getDataRepositories } from "@/lib/data-repositories";
import {
  projectSessionMutationForPersistence,
  projectSessionRowForUser,
} from "@/lib/agent/surface-projection";
import { readSessionRowsWithDurableMessages } from "@/lib/agent/runtime/session-api-readback";
import { browserSessionMutationError, hasDurableInterviewCheckpoint } from "@/lib/server/browser-session-mutation";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    let user;
    try {
      user = await getCurrentUser();
    } catch (error) {
      if (!isAuthenticationError(error)) throw error;
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    if (!validSessionId(id)) return NextResponse.json({ success: false, error: "Invalid session id" }, { status: 400 });
    const row = await getDataRepositories().sessions.get(Number(id), user.userId);
    if (!row || row.deleted_at) return NextResponse.json({ success: false, error: "Session not found" }, { status: 404 });
    const [session] = await readSessionRowsWithDurableMessages([row], user.userId, { includeImages: true });
    return NextResponse.json({ success: true, data: projectSessionRowForUser(session) });
  } catch (err) {
    console.error("[sessions] detail read failed", err);
    return NextResponse.json({ success: false, error: "无法读取对话，请稍后重试。" }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    let user;
    try {
      user = await getCurrentUser();
    } catch (error) {
      if (!isAuthenticationError(error)) throw error;
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    if (!validSessionId(id)) return NextResponse.json({ success: false, error: "Invalid session id" }, { status: 400 });
    let raw;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 });
    }
    // 0.11.0-C (ADR-0036): the worker is the sole transcript writer. The
    // browser may update session metadata but never the messages array.
    if (raw && typeof raw === "object" && "messages" in raw) {
      return NextResponse.json(
        { success: false, error: "messages 由 Agent Worker 独占写入；客户端请通过 durable Run 提交内容。" },
        { status: 422 },
      );
    }
    const mutationError = browserSessionMutationError(raw);
    if (mutationError) return NextResponse.json({ success: false, error: mutationError }, { status: 422 });
    const row = await getDataRepositories().sessions.get(Number(id), user.userId);
    if (!row || row.deleted_at) return NextResponse.json({ success: false, error: "Session not found" }, { status: 404 });
    if ("interviewState" in raw || "agentState" in raw) {
      if (hasDurableInterviewCheckpoint(row.interview_state_json)) {
        return NextResponse.json({ success: false, error: "本场面试已经开始，状态与执行凭据只由面试引擎维护。" }, { status: 422 });
      }
    }
    const body = projectSessionMutationForPersistence(raw);
    const ok = await getDataRepositories().sessions.update(Number(id), user.userId, body);
    if (!ok) return NextResponse.json({ success: false, error: "No fields to update" }, { status: 400 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[sessions] detail update failed", err);
    return NextResponse.json({ success: false, error: "无法更新对话，请稍后重试。" }, { status: 500 });
  }
}

function validSessionId(id: string): boolean {
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}
