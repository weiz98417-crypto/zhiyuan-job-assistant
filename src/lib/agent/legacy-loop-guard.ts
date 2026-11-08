import { NextResponse } from "next/server";

/**
 * The browser-side ReAct loop was removed in M1 (ADR-0023). These legacy
 * endpoints stay reachable only for explicit local diagnostics; production
 * clients must use the durable worker through /api/agent/runs.
 */
export function legacyLoopEnabled(): boolean {
  return process.env.AGENT_LEGACY_LOOP_ENABLED === "1";
}

export function legacyLoopDisabledResponse(): Response {
  return NextResponse.json({
    success: false,
    error: "旧浏览器 Agent Loop 已停用，请使用 durable worker 的 /api/agent/runs。",
    code: "LEGACY_LOOP_DISABLED",
  }, { status: 410 });
}
