import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { withJDAnalysisTransaction } from "@/lib/data-repositories";
import { trackApplicationWithRepositories } from "@/lib/application-workflow";
import { isFivePointScore } from "@/lib/score-scale";
import { AgentWriteAuthorizationError, assertInteractiveWriteRequest } from "@/lib/server/agent-write-authorization";
import { ApplicationInputError } from "@/lib/application-validation";

interface SaveRequest {
  company: string;
  role: string;
  overallScore: number;
  archetype: string;
  legitimacy: string;
  blocks: Record<string, { content: string; score: number }>;
  jdText: string;
  keywords?: string[];
  actions: {
    saveJD: boolean;
    addToTracker: boolean;
  };
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 40);
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SaveRequest;
    assertInteractiveWriteRequest(body as unknown as Record<string, unknown>);
    const user = await getCurrentUser();
    const { company, role, overallScore, archetype, legitimacy, blocks, jdText, keywords = [], actions } = body;

    if (!company || !role) {
      return NextResponse.json({ success: false, error: "缺少公司名或岗位名" }, { status: 400 });
    }
    if (!isFivePointScore(overallScore)) {
      return NextResponse.json({ success: false, error: "JD 评分必须在 0–5 分之间" }, { status: 400 });
    }

    const date = new Date().toISOString().split("T")[0];
    const result = await withJDAnalysisTransaction(user.userId, async ({ client, applications, reportNum }) => {
      await client.query(`
        INSERT INTO reports (user_id, report_num, date, company, role, archetype, overall_score, legitimacy, blocks_json, keywords_json, source_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)
      `, [user.userId, reportNum, date, company, role, archetype || "", overallScore, legitimacy || "", JSON.stringify(blocks), JSON.stringify(keywords), ""]);

      let jdId: number | null = null;
      if (actions.saveJD && jdText && jdText.trim().length >= 50) {
        const inserted = await client.query(`
          INSERT INTO jds (user_id, company, role, source_type, source_url, body, keywords_json, report_id)
          VALUES ($1,$2,$3,'agent','',$4,$5::jsonb,$6) RETURNING id
        `, [user.userId, company, role, jdText, JSON.stringify(keywords), reportNum]);
        jdId = Number(inserted.rows[0].id);
      }

      let trackerResult = null;
      if (actions.addToTracker) {
        trackerResult = await trackApplicationWithRepositories({
          reportNum, date, company, role, jdId: jdId ?? undefined, score: overallScore, status: "evaluated",
          notes: `Archetype: ${archetype}`, source: "report_save",
          metadata: { reportPath: `reports/${String(reportNum).padStart(3, "0")}-${slugify(company)}-${date}.md` },
        }, user.userId, applications);
        if (!trackerResult.success) throw new ApplicationInputError(trackerResult.error || "投递追踪写入失败");
      }
      return { reportNum, jdId, trackerResult };
    });

    return NextResponse.json({
      success: true,
      data: { reportNum: result.reportNum, jdId: result.jdId, jdSaved: actions.saveJD, trackerUpdated: Boolean(result.trackerResult?.success), tracker: result.trackerResult?.data },
    });
  } catch (error: unknown) {
    if (error instanceof ApplicationInputError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    if (error instanceof AgentWriteAuthorizationError) return NextResponse.json({ success: false, error: error.message }, { status: 403 });
    const message = error instanceof Error ? error.message : "未知错误";
    return NextResponse.json({ success: false, error: `保存失败: ${message}` }, { status: 500 });
  }
}
