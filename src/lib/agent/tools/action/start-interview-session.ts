import { startInterviewSessionForAgent } from "@/lib/server/interview-analysis-service";
import { getDataRepositories } from "@/lib/data-repositories";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../types";

async function loadApplicationMaterials(userId: string, applicationId: number) {
  const app = await getDataRepositories().applications.get(applicationId, userId);
  if (!app) throw new Error(`申请 ${applicationId} 不存在或不属于当前用户`);
  const metadata = (typeof app.metadata_json === "string" ? JSON.parse(app.metadata_json) : app.metadata_json || {}) as {
    cv?: { version?: string };
  };
  const cvVersion = String(metadata.cv?.version || "");
  const cvRow = await getDataRepositories().cv.get(userId);
  const cvData = (typeof cvRow?.data_json === "string" ? JSON.parse(cvRow.data_json) : cvRow?.data_json || {}) as {
    versions?: Record<string, { sections?: Array<{ id?: string; title?: string; content?: string }> }>;
  };
  const sections = cvVersion ? cvData.versions?.[cvVersion]?.sections || [] : [];
  const cvText = sections
    .filter((section) => String(section.content || "").trim())
    .map((section) => `${section.title || section.id || ""}：${section.content}`)
    .join("\n");
  const jd = app.jd_id ? await getDataRepositories().jds.get(Number(app.jd_id), userId) : undefined;
  return {
    company: String(app.company || ""),
    role: String(app.role || ""),
    jdText: String(jd?.body || ""),
    cvText,
  };
}

async function handler(
  params: Record<string, unknown>,
  context?: ToolExecutionContext,
): Promise<ToolResult> {
  let { company, role } = params as { company?: string; role?: string };
  let jdText = typeof params.jdText === "string" ? params.jdText : undefined;
  let cvText = typeof params.cvText === "string" ? params.cvText : undefined;
  const applicationId = Number(params.applicationId);
  if (context && Number.isFinite(applicationId) && applicationId > 0) {
    const materials = await loadApplicationMaterials(context.principal.userId, applicationId);
    company = materials.company;
    role = materials.role;
    jdText = materials.jdText;
    cvText = materials.cvText;
  }
  if (!company || !role) {
    return { success: false, data: null, error: "请提供公司和岗位" };
  }

  if (context) {
    try {
      const result = await startInterviewSessionForAgent(context.principal, {
        company,
        role,
        difficulty: typeof params.difficulty === "string" ? params.difficulty : undefined,
        focus: typeof params.focus === "string" ? params.focus : undefined,
        requestKey: context.requestId || `${context.runId}:start_interview_session`,
        conversationId: context.conversationId ?? undefined,
        jdText,
        cvText,
      }, { signal: context.signal });
      return { success: true, data: result, errorCategory: "ok", rawData: result };
    } catch (error) {
      return {
        success: false,
        data: null,
        error: error instanceof Error ? error.message : "启动失败",
        errorCategory: "transient",
        recoverable: true,
        rawData: { dispatchState: "unknown" },
      };
    }
  }

  const res = await fetch("/api/agent/coach/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ company, role }),
  });

  if (!res.ok) {
    return { success: false, data: null, error: `启动失败: ${res.status}` };
  }
  const json = await res.json();
  if (!json.success) return { success: false, data: null, error: json.error || "启动失败" };

  return { success: true, data: json.data };
}

function formatResult(result: ToolResult): string {
  if (!result.success) return `面试启动失败: ${result.error}`;
  const d = result.data as { sessionId: string; phase: string; question: string };
  return `🎯 面试已开始\n**会话ID:** ${d.sessionId}\n**环节:** ${d.phase}\n\n**第一题:** ${d.question}\n\n请用户直接回答。回答后输入"继续面试 {sessionId} {回答}"来进入下一题。`;
}

export const startInterviewSession: ToolDefinition = {
  name: "start_interview_session",
  description: "启动模拟面试会话。当用户说'模拟面试''练习面试''面试一下'时调用此工具。需要提供公司名和目标岗位。",
  parameters: {
    company: { type: "string", required: true, description: "目标公司，如'字节跳动'" },
    role: { type: "string", required: true, description: "目标岗位，如'AI产品经理'" },
    applicationId: { type: "number", required: false, description: "已登记申请 ID；提供时服务端按该申请 metadata 读取冻结的 CV 版本与关联 JD，避免使用当前可变简历" },
    difficulty: { type: "string", required: false, description: "难度: junior/mid/senior/staff，默认 mid" },
    focus: { type: "string", required: false, description: "聚焦: technical/behavioral/case/all。用户要求先问行为题必须传behavioral，先问技术题传technical；all默认从自我介绍开始。" },
    jdText: { type: "string", required: false, description: "本场绑定的 JD 正文" },
    cvText: { type: "string", required: false, description: "本场绑定的简历正文" },
  },
  category: "action",
  handler,
  formatResult,
};
