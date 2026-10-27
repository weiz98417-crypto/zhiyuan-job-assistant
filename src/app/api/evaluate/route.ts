import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { loadJDResumeEvidence } from "@/lib/server/jd-resume-evidence";
import {
  evaluateJobDescription,
  type JDEvaluationUserProfile,
} from "@/lib/server/jd-evaluation-service";

export async function POST(request: Request) {
  const user = await getCurrentUser().catch(() => null);
  if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  try {
    const body = await request.json() as {
      jdText?: string;
      language?: "zh" | "en";
      cvText?: string;
      cvVersion?: string;
      userProfile?: JDEvaluationUserProfile;
      targetCompany?: string;
    };
    if (!body.jdText || body.jdText.trim().length < 50) {
      return NextResponse.json(
        { success: false, error: "JD 文本太短，请粘贴完整的职位描述（至少 50 字）" },
        { status: 400 },
      );
    }
    const source = await loadJDResumeEvidence({ userId: user.userId }, body.cvVersion);
    const result = await evaluateJobDescription({
      jdText: body.jdText,
      language: body.language,
      cvText: source.text || (!body.cvVersion ? body.cvText : ""),
      cvSource: source.text ? { versionId: source.versionId, contentHash: source.contentHash } : undefined,
      userProfile: body.userProfile,
      targetCompany: body.targetCompany,
      signal: request.signal,
    });
    return NextResponse.json({ success: true, data: { reportNum: 0, ...result } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知错误";
    console.error("Evaluate API error:", message);
    return NextResponse.json({ success: false, error: `评估失败: ${message}` }, { status: 500 });
  }
}
