import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import { getDatabaseDriver, isPostgresConfigured, withPostgresClient } from "@/lib/postgres";
import type { AppRow, JDRow, ReportRow } from "@/lib/server-data-types";
import {
  indexMemorySourceBestEffort,
} from "@/lib/memory/postgres-memory";
import { admitMemory } from "@/lib/memory/admission";
import { isFivePointScore } from "@/lib/score-scale";
import { reportDetailUrl } from "@/lib/report-links";
import { AgentWriteAuthorizationError, assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";
import { companyNameKey } from "@/lib/company-name-key";

type JsonLike = string | number | boolean | null | undefined | JsonLike[] | { [key: string]: JsonLike };

export interface PersistJDEvaluationInput {
  company: string;
  role: string;
  overallScore: number;
  date?: string;
  archetype?: string;
  legitimacy?: string;
  blocks?: unknown;
  keywords?: unknown;
  /** Spec 30 / WP5：D 板块薪资数据来源标注。 */
  salaryDataSource?: string;
  jdText?: string;
  forceReportNum?: number;
}

export interface PersistJDEvaluationResult {
  reportNum: number;
  jdId: number | null;
  reportReadBackVerified: boolean;
  jdReadBackVerified: boolean;
}

interface NormalizedPersistenceInput {
  userId: string;
  company: string;
  role: string;
  score: number;
  today: string;
  archetype: string;
  legitimacy: string;
  blocksJson: string;
  keywordsJson: string;
  /** Spec 30 / WP5：D 板块薪资数据来源标注（带来源的评估 → sourced_jd_follow_through 指标数据源）。 */
  salaryDataSource?: string;
  jdText?: string;
  sourceHash: string;
  forceReportNum?: number;
}

export class PersistJDEvaluationVerificationError extends Error {
  constructor(
    message: string,
    public readonly details: Partial<PersistJDEvaluationResult> = {},
  ) {
    super(message);
    this.name = "PersistJDEvaluationVerificationError";
  }
}

export async function persistJDEvaluation(
  principal: ExecutionPrincipal,
  input: PersistJDEvaluationInput,
): Promise<PersistJDEvaluationResult> {
  await assertAgentWriteAllowed("application", "application", principal.userId);
  await assertAgentWriteAllowed("report", "report", principal.userId);
  if (input.jdText?.trim().length && input.jdText.trim().length >= 50) await assertAgentWriteAllowed("report", "jd", principal.userId);
  if (!input.company.trim() || !input.role.trim()) throw new Error("缺少公司或岗位信息");
  if (!isFivePointScore(input.overallScore)) throw new Error("JD 评分必须在 0–5 分之间");
  const normalized: NormalizedPersistenceInput = {
    userId: principal.userId,
    company: input.company.trim(),
    role: input.role.trim(),
    score: input.overallScore,
    today: input.date || new Date().toISOString().slice(0, 10),
    archetype: input.archetype || "",
    legitimacy: input.legitimacy || "",
    blocksJson: canonicalJson(input.blocks, {}),
    keywordsJson: canonicalJson(input.keywords, []),
    salaryDataSource: input.salaryDataSource,
    jdText: input.jdText,
    sourceHash: hashSource(input.jdText),
    forceReportNum: input.forceReportNum,
  };
  const result = await (getDatabaseDriver() === "postgres"
    ? persistPostgres(normalized)
    : persistRepository(normalized));
  await recordEvaluationMemoryBestEffort(normalized, result);
  return result;
}

async function recordEvaluationMemoryBestEffort(
  input: NormalizedPersistenceInput,
  result: PersistJDEvaluationResult,
): Promise<void> {
  if (getDatabaseDriver() !== "postgres" || !isPostgresConfigured()) return;
  try {
    try {
      await assertAgentWriteAllowed("memory_candidate", "memory", input.userId);
    } catch (error) {
      if (error instanceof AgentWriteAuthorizationError) return;
      throw error;
    }
    if (input.jdText && input.jdText.trim().length >= 50) {
      await indexMemorySourceBestEffort({
        userId: input.userId,
        sourceType: "jd",
        sourceId: result.jdId || result.reportNum,
        title: `${input.company} ${input.role}`,
        text: input.jdText,
        metadata: { reportNum: result.reportNum, company: input.company, role: input.role, source: "jd-evaluation-persistence" },
      });
    }
    const reportText = [
      `${input.company} ${input.role}`,
      `overallScore=${input.score}`,
      input.blocksJson,
    ].filter(Boolean).join("\n");
    await indexMemorySourceBestEffort({
      userId: input.userId,
      sourceType: "jd_report",
      sourceId: result.reportNum,
      title: `${input.company} ${input.role} report ${result.reportNum}`,
      text: reportText,
      metadata: { reportNum: result.reportNum, company: input.company, role: input.role, source: "jd-evaluation-persistence" },
    });
    await admitMemory({
      userId: input.userId,
      agentId: "evaluate",
      kind: "verified_task",
      sourceType: "jd_report",
      sourceId: String(result.reportNum),
      fact: {
        partition: "evaluation",
        subject: input.company || "unknown-company",
        predicate: "jd_evaluation_observation",
        object: { role: input.role, score: input.score, reportNum: result.reportNum },
        canonicalText: `${input.company} ${input.role} JD 评估完成，得分 ${input.score}/5，报告 #${result.reportNum}。`,
        confidence: 0.9,
        importance: input.score < 2.5 ? 0.75 : 0.55,
      },
      evidence: {
        quote: reportText.slice(0, 800),
        artifactId: `jd-report-${result.reportNum}`,
        resultEvidence: `report #${result.reportNum} read-back verified`,
        verifiedReadBack: result.reportReadBackVerified === true,
      },
    });
  } catch (error) {
    console.warn("[jd-evaluation-persistence] memory index/writeback failed:", error);
  }
}

async function persistRepository(input: NormalizedPersistenceInput): Promise<PersistJDEvaluationResult> {
  const repositories = getDataRepositories();
  const [applications, reports] = await Promise.all([
    repositories.applications.list({}, input.userId),
    repositories.reports.list(input.userId),
  ]);
  const applicationNum = applications.reduce((max, row) => Math.max(max, Number(row.num || 0)), 0) + 1;
  const duplicateReport = input.sourceHash
    ? reports
        .filter((row) => (row.source_hash || "") === input.sourceHash)
        .sort((left, right) => String(right.created_at || "").localeCompare(String(left.created_at || "")))[0]
    : undefined;
  const maxReportNum = reports.reduce((max, row) => Math.max(max, Number(row.report_num || 0)), 0);
  const reportNum = duplicateReport && isRecentDuplicate(duplicateReport.created_at)
    ? Number(duplicateReport.report_num)
    : input.forceReportNum && input.forceReportNum > 0 ? input.forceReportNum : maxReportNum + 1;
  const rows = buildRows(input, applicationNum, reportNum);

  await repositories.applications.upsert(rows.application, input.userId);
  await repositories.reports.upsert(rows.report, input.userId);
  const reportReadBack = await repositories.reports.get(reportNum, input.userId);
  assertReportReadBack(reportReadBack, rows.report, reportNum);

  let jdId: number | null = null;
  if (rows.jd) {
    jdId = await repositories.jds.insert(rows.jd, input.userId);
    const jdReadBack = await repositories.jds.get(jdId, input.userId);
    assertJdReadBack(jdReadBack, rows.jd, reportNum, jdId);
    const savedApplication = (await repositories.applications.list({ company: rows.application.company, role: rows.application.role, exactIdentity: true }, input.userId))[0];
    if (savedApplication?.id) await repositories.applications.updateJdId(Number(savedApplication.id), jdId, input.userId);
  }
  return {
    reportNum,
    jdId,
    reportReadBackVerified: true,
    jdReadBackVerified: true,
  };
}

async function persistPostgres(input: NormalizedPersistenceInput): Promise<PersistJDEvaluationResult> {
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const result = await persistPostgresTransaction(client, input);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

async function persistPostgresTransaction(
  client: PoolClient,
  input: NormalizedPersistenceInput,
): Promise<PersistJDEvaluationResult> {
  await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
  const applicationMax = await client.query(
    "SELECT COALESCE(MAX(num), 0) AS max FROM applications WHERE user_id = $1",
    [input.userId],
  );
  const applicationNum = Number(applicationMax.rows[0]?.max || 0) + 1;
  const duplicateReport = input.sourceHash
    ? (await client.query(
        "SELECT * FROM reports WHERE source_hash = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1",
        [input.sourceHash, input.userId],
      )).rows[0] as ReportRow | undefined
    : undefined;
  const reportMax = await client.query(
    "SELECT COALESCE(MAX(report_num), 0) AS max FROM reports WHERE user_id = $1",
    [input.userId],
  );
  const reportNum = duplicateReport && isRecentDuplicate(duplicateReport.created_at)
    ? Number(duplicateReport.report_num)
    : input.forceReportNum && input.forceReportNum > 0
      ? input.forceReportNum
      : Number(reportMax.rows[0]?.max || 0) + 1;
  const rows = buildRows(input, applicationNum, reportNum);

  // N-35：评估持久化是第二条 application 写路径，必须和 track_application 一样
  // 先按“规范化公司名 + 岗位”认领已有记录；否则“星澜网络科技”/“星澜网络科技有限公司”
  // 会各建一条。多条近似时不静默择一，只保存报告，不新增投递。
  const companyKey = companyNameKey(rows.application.company);
  let linkedApplicationId: number | null = null;
  const similarApplications = ((await client.query(
    "SELECT id, company FROM applications WHERE user_id = $1 AND lower(role) = lower($2) LIMIT 5",
    [input.userId, rows.application.role],
  )).rows as Array<{ id: number; company: string }>).filter((row) => companyNameKey(row.company) === companyKey);
  if (similarApplications.length > 1) {
    console.warn("[jd-evaluation-persistence] 多个近似投递记录，跳过自动建档", { company: input.company, role: input.role });
  } else if (similarApplications.length === 1) {
    // 已有投递（可能已进入面试/Offer）：只保存报告，不回写/不改状态。
    linkedApplicationId = Number(similarApplications[0].id);
  } else {
    const inserted = await client.query(`
    INSERT INTO applications (user_id, num, date, company, role, score, status, pdf_generated, report_path, notes, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
    ON CONFLICT (user_id, company, role) DO UPDATE SET
      score=EXCLUDED.score, status=applications.status, report_path=EXCLUDED.report_path,
      notes=COALESCE(NULLIF(EXCLUDED.notes,''),applications.notes), updated_at=now()
    RETURNING id
  `, [
    input.userId,
    rows.application.num,
    rows.application.date,
    rows.application.company,
    rows.application.role,
    rows.application.score,
    rows.application.status,
    rows.application.pdf_generated,
    rows.application.report_path,
    rows.application.notes,
    ]);
    linkedApplicationId = inserted.rows[0]?.id ? Number(inserted.rows[0].id) : null;
  }
  await client.query(`
    INSERT INTO reports (user_id, report_num, date, company, role, archetype, overall_score, legitimacy, blocks_json, keywords_json, source_hash, salary_data_source)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12)
    ON CONFLICT (user_id, report_num) DO UPDATE SET
      date=EXCLUDED.date, company=EXCLUDED.company, role=EXCLUDED.role, archetype=EXCLUDED.archetype,
      overall_score=EXCLUDED.overall_score, legitimacy=EXCLUDED.legitimacy,
      blocks_json=EXCLUDED.blocks_json, keywords_json=EXCLUDED.keywords_json,
      source_hash=EXCLUDED.source_hash, salary_data_source=EXCLUDED.salary_data_source
  `, [
    input.userId,
    rows.report.report_num,
    rows.report.date,
    rows.report.company,
    rows.report.role,
    rows.report.archetype,
    rows.report.overall_score,
    rows.report.legitimacy,
    rows.report.blocks_json,
    rows.report.keywords_json,
    rows.report.source_hash || "",
    input.salaryDataSource ?? null,
  ]);
  const reportReadBack = (await client.query(
    "SELECT * FROM reports WHERE report_num = $1 AND user_id = $2",
    [reportNum, input.userId],
  )).rows[0] as ReportRow | undefined;
  assertReportReadBack(reportReadBack, rows.report, reportNum, true);

  let jdId: number | null = null;
  if (rows.jd) {
    const existingJd = await client.query(
      `SELECT id FROM jds
       WHERE user_id = $1 AND company = $2 AND role = $3 AND body = $4 AND report_id IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [input.userId, rows.jd.company, rows.jd.role, rows.jd.body],
    );
    // N-27：save_jd 与评估对同一段 JD 的正文可能有几字差异（头部/空白），
    // 精确 body 匹配不到就再按公司+岗位找“未关联报告且正文互相包含”的唯一候选，
    // 复用而不是新建第二条同名 JD。
    const fuzzyCandidate = !existingJd.rows[0]?.id ? (await client.query(
      `SELECT id, body FROM jds
       WHERE user_id = $1 AND company = $2 AND role = $3 AND report_id IS NULL
       ORDER BY created_at DESC LIMIT 5`,
      [input.userId, rows.jd.company, rows.jd.role],
    )).rows.filter((row: { body?: string }) => bodiesLikelyEqual(String(row.body || ""), rows.jd!.body)) : [];
    const reusableJdId = existingJd.rows[0]?.id || (fuzzyCandidate.length === 1 ? fuzzyCandidate[0].id : undefined);
    if (reusableJdId) {
      jdId = Number(reusableJdId);
      // N-32：模糊复用（body 只差几个字/空白）时如果只回填 report_id，读回仍按
      // 本次评估正文逐字比对，会立即判“JD 持久化后读回校验失败”并回滚。
      // 复用同一条 JD 时把正文同步成本次评估使用的文本，保证报告与 JD 可互相对上。
      await client.query(
        `UPDATE jds SET report_id = $1, keywords_json = $2::jsonb, body = $3 WHERE id = $4 AND user_id = $5`,
        [rows.jd.report_id ?? null, rows.jd.keywords_json, rows.jd.body, jdId, input.userId],
      );
    } else {
      const inserted = await client.query(`
        INSERT INTO jds (user_id, company, role, source_type, source_url, body, keywords_json, report_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
        RETURNING id
      `, [
        input.userId,
        rows.jd.company,
        rows.jd.role,
        rows.jd.source_type,
        rows.jd.source_url || "",
        rows.jd.body,
        rows.jd.keywords_json,
        rows.jd.report_id ?? null,
      ]);
      jdId = Number(inserted.rows[0]?.id);
    }
    const jdReadBack = (await client.query(
      "SELECT * FROM jds WHERE id = $1 AND user_id = $2",
      [jdId, input.userId],
    )).rows[0] as JDRow | undefined;
    assertJdReadBack(jdReadBack, rows.jd, reportNum, jdId, true);
  }
  if (linkedApplicationId && jdId) {
    // 评估持久化创建/复用了 application，但旧实现从不回填 jd_id；
    // 这会让投递详情无法联动 JD 正文。只在空值时回填，不覆盖用户已有绑定。
    await client.query(
      "UPDATE applications SET jd_id=$1, updated_at=now() WHERE user_id=$2 AND id=$3 AND jd_id IS NULL",
      [jdId, input.userId, linkedApplicationId],
    );
  }
  return {
    reportNum,
    jdId,
    reportReadBackVerified: true,
    jdReadBackVerified: true,
  };
}

function buildRows(
  input: NormalizedPersistenceInput,
  applicationNum: number,
  reportNum: number,
): { application: AppRow; report: ReportRow; jd: JDRow | null } {
  return {
    application: {
      num: applicationNum,
      company: input.company,
      role: input.role,
      score: input.score,
      status: "evaluated",
      date: input.today,
      pdf_generated: 0,
      report_path: reportDetailUrl(reportNum),
      notes: "",
    },
    report: {
      report_num: reportNum,
      date: input.today,
      company: input.company,
      role: input.role,
      archetype: input.archetype,
      overall_score: input.score,
      legitimacy: input.legitimacy,
      blocks_json: input.blocksJson,
      keywords_json: input.keywordsJson,
      source_hash: input.sourceHash,
    },
    jd: input.jdText && input.jdText.trim().length >= 50
      ? {
          company: input.company,
          role: input.role,
          source_type: "agent",
          source_url: "",
          body: input.jdText,
          keywords_json: input.keywordsJson,
          report_id: reportNum,
        }
      : null,
  };
}

function assertReportReadBack(
  row: ReportRow | undefined,
  expected: ReportRow,
  reportNum: number,
  rolledBack = false,
): void {
  const matches = row
    && Number(row.report_num) === Number(expected.report_num)
    && row.date === expected.date
    && row.company === expected.company
    && row.role === expected.role
    && (row.archetype || "") === (expected.archetype || "")
    && Number(row.overall_score || 0) === Number(expected.overall_score || 0)
    && (row.legitimacy || "") === (expected.legitimacy || "")
    && canonicalJson(row.blocks_json, {}) === canonicalJson(expected.blocks_json, {})
    && canonicalJson(row.keywords_json, []) === canonicalJson(expected.keywords_json, [])
    && (row.source_hash || "") === (expected.source_hash || "");
  if (!matches) {
    throw new PersistJDEvaluationVerificationError(
      `评估报告持久化后读回校验失败${rolledBack ? "，已回滚本次写入" : ""}`,
      { reportNum, jdId: null, reportReadBackVerified: false, jdReadBackVerified: false },
    );
  }
}

function assertJdReadBack(
  row: JDRow | undefined,
  expected: JDRow,
  reportNum: number,
  jdId: number,
  rolledBack = false,
): void {
  const matches = row
    && row.company === expected.company
    && row.role === expected.role
    && row.body === expected.body
    && canonicalJson(row.keywords_json, []) === canonicalJson(expected.keywords_json, [])
    && Number(row.report_id || 0) === Number(expected.report_id || 0);
  if (!matches) {
    throw new PersistJDEvaluationVerificationError(
      `JD 持久化后读回校验失败${rolledBack ? "，已回滚本次写入" : ""}`,
      { reportNum, jdId, reportReadBackVerified: true, jdReadBackVerified: false },
    );
  }
}

function hashSource(text?: string): string {
  const normalized = (text || "").replace(/\s+/g, " ").trim();
  return normalized.length >= 50
    ? createHash("sha256").update(normalized).digest("hex")
    : "";
}

function isRecentDuplicate(createdAt?: unknown): boolean {
  const raw = createdAt instanceof Date ? createdAt.toISOString() : String(createdAt || "");
  if (!raw) return false;
  const timestamp = new Date(raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`).getTime();
  return Number.isFinite(timestamp) && Date.now() - timestamp < 15 * 60_000;
}

function canonicalJson(value: unknown, fallback: JsonLike): string {
  return JSON.stringify(sortJson(parseJson(value, fallback)));
}

function parseJson(value: unknown, fallback: JsonLike): JsonLike {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as JsonLike;
    } catch {
      return value;
    }
  }
  if (Array.isArray(value) || typeof value === "object" || typeof value === "number" || typeof value === "boolean") {
    return value as JsonLike;
  }
  return fallback;
}

function sortJson(value: JsonLike): JsonLike {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce<Record<string, JsonLike>>((result, key) => {
      result[key] = sortJson((value as Record<string, JsonLike>)[key]);
      return result;
    }, {});
  }
  return value;
}

/** 同一条 JD 在 save_jd 与评估路径上可能只差头部/空白；互相包含视为同一段正文。 */
export function bodiesLikelyEqual(a: string, b: string): boolean {
  const normalize = (value: string) => value
    .replace(/(?:公司|岗位|招聘岗位|职位|工作地点|地点)\s*[:：]/g, "")
    .replace(/\s+/g, "").trim();
  const left = normalize(a);
  const right = normalize(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = shorter === left ? right : left;
  if (shorter.length >= 20 && longer.includes(shorter)) return true;
  // 同一 JD 的措辞可能差一两个字（“熟练 SQL” vs “熟练使用 SQL”），
  // 用小编辑距离判定，而不是要求完全包含。
  const length = Math.max(left.length, right.length);
  if (length < 20) return false;
  return editDistance(left, right) <= Math.max(4, Math.floor(length * 0.08));
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}
