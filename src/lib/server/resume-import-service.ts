import type { ExecutionPrincipal } from "@/lib/agent/runtime/durable-agent-run";
import { loadRegistryText } from "@/lib/agent/knowledge/registry/loader";
import {
  extractResumeDocument,
  type DocumentExtractionDiagnostics,
} from "@/lib/server/document-extraction";
import { getDataRepositories } from "@/lib/data-repositories";
import { llmRetry } from "@/lib/llm-retry";
import {
  buildResumeIntegrityEvidence,
  canonicalResumeSectionsJson,
  chunkResumeText,
  createResumeIntake,
  mergeParsedResumeChunks,
  normalizeResumeSections,
  resumeSectionsToText,
  stableResumeHash,
  type ParsedResumeChunk,
  type ResumeSections,
} from "@/lib/resume/document";
import { getDeepSeekApiKey, DEEPSEEK_API_URL, DEEPSEEK_VISION_MODEL } from "@/lib/deepseek-provider";
import type { CVData } from "@/types";
import { stableContentHash } from "@/lib/agent/verified-action";
import { cvWriteToken } from "@/lib/resume/cv-snapshot";
import { authorizeResumeMaterialWrite, matchesResumeMaterialSourceBinding, type ResumeMaterialWriteAuthorization, type ResumeMaterialSourceBinding } from "@/lib/server/resume-material-authorization";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

export interface ResumeImportOptions {
  signal?: AbortSignal;
  authorization?: ResumeMaterialWriteAuthorization;
}

export interface ResumeTextImportInput {
  text: string;
  source?: string;
  originalImages?: string[];
}

export interface ResumeDocumentImportInput {
  buffer: Buffer;
  filename: string;
  mimeType?: string;
}

export interface ResumeImportResult {
  sections: ResumeSections;
  extraction?: DocumentExtractionDiagnostics;
  integrity: ReturnType<typeof buildResumeIntegrityEvidence>;
  persisted: {
    documentId: string;
    versionId: string;
    status: string;
    cvData: CVData;
    readBackVerified: true;
    reconciled?: boolean;
  };
}

export class ResumeImportInputError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ResumeImportInputError";
    this.status = status;
  }
}

export async function importResumeTextForAgent(
  principal: ExecutionPrincipal,
  input: ResumeTextImportInput,
  options: ResumeImportOptions = {},
): Promise<ResumeImportResult> {
  const rawText = String(input.text || "").trim();
  if (!rawText) throw new ResumeImportInputError("请提供简历文本内容");
  if (rawText.length > 200_000) throw new ResumeImportInputError("简历文本过长，请提供 20 万字符以内的内容");
  const originalImages = Array.isArray(input.originalImages)
    ? input.originalImages.filter((image) => typeof image === "string" && image.startsWith("data:image/")).slice(0, 5)
    : [];
  const verifyAuthorization = () => authorizeResumeMaterialWrite(principal, { toolName: "import_resume", input: { ...input, text: rawText, originalImages } }, options.authorization);
  const sourceBinding = await verifyAuthorization();
  const verificationMode = /image|ocr|screenshot|截图|图片/i.test(String(input.source || ""))
    ? "model_reconstructed" as const
    : "source_text" as const;
  return importParsedResume(principal, {
    rawText,
    sourceType: String(input.source || "paste"),
    filename: originalImages.length ? "agent-chat-resume-images.json" : "",
    mimeType: originalImages.length ? "application/x-resume-image-set+json" : "text/plain",
    originalBase64: originalImages.length ? JSON.stringify(originalImages) : "",
    verificationMode,
    sourceBinding,
  }, options.signal, verifyAuthorization);
}

export async function importResumeDocumentForAgent(
  principal: ExecutionPrincipal,
  input: ResumeDocumentImportInput,
  options: ResumeImportOptions = {},
): Promise<ResumeImportResult> {
  if (options.authorization?.entryPoint !== "cv_page") throw new ResumeImportInputError("文件导入缺少本人简历页面授权", 403);
  if (!input.buffer?.length) throw new ResumeImportInputError("未上传文件");
  if (input.buffer.length > MAX_FILE_SIZE) throw new ResumeImportInputError("文件大小不能超过 10MB");
  const extension = getExtension(input.filename);
  const mimeType = input.mimeType || `application/${extension}`;
  const originalBase64 = input.buffer.toString("base64");
  if (["pdf", "doc", "docx", "txt", "md"].includes(extension)) {
    const extraction = await extractResumeDocument({
      buffer: input.buffer,
      filename: input.filename,
      ext: extension,
    });
    if (!extraction.text.trim()) {
      throw new ResumeImportInputError("未能从文件中提取到可解析的简历文本", 422);
    }
    return importParsedResume(principal, {
      rawText: extraction.text,
      sourceType: "upload",
      filename: input.filename,
      mimeType,
      originalBase64,
      extraction: extraction.diagnostics,
      verificationMode: "source_text",
    }, options.signal);
  }
  if (["png", "jpg", "jpeg", "webp"].includes(extension)) {
    const imageMimeType = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : `image/${extension}`;
    const sections = await parseResumeImage(`data:${imageMimeType};base64,${originalBase64}`, options.signal);
    return importParsedResume(principal, {
      rawText: resumeSectionsToText(sections),
      sourceType: "upload",
      filename: input.filename,
      mimeType: imageMimeType,
      originalBase64,
      verificationMode: "model_reconstructed",
      sections,
    }, options.signal);
  }
  throw new ResumeImportInputError(`不支持的文件格式（${extension}）。支持：pdf / png / jpg / webp / doc / docx / txt / md`);
}

export async function parseResumeTextInChunks(
  rawText: string,
  signal?: AbortSignal,
): Promise<{ sections: ResumeSections; chunks: ParsedResumeChunk[] }> {
  const chunks = chunkResumeText(rawText);
  if (chunks.length === 0) throw new ResumeImportInputError("简历原文为空，无法解析");
  const parsedChunks: ParsedResumeChunk[] = [];
  for (const chunk of chunks) {
    signal?.throwIfAborted();
    parsedChunks.push({ ...chunk, sections: await parseResumeChunk(chunk.text, signal) });
  }
  return { sections: mergeParsedResumeChunks(parsedChunks), chunks: parsedChunks };
}

export async function reconcileResumeTextImportForAgent(
  principal: ExecutionPrincipal,
  input: ResumeTextImportInput,
  options: ResumeImportOptions,
): Promise<ResumeImportResult | null> {
  const rawText = normalizeSourceText(input.text);
  const binding = await authorizeResumeMaterialWrite(principal, { toolName: "import_resume", input }, options.authorization);
  return readImportedResume(principal, rawText, binding, {
    originalBase64: input.originalImages?.length ? JSON.stringify(input.originalImages) : "",
  });
}

async function readImportedResume(
  principal: ExecutionPrincipal,
  rawText: string,
  binding?: ResumeMaterialSourceBinding | null,
  source?: { originalBase64: string },
): Promise<ResumeImportResult | null> {
  const repositories = getDataRepositories();
  const sourceHash = stableResumeHash(rawText);
  for (const document of await repositories.resumeDocuments.list(principal.userId)) {
    if (["proposal", "manual"].includes(document.source_type)) continue;
    const artifact = await repositories.resumeDocuments.getArtifact(document.id, principal.userId);
    if (!artifact || artifact.source_hash !== sourceHash && normalizeSourceText(artifact.raw_text) !== rawText) continue;
    if (source && artifact.original_base64 !== source.originalBase64) continue;
    const [cvRow, chunks] = await Promise.all([
      repositories.cv.get(principal.userId), repositories.resumeDocuments.listChunks(document.id, principal.userId),
    ]);
    const cvData = parseCvData(cvRow?.data_json);
    cvData.writeToken = cvWriteToken(cvData, cvRow?.write_revision);
    const version = cvData.versions[document.version_id];
    const storedBinding = (parseModelJson(artifact.extraction_json) as { sourceBinding?: ResumeMaterialSourceBinding }).sourceBinding;
    if (binding && (storedBinding?.runId !== binding.runId || storedBinding.approvalScopeHash !== binding.approvalScopeHash)) continue;
    const expectedChunks = chunkResumeText(rawText);
    if (artifact.user_id !== principal.userId || document.user_id !== principal.userId
      || artifact.document_id !== document.id || document.source_artifact_id !== artifact.id
      || artifact.source_hash !== sourceHash || normalizeSourceText(artifact.raw_text) !== rawText
      || !version || stableResumeHash(canonicalResumeSectionsJson(version.sections)) !== document.content_hash
      || stableResumeHash(document.sections_json) !== document.content_hash
      || chunks.length !== expectedChunks.length
      || chunks.some((chunk, index) => chunk.user_id !== principal.userId || chunk.document_id !== document.id
        || chunk.chunk_index !== expectedChunks[index].index || chunk.start_offset !== expectedChunks[index].start
        || chunk.end_offset !== expectedChunks[index].end || chunk.content !== expectedChunks[index].text
        || chunk.content_hash !== stableResumeHash(chunk.content))
      || document.status === "active" && cvData.activeVersion !== document.version_id
      || binding && !matchesResumeMaterialSourceBinding(storedBinding, binding)) {
      throw new Error("简历摄取完成后读回校验失败，必须先对账，不能重复写入");
    }
    return { sections: sectionsFromDocument(document.sections_json), integrity: parseIntegrity(document.integrity_json),
      persisted: { documentId: document.id, versionId: document.version_id, status: document.status, cvData, readBackVerified: true, reconciled: true } };
  }
  return null;
}

async function importParsedResume(
  principal: ExecutionPrincipal,
  input: {
    rawText: string;
    sourceType: string;
    filename: string;
    mimeType: string;
    originalBase64: string;
    verificationMode: "source_text" | "model_reconstructed";
    extraction?: DocumentExtractionDiagnostics;
    sections?: ResumeSections;
    sourceBinding?: ResumeMaterialSourceBinding | null;
  },
  signal?: AbortSignal,
  verifyAuthorization?: () => Promise<ResumeMaterialSourceBinding | null>,
): Promise<ResumeImportResult> {
  signal?.throwIfAborted();
  const repositories = getDataRepositories();
  const rawText = normalizeSourceText(input.rawText);
  const existing = await readImportedResume(principal, rawText, input.sourceBinding, input);
  if (existing) return { ...existing, extraction: input.extraction };

  const providedSections = input.sections ? normalizeResumeSections(input.sections) : null;
  const parsed = providedSections
    ? {
        sections: providedSections,
        chunks: chunkResumeText(rawText).map((chunk) => ({ ...chunk, sections: providedSections })),
      }
    : await parseResumeTextInChunks(rawText, signal);
  const integrity = buildResumeIntegrityEvidence(rawText, parsed.sections, parsed.chunks.length, {
    verificationMode: input.verificationMode,
  });
  const cvRow = await repositories.cv.get(principal.userId);
  const originalCv = parseCvData(cvRow?.data_json);
  originalCv.writeToken = cvWriteToken(originalCv, cvRow?.write_revision);
  const intake = createResumeIntake({
    userId: principal.userId,
    existingCvData: originalCv,
    reservedVersionIds: (await repositories.resumeDocuments.list(principal.userId)).map((document) => document.version_id),
    sections: parsed.sections,
    rawText,
    sourceType: input.sourceType,
    filename: input.filename,
    mimeType: input.mimeType,
    originalBase64: input.originalBase64,
    extraction: { ...input.extraction, ...(input.sourceBinding ? { sourceBinding: input.sourceBinding } : {}),
      ...(input.originalBase64 ? { originalPayloadHash: stableResumeHash(input.originalBase64) } : {}) },
    chunks: parsed.chunks,
    integrity,
  });
  const shouldActivate = intake.activate;
  if (shouldActivate) {
    intake.activate = false;
    intake.document.status = "pending";
    intake.document.activated_at = null;
    intake.cvData.activeVersion = originalCv.activeVersion;
  }
  signal?.throwIfAborted();
  await verifyAuthorization?.();
  const document = await repositories.resumeDocuments.createIntake(intake, principal.userId);
  const [documentReadBack, artifactReadBack, chunkReadBack, cvReadBack] = await Promise.all([
    repositories.resumeDocuments.get(document.id, principal.userId),
    repositories.resumeDocuments.getArtifact(document.id, principal.userId),
    repositories.resumeDocuments.listChunks(document.id, principal.userId),
    repositories.cv.get(principal.userId),
  ]);
  const cvData = parseCvData(cvReadBack?.data_json);
  cvData.writeToken = cvWriteToken(cvData, cvReadBack?.write_revision);
  if (
    !documentReadBack
    || artifactReadBack?.source_hash !== integrity.sourceHash
    || chunkReadBack.length !== parsed.chunks.length
    || !cvData.versions[document.version_id]
    || documentReadBack.content_hash !== document.content_hash
  ) {
    throw new Error("简历摄取完成后读回校验失败");
  }
  let verifiedData = await readImportedResume(principal, rawText, input.sourceBinding, input);
  if (!verifiedData) throw new Error("简历摄取完成后缺少可核验产物");
  if (shouldActivate) {
    signal?.throwIfAborted();
    await verifyAuthorization?.();
    await repositories.cv.upsertIfCurrent(principal.userId, { ...intake.cvData, activeVersion: document.version_id }, {
      activeVersion: originalCv.activeVersion,
      baseHash: stableContentHash(originalCv.versions[originalCv.activeVersion] || null),
      writeToken: document.writeToken,
    });
    verifiedData = await readImportedResume(principal, rawText, input.sourceBinding, input);
    if (!verifiedData || verifiedData.persisted.status !== "active") throw new Error("简历激活后读回校验失败");
  }
  return {
    sections: parsed.sections,
    extraction: input.extraction,
    integrity,
    persisted: {
      documentId: document.id,
      versionId: document.version_id,
      status: verifiedData.persisted.status,
      cvData: verifiedData.persisted.cvData,
      readBackVerified: true,
    },
  };
}

async function parseResumeChunk(text: string, signal?: AbortSignal): Promise<ResumeSections> {
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) throw new Error("未配置 DEEPSEEK_API_KEY");
  const response = await llmRetry("https://api.deepseek.com/chat/completions", apiKey, {
    model: "deepseek-flash",
    messages: [
      {
        role: "system",
        content: loadRegistryText("prompt.resume-section-split"),
      },
      { role: "user", content: text },
    ],
    temperature: 0,
    max_tokens: 16000,
    response_format: { type: "json_object" },
    retries: 2,
    fallbackModel: "deepseek-flash",
    signal,
    timeout: 120_000,
  });
  const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const parsed = parseModelJson(payload.choices?.[0]?.message?.content || "{}");
  return parseModelResumeSections(parsed);
}

async function parseResumeImage(dataUri: string, signal?: AbortSignal): Promise<ResumeSections> {
  const apiKey = getDeepSeekApiKey();
  if (!apiKey) throw new Error("未配置 DEEPSEEK_API_KEY");
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error("DeepSeek 视觉识别超时")), 30_000);
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: DEEPSEEK_VISION_MODEL,
        messages: [{
          role: "user",
          content: [
            { type: "image_url", image_url: { url: dataUri } },
            { type: "text", text: "阅读这份简历图片，按 personal、summary、experience、projects、skills、education 原样归类。personal完整保留可见的姓名、电话、邮箱和所在地；所有关键实体、日期和数字原样保留。缺失字段返回空字符串，只输出 JSON。" },
          ],
        }],
        max_tokens: 8000,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`DeepSeek 视觉识别失败: ${response.status}`);
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = parseModelJson(payload.choices?.[0]?.message?.content || "{}");
    return parseModelResumeSections(parsed);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abort);
  }
}

export function parseModelResumeSections(parsed: Record<string, unknown>): ResumeSections {
  const work = splitModelExperience(parsed.experience ?? parsed.work_experience);
  const personal = [formatField(parsed.personal ?? parsed.personal_info), formatField(parsed.summary)];
  for (const key of ["name", "full_name", "姓名", "phone", "phone_number", "email", "location"]) {
    const value = formatField(parsed[key]);
    if (value && !personal.some((text) => text.includes(value))) personal.push(value);
  }
  return normalizeResumeSections({
    summary: personal.filter(Boolean).join("\n\n"),
    experience: work.experience,
    projects: [formatField(parsed.projects ?? parsed.project_experience), work.projects].filter(Boolean).join("\n\n"),
    skills: formatField(parsed.skills),
    education: formatField(parsed.education),
  });
}

function splitModelExperience(value: unknown): { experience: string; projects: string } {
  if (Array.isArray(value)) {
    const items = value.map(splitModelExperience);
    return {
      experience: items.map((item) => item.experience).filter(Boolean).join("\n\n"),
      projects: items.map((item) => item.projects).filter(Boolean).join("\n\n"),
    };
  }
  if (!value || typeof value !== "object") return { experience: formatField(value), projects: "" };
  const fields = Object.entries(value as Record<string, unknown>);
  if (fields.some(([key]) => /^(?:project_name|projectName|项目名称)$/.test(key))) {
    return { experience: "", projects: formatField(value) };
  }
  const experience: string[] = [];
  const projects: string[] = [];
  for (const [key, field] of fields) {
    if (/^(?:projects?|project_experience|projectExperience|项目经历|项目经验)$/.test(key)) {
      projects.push(formatField(field));
    } else if (/^(?:experience|work_experience|workExperience|工作经历)$/.test(key)) {
      const nested = splitModelExperience(field);
      experience.push(nested.experience);
      projects.push(nested.projects);
    } else {
      experience.push(formatField(field));
    }
  }
  return { experience: experience.filter(Boolean).join("\n"), projects: projects.filter(Boolean).join("\n\n") };
}

function formatField(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(formatField).filter(Boolean).join("\n\n");
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).map(formatField).filter(Boolean).join("\n");
  }
  return value == null ? "" : String(value);
}

function parseModelJson(value: string): Record<string, unknown> {
  const normalized = value.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return parseObject(JSON.parse(normalized)); } catch {
    const match = normalized.match(/\{[\s\S]*\}/);
    if (!match) return {};
    try { return parseObject(JSON.parse(match[0])); } catch { return {}; }
  }
}

function parseCvData(value: unknown): CVData {
  const parsed = parseObject(value);
  const versions = parseObject(parsed.versions) as CVData["versions"];
  return { ...parsed, activeVersion: String(parsed.activeVersion || ""), versions };
}

function sectionsFromDocument(value: unknown): ResumeSections {
  const result: Partial<ResumeSections> = {};
  for (const item of parseArray(value)) {
    const section = parseObject(item);
    const id = String(section.id || "") as keyof ResumeSections;
    if (id in normalizeResumeSections({})) result[id] = String(section.content || "");
  }
  return normalizeResumeSections(result);
}

function parseIntegrity(value: unknown): ReturnType<typeof buildResumeIntegrityEvidence> {
  return parseObject(value) as unknown as ReturnType<typeof buildResumeIntegrityEvidence>;
}

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

function parseArray(value: unknown): unknown[] {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function getExtension(filename: string): string {
  return filename.split(".").pop()?.toLowerCase() || "";
}

function normalizeSourceText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
