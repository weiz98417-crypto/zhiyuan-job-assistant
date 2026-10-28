import { NextRequest, NextResponse } from "next/server";
import { startJobDiscoveryRunForUser, type JobDiscoveryRunInput } from "@/lib/job-discovery-run";
import { getCurrentScanUserId, isScanAuthError } from "@/lib/scan-auth";
import { ensureWeeklyDigestSchedule } from "@/lib/agent/runtime/scheduled-runs";

export async function POST(request: NextRequest) {
  try {
    const userId = await getCurrentScanUserId();

    let body: JobDiscoveryRunInput = {};
    try {
      body = await request.json();
    } catch {
      // empty body
    }

    const run = await startJobDiscoveryRunForUser(userId, body);
    if (!run.success && ["missing_title_keywords", "invalid_criteria"].includes(run.error)) {
      return NextResponse.json(
        { error: run.error, message: run.message },
        { status: 400 },
      );
    }
    if (!run.success) {
      return NextResponse.json({ error: run.error, message: run.message }, { status: 500 });
    }
    if (run.conflict) {
      return NextResponse.json(
        { error: "scan_already_running", existingScanId: run.scanId },
        { status: 409 },
      );
    }

    // Spec 19: first job-discovery use implicitly enables the weekly digest (settings page is phase 2).
    await ensureWeeklyDigestSchedule(userId).catch((error: unknown) => {
      console.error(`[scheduled-runs] failed to ensure digest schedule: ${error instanceof Error ? error.message : error}`);
    });
    return NextResponse.json({ scanId: run.scanId, companiesTotal: run.companiesTotal }, { status: 201 });
  } catch (error: unknown) {
    if (isScanAuthError(error)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const msg = error instanceof Error ? error.message : "未知错误";
    console.error("POST /api/scan error:", msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
