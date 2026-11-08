import { NextResponse } from "next/server";
import { assembleContext } from "@/lib/agent/context";
import type { AgentScenario, KnowledgeContext } from "@/lib/agent/knowledge";
import { getCurrentUser } from "@/lib/auth";
import { legacyLoopDisabledResponse, legacyLoopEnabled } from "@/lib/agent/legacy-loop-guard";

export async function POST(request: Request) {
  if (!legacyLoopEnabled()) return legacyLoopDisabledResponse();
  try {
    const user = await getCurrentUser();
    const body = await request.json();
    const { scenario, knowledgeCtx, maxApplications } = body as {
      scenario: AgentScenario;
      knowledgeCtx?: KnowledgeContext;
      maxApplications?: number;
    };

    if (!scenario || !["explore", "evaluate", "dashboard", "interview_prep", "dingwei"].includes(scenario)) {
      return NextResponse.json(
        { success: false, error: "scenario 必须是 explore / evaluate / dashboard / interview_prep / dingwei" },
        { status: 400 },
      );
    }

    const context = await assembleContext({
      scenario,
      knowledgeCtx,
      maxApplications: maxApplications ?? 5,
      userId: user.userId,
    });

    return NextResponse.json({
      success: true,
      data: {
        systemPrompt: context.systemPrompt,
        assembledAt: context.assembledAt,
        dynamicData: {
          pipelineSummary: context.dynamicData.pipelineSummary,
          applications: context.dynamicData.applications,
          pendingDecisions: context.dynamicData.pendingDecisions,
        },
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "未知错误";
    if (error instanceof Error && error.message === "Not authenticated") {
      return NextResponse.json({ success: false, error: "未登录" }, { status: 401 });
    }
    console.error("Agent context error:", message);
    return NextResponse.json(
      { success: false, error: `上下文组装失败: ${message}` },
      { status: 500 },
    );
  }
}
