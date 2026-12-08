import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { getDataRepositories } from "@/lib/data-repositories";
import { assertAgentWriteAllowed } from "@/lib/server/agent-write-authorization";
import type { JDRow } from "@/lib/server-data-types";

export interface SaveJdInput {
  jdText: string;
  company?: string;
  role?: string;
  sourceUrl?: string;
  sourceType?: string;
}

export interface SaveJdResult {
  jdId: number;
  created: boolean;
  readBackVerified: true;
  company: string;
  role: string;
  bodyLength: number;
}

export class SaveJdInputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "SaveJdInputError";
  }
}

/** Saves one JD body without creating an evaluation report. */
export async function saveJdForUser(principal: ExecutionPrincipal, input: SaveJdInput): Promise<SaveJdResult> {
  const body = String(input.jdText || "").trim();
  if (body.length < 50) throw new SaveJdInputError("JD 正文太短，请提供至少 50 字的完整职位描述");
  if (body.length > 200_000) throw new SaveJdInputError("JD 正文过长，请提供 20 万字符以内的内容");

  await assertAgentWriteAllowed("report", "jd", principal.userId);
  const repositories = getDataRepositories();
  const header = extractJdHeader(body);
  const row: JDRow = {
    company: clean(input.company) || header.company,
    role: clean(input.role) || header.role,
    source_type: clean(input.sourceType) || (clean(input.sourceUrl) ? "url" : "paste"),
    source_url: clean(input.sourceUrl),
    body,
    keywords_json: "[]",
  };

  const reusable = await repositories.jds.findReusable({ source_url: row.source_url, body: row.body }, principal.userId);
  if (reusable?.id) {
    const readBack = await repositories.jds.get(reusable.id, principal.userId);
    verify(readBack, row);
    return result(reusable.id, false, readBack!, body.length);
  }

  const id = await repositories.jds.insert(row, principal.userId);
  const readBack = await repositories.jds.get(id, principal.userId);
  verify(readBack, row);
  return result(id, true, readBack!, body.length);
}

function result(id: number, created: boolean, row: JDRow, bodyLength: number): SaveJdResult {
  return { jdId: id, created, readBackVerified: true, company: row.company, role: row.role, bodyLength };
}

function verify(row: JDRow | undefined, expected: JDRow): void {
  if (!row || row.body !== expected.body || row.source_type !== expected.source_type
    || (row.source_url || "") !== (expected.source_url || "")) {
    throw new Error("JD 保存后读回校验失败");
  }
}

function clean(value: string | undefined): string {
  return String(value || "").trim();
}

/** Pulls company/role out of common JD headers so a paste-only save still has a title. */
export function extractJdHeader(text: string): { company: string; role: string } {
  const newline = new RegExp("[" + String.fromCharCode(10, 13) + "]+");
  const lines = text.split(newline).map((line) => line.trim()).filter(Boolean);
  const first = lines[0] || "";
  const bracket = /^【([^】]{2,40})】/.exec(first);
  const labeledCompany = /(?:公司|企业)(?:名称)?\s*[：:]\s*([^\s，。；]{2,40})/.exec(text);
  const suffixedCompany = /^【?([^\s，。；:：】]{2,30}(?:公司|科技|网络|集团|银行|证券|有限|传媒|信息|数据))/.exec(first);
  const labeledRole = /(?:招聘岗位|岗位名称|职位名称|岗位|职位)\s*[：:]\s*([^\s，。；]{2,40})/.exec(text);
  const recruitedRole = /招聘\s*([^\s，。；：]{2,30})/.exec(text);
  return {
    company: (labeledCompany?.[1] || bracket?.[1] || suffixedCompany?.[1] || "").trim().slice(0, 60),
    role: (labeledRole?.[1] || recruitedRole?.[1] || "").trim().slice(0, 60),
  };
}
