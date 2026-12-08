import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { withPostgresClient } from "@/lib/postgres";

const MAX_TEXT = 160;

function text(value: unknown, max = MAX_TEXT): string {
  return String(value || "").trim().slice(0, max);
}

export async function POST(request: Request) {
  try {
    const user = await getCurrentUser();
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const company = text(body.company);
    const title = text(body.title);
    const url = text(body.url, 500);
    const location = text(body.location, 80);
    if (company.length < 2 || title.length < 2) {
      return NextResponse.json({ success: false, error: "请填写公司名称和岗位名称" }, { status: 400 });
    }
    if (url && !/^https?:\/\//i.test(url)) {
      return NextResponse.json({ success: false, error: "岗位链接必须是 http/https 地址" }, { status: 400 });
    }
    const manualScanId = `manual-${user.userId}`;
    const dedupKey = `manual:${user.userId}:${url || `${company}::${title}`}`.slice(0, 500);
    const result = await withPostgresClient(async (client) => {
      await client.query(`
        INSERT INTO scan_queue (id, user_id, status, title_positive_json, title_negative_json, location_filter, max_results, companies_total, companies_done, jobs_found, jobs_new, error_log, company_scope_json, company_scope_hash)
        VALUES ($1, $2, 'done', '["手动补充"]'::jsonb, '[]'::jsonb, '', 50, 1, 1, 0, 0, '[]'::jsonb, '{}'::jsonb, 'manual')
        ON CONFLICT (id) DO NOTHING
      `, [manualScanId, user.userId]);
      const inserted = await client.query(`
        INSERT INTO scan_jobs (scan_id, user_id, company, title, url, location, status, dedup_key,
          source_name, source_type, source_url, verification_status, match_confidence, source_metadata_json)
        VALUES ($1, $2, $3, $4, $5, $6, 'new', $7, '手动补充', 'manual', $5, 'manual', 'manual', '{"manual":true}'::jsonb)
        ON CONFLICT (dedup_key) DO UPDATE SET last_interaction_at = now()
        RETURNING id
      `, [manualScanId, user.userId, company, title, url, location, dedupKey]);
      return inserted.rows[0]?.id;
    });
    return NextResponse.json({
      success: true,
      data: { id: Number(result || 0), sourceName: "手动补充", sourceType: "manual" },
    });
  } catch (error) {
    return NextResponse.json({ success: false, error: `手动补充失败: ${error instanceof Error ? error.message : "unknown"}` }, { status: 500 });
  }
}
