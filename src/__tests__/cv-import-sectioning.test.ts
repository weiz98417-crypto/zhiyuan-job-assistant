import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResumeIntakeInput } from "@/lib/resume/document";
import type { CVData } from "@/types";

describe("CV import sectioning", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock("@/lib/auth");
    vi.doUnmock("@/lib/data-repositories");
  });

  it("keeps nested model project fields out of work experience", async () => {
    const { parseModelResumeSections } = await import("@/lib/server/resume-import-service");
    const sections = parseModelResumeSections({
      experience: [{
        company: "某科技公司",
        role: "AI 产品经理",
        projects: [{ project_name: "智能招聘助手", result: "帮助 100 家企业提效" }],
      }],
      projects: "已有独立项目",
    });

    expect(sections.experience).toContain("某科技公司");
    expect(sections.experience).not.toContain("智能招聘助手");
    expect(sections.projects).toContain("智能招聘助手");
    expect(sections.projects).toContain("已有独立项目");
  });

  it("moves embedded project blocks out of experience when the model returns mixed sections", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    vi.stubEnv("DEEPSEEK_RESUME_PARSE_MODEL", "deepseek-chat");
    let persistedCvData: CVData | undefined;
    let storedIntake: ResumeIntakeInput | undefined;
    vi.doMock("@/lib/auth", () => ({
      getCurrentUser: async () => ({ userId: "import-user", username: "import-user", role: "member", tokenVersion: 0 }),
    }));
    vi.doMock("@/lib/data-repositories", async (importOriginal) => ({
      ...await importOriginal<typeof import("@/lib/data-repositories")>(),
      getDataRepositories: () => ({
        cv: {
          get: async () => persistedCvData ? { data_json: JSON.stringify(persistedCvData) } : undefined,
          upsertIfCurrent: async (_userId: string, data: CVData) => {
            persistedCvData = data;
            if (storedIntake) storedIntake.document.status = "active";
          },
        },
        resumeDocuments: {
          list: async () => storedIntake ? [{ ...storedIntake.document, user_id: "import-user" }] : [],
          createIntake: async (input: ResumeIntakeInput) => {
            storedIntake = input;
            persistedCvData = input.cvData;
            return input.document;
          },
          get: async () => storedIntake?.document,
          getArtifact: async () => storedIntake ? { ...storedIntake.artifact, user_id: "import-user" } : undefined,
          listChunks: async () => storedIntake?.chunks.map(chunk => ({ ...chunk, user_id: "import-user" })) || [],
        },
      }),
    }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            personal: "李文浩 13800000000 liwenhao@example.com",
            summary: "5年AI产品经验，负责求职助手与Agent系统产品。",
            experience: [
              "某科技公司 AI产品经理 2022.03-至今",
              "负责AI求职助手的需求分析、功能规划、跨端协作和上线迭代。",
              "项目经历",
              "纸鸢求职助手项目",
              "项目背景：用户需要把JD评估、简历优化、面试准备集中到同一产品中。",
              "核心工作：设计评分引擎、简历解析、Agent Chat和多页面联动。",
              "项目成果：完成扫描版PDF解析、报告生成和多Agent协作链路。",
            ].join("\n"),
            projects: "",
            skills: "SQL、Prompt Engineering、产品规划、用户研究",
            education: "某大学 本科",
          }),
        },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));

    const request = new Request("http://localhost/api/cv/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "李文浩简历全文" }),
    });

    const { POST } = await import("@/app/api/cv/import/route");
    const response = await POST(request);
    const body = await response.json();

    expect(body.success).toBe(true);
    expect(body.data.sections.experience).toContain("某科技公司 AI产品经理");
    expect(body.data.sections.experience).not.toContain("纸鸢求职助手项目");
    expect(body.data.sections.projects).toContain("项目经历");
    expect(body.data.sections.projects).toContain("纸鸢求职助手项目");
    expect(body.data.sections.projects).toContain("评分引擎");
    expect(body.data.persisted.cvData).toBeTruthy();
  });

  it("rejects unauthenticated intake instead of returning parse-only success", async () => {
    vi.doMock("@/lib/auth", () => ({ getCurrentUser: async () => { throw new Error("Not authenticated"); } }));
    vi.doMock("@/lib/data-repositories", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/data-repositories")>(), getDataRepositories: vi.fn() }));
    const { POST } = await import("@/app/api/cv/import/route");

    const response = await POST(new Request("http://localhost/api/cv/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "完整简历正文" }),
    }));
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.success).toBe(false);
  });

  it("stores Agent Chat image imports as pending with the original image payload", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
    let capturedIntake: ResumeIntakeInput | undefined;
    let persistedCvData: unknown;
    vi.doMock("@/lib/auth", () => ({
      getCurrentUser: async () => ({ userId: "image-import-user", username: "image-user", role: "member", tokenVersion: 0 }),
    }));
    vi.doMock("@/lib/data-repositories", async (importOriginal) => ({
      ...await importOriginal<typeof import("@/lib/data-repositories")>(),
      getDataRepositories: () => ({
        cv: { get: async () => persistedCvData ? { data_json: JSON.stringify(persistedCvData) } : undefined },
        resumeDocuments: {
          list: async () => capturedIntake ? [{ ...capturedIntake.document, user_id: "image-import-user" }] : [],
          createIntake: async (input: ResumeIntakeInput) => {
            capturedIntake = input;
            persistedCvData = input.cvData;
            return input.document as { id: string; version_id: string };
          },
          get: async () => capturedIntake?.document,
          getArtifact: async () => capturedIntake ? { ...capturedIntake.artifact, user_id: "image-import-user" } : undefined,
          listChunks: async () => capturedIntake?.chunks.map(chunk => ({ ...chunk, user_id: "image-import-user" })) || [],
        },
      }),
    }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        personal: "张三 13800138000",
        summary: "AI 产品经理",
        experience: "负责 Agent 产品设计与交付 100%",
        projects: "",
        skills: "Prompt Engineering",
        education: "某大学 本科",
      }) } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const { POST } = await import("@/app/api/cv/import/route");

    const response = await POST(new Request("http://localhost/api/cv/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "张三 13800138000\nAI 产品经理\n负责 Agent 产品设计与交付 100%\nPrompt Engineering\n某大学 本科",
        source: "image_ocr",
        originalImages: ["data:image/png;base64,original-image"],
      }),
    }));
    const body = await response.json();
    const artifact = capturedIntake?.artifact as { original_base64?: string; mime_type?: string };

    expect(response.status).toBe(200);
    expect(body.data.persisted.status).toBe("pending");
    expect(body.data.integrity).toMatchObject({
      status: "needs_review",
      verificationMode: "model_reconstructed",
    });
    expect(artifact.mime_type).toBe("application/x-resume-image-set+json");
    expect(JSON.parse(artifact.original_base64 || "[]")).toEqual(["data:image/png;base64,original-image"]);
  });
});
