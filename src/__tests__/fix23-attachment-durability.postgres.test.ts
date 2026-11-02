import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { DurableAgentRunService } from "@/lib/agent/runtime/durable-agent-run";
import { PostgresAgentRunStore } from "@/lib/agent/runtime/postgres-agent-run-store";
import { DurableOrchestratorExecutionEngine } from "@/lib/agent/runtime/durable-orchestrator-engine";
import { PostgresRunContextSource } from "@/lib/agent/runtime/postgres-run-context-source";
import { AgentWorker } from "@/lib/agent/runtime/agent-worker";
import { createAgentTaskContract } from "@/lib/agent/task-contract";
import { loadExecutionConversation } from "@/lib/agent/runtime/execution-session-service";

let fixture: PostgresFixture;
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: "fix23-attachments", role: "member" }), verifyTokenVersion: async () => undefined }));
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('fix23-attachments','fix23-attachments','synthetic','Owner','active')");
});
afterAll(async () => { await fixture?.close(); });
it.each(["image-only", "corrupt-pdf"])("persists the %s intake and original source across a fresh Worker without touching the CV", async (kind) => {
  const principal = { userId: "fix23-attachments" };
  const repositories = (await import("@/lib/data-repositories")).getDataRepositories();
  const conversationId = await repositories.sessions.create({ title: kind, messages: [] }, principal.userId);
  const image = kind === "corrupt-pdf" ? "data:application/pdf;base64,bm90LWEtcGRm" : "data:image/png;base64,aW1hZ2U=";
  const runtime = new DurableAgentRunService(new PostgresAgentRunStore());
  vi.stubEnv("AGENT_RUNTIME_MODE", "worker_all");
  const { POST } = await import("@/app/api/agent/runs/route");
  const response = await POST(new Request("http://localhost/api/agent/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    requestId: crypto.randomUUID(), conversationId, input: { content: "", images: [image] },
  }) }));
  expect(response.status).toBe(201);
  const created = (await response.json()).data;
  const inspectImages = vi.fn(async () => {
    if (kind === "corrupt-pdf") throw new Error("PDF 内容损坏，无法提取正文");
    return { documentType: "jd" as const, confidence: 0.99, extractedText: "本人上传的招聘JD，岗位职责与任职要求，包含完整的岗位背景与技能信息。", quality: "clear" as const };
  });
  const orchestrate = vi.fn(async function* () { yield { type: "text", content: "不得伪造已完成的材料分析" }; });
  const worker = new AgentWorker({
    runtime, workerId: "fix23-first-" + kind,
    engine: new DurableOrchestratorExecutionEngine({ runtime, contextSource: new PostgresRunContextSource(), inspectImages, orchestrate }),
  });
  const result = await worker.runOnce();
  expect(result?.status).toBe("waiting_user");
  expect(orchestrate).not.toHaveBeenCalled();
  const restarted = new DurableAgentRunService(new PostgresAgentRunStore());
  const checkpoint = await restarted.getLatestCheckpoint(principal, created.run.id);
  const material = checkpoint?.context.attachmentMaterial as { id: string; sourceHash: string };
  expect(material.sourceHash).toBe(createHash("sha256").update(image).digest("hex"));
  expect(material.id).toContain(created.run.id);
  const transcript = await loadExecutionConversation(principal, conversationId);
  expect(transcript.filter((message: { role: string }) => message.role === "user")).toHaveLength(1);
  const userMessage = transcript.find((message) => message.role === "user");
  expect(userMessage?.images).toEqual([image]);
  const intake = transcript.filter((message) => message.toolName === "recognize_document_image");
  expect(intake).toHaveLength(1);
  const intakeResult = intake[0]?.toolResult as { sourceHash?: string; uiPayload?: { status?: string } } | undefined;
  expect(intakeResult?.sourceHash).toBe(material.sourceHash);
  expect(intakeResult?.uiPayload?.status).toBe(kind === "corrupt-pdf" ? "failed" : "done");
  expect(await restarted.getRun(principal, created.run.id)).toMatchObject({ status: "waiting_user", conversationId });
  expect(Number((await fixture.database.query("SELECT count(*) FROM cv_data")).rows[0].count)).toBe(0);
  expect(Number((await fixture.database.query("SELECT count(*) FROM reference_resumes")).rows[0].count)).toBe(0);
});
