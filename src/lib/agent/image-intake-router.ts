import type { ImageDocumentType, ImageIntakeResult } from "@/lib/agent/image-intake";
import {
  detectJdImageGrouping,
  detectJdTruncation,
  differentJdQuestion,
  jdCompletenessQuestion,
  userInsistsIncompleteEvaluation,
  type JdImageGroup,
} from "@/lib/agent/jd-image-completeness";

export type ImageIntakeRoute =
  | "evaluate_jd"
  | "evaluate_offer"
  | "resume_diagnosis"
  | "resume_preview"
  | "describe_image"
  | "clarify_intent"
  | "retry_image";

export interface ImageIntakeRoutingDecision {
  route: ImageIntakeRoute;
  reason: string;
  documentType: ImageDocumentType;
  confidence: number;
  quality?: ImageIntakeResult["quality"];
  matchedIntent: ImageDocumentType | "general" | "unknown";
  clarificationQuestion?: string;
  retryHint?: string;
  /** 截断与多图同岗分析；仅 JD 图片路由填充。 */
  jdAnalysis?: {
    truncated: boolean;
    missingSections: string[];
    sameJd: boolean | null;
    groups: JdImageGroup[];
  };
}

const JD_INTENT_RE = /(?:\bjd\b|job description|职位|岗位|招聘|任职要求|职责|评估.*jd|分析.*jd)/i;
const OFFER_INTENT_RE = /(?:\boffer\b|录用|薪资|待遇|谈判|评估.*offer|分析.*offer)/i;
const RESUME_INTENT_RE = /(?:\bcv\b|\bresume\b|简历|履历|评估.*简历|分析.*简历)/i;
const RESUME_DIAGNOSIS_RE = /(?:评估|分析|诊断|评价|测评|检查|审阅|看看|看下|看一下|建议)/i;
const GENERAL_INTENT_RE = /(?:评估|分析|看看|帮我|识别|处理|解读|判断|提取|总结)/i;

const LOW_CONFIDENCE_THRESHOLD = 0.62;
const CLEAR_CONFIDENCE_THRESHOLD = 0.8;
const CHAT_SURFACE_RE = /(聊天|对话|会话|chat|conversation|message)/i;
const THUMBNAIL_SURFACE_RE = /(缩略|预览|嵌套|小图|右上|太小|读不清|无法识别|无法辨认|thumbnail|preview|embedded|tiny|too small|unreadable)/i;

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim();
}

function hasStructuredData(intake?: ImageIntakeResult | null): boolean {
  return Boolean(intake?.structured && Object.keys(intake.structured).length > 0);
}

function inferTextIntent(text: string): ImageDocumentType | "general" | "unknown" {
  const trimmed = text.trim();
  if (!trimmed) return "unknown";

  const matches: ImageDocumentType[] = [];
  if (JD_INTENT_RE.test(trimmed)) matches.push("jd");
  if (OFFER_INTENT_RE.test(trimmed)) matches.push("offer");
  if (RESUME_INTENT_RE.test(trimmed)) matches.push("resume");

  if (matches.length > 1) return "unknown";
  if (matches[0]) return matches[0];
  if (GENERAL_INTENT_RE.test(trimmed)) return "general";
  return "unknown";
}

function resolveDocumentType(intake?: ImageIntakeResult | null): ImageDocumentType {
  return intake?.documentType && intake.documentType !== "unknown"
    ? intake.documentType
    : "unknown";
}

function shouldRetry(intake?: ImageIntakeResult | null): boolean {
  if (!intake) return true;
  const confidence = intake.confidence ?? 0;
  const quality = intake.quality;
  const extractedText = cleanText(intake.extractedText);
  const weakText = extractedText.length < 24 && !hasStructuredData(intake);
  const unusableQuality = quality === "thumbnail" || quality === "unreadable";
  const lowQuality = quality === "thumbnail" || quality === "blurred" || quality === "unreadable";
  return (
    unusableQuality ||
    confidence > 0 && confidence < LOW_CONFIDENCE_THRESHOLD ||
    confidence > 0 && confidence < CLEAR_CONFIDENCE_THRESHOLD && lowQuality ||
    weakText
  );
}

function hasNestedThumbnailSignal(intake?: ImageIntakeResult | null): boolean {
  if (!intake) return false;
  const text = [
    intake.documentType,
    intake.quality,
    intake.reason,
    intake.extractedText,
    ...(intake.perImage || []).map((item) => `${item.documentType || ""} ${item.reason || ""} ${item.candidate || ""}`),
  ].filter(Boolean).join("\n");
  const hasChatSurface = intake.documentType === "chat_screenshot" || CHAT_SURFACE_RE.test(text);
  const hasThumbnailSurface = intake.quality === "thumbnail" || THUMBNAIL_SURFACE_RE.test(text);
  const unreadableNestedPreview =
    intake.quality === "unreadable" && hasChatSurface && THUMBNAIL_SURFACE_RE.test(text);
  return (hasChatSurface && hasThumbnailSurface) || unreadableNestedPreview;
}

function hasOcrTimeoutSignal(intake?: ImageIntakeResult | null): boolean {
  if (!intake) return false;
  const text = [
    intake.reason,
    ...(intake.errors || []),
    ...(intake.perImage || []).map((item) => item.reason || ""),
  ].filter(Boolean).join("\n");
  return /timeout|timed out|aborted|operation was aborted|超时|ocr_timeout/i.test(text);
}

function timedOutImageIndices(intake?: ImageIntakeResult | null): number[] {
  return (intake?.perImage || [])
    .filter((item) => item.extractedTextLength === 0 && /timeout|timed out|aborted|超时|ocr_timeout/i.test(item.reason || ""))
    .map((item) => item.index + 1);
}

function partialOcrTimeoutHint(timedOutImages: number[]): string {
  return `第 ${timedOutImages.join("、")} 张图片识别超时，未纳入本次评估；可在当前对话补发该页或粘贴文字。`;
}

function makeClarifyQuestion(documentType: ImageDocumentType, matchedIntent: ImageDocumentType | "general" | "unknown"): string {
  if (documentType === "resume") {
    return "我识别到这像是简历截图。我会先提取并预览内容，等你确认后再保存到简历里。";
  }
  if (documentType === "jd") {
    if (matchedIntent === "offer") {
      return "这张图看起来更像 JD，不像 Offer。你要我按 JD 评估，还是重新上传 Offer 截图？";
    }
    return "我识别到这像是 JD 截图。你要我先评估，还是先帮你提取关键内容？";
  }
  if (documentType === "offer") {
    if (matchedIntent === "jd") {
      return "这张图看起来更像 Offer，不像 JD。你要我按 Offer 评估，还是重新上传 JD 截图？";
    }
    return "我识别到这像是 Offer 截图。你要我先评估，还是先帮你提取关键内容？";
  }
  return "这张图我已经识别到一些内容，但还不够确定。你想让我按 JD、Offer 还是简历来处理？";
}

export function routeImageIntake(
  userText: string,
  intake?: ImageIntakeResult | null,
): ImageIntakeRoutingDecision {
  const documentType = resolveDocumentType(intake);
  const matchedIntent = inferTextIntent(userText);
  const confidence = intake?.confidence ?? 0;
  const quality = intake?.quality;
  const extractedText = cleanText(intake?.extractedText);
  const hasUsefulExtraction = extractedText.length >= 24 || hasStructuredData(intake);
  const weak = shouldRetry(intake);
  const pureImage = matchedIntent === "unknown";
  const timedOut = hasOcrTimeoutSignal(intake);
  const timedOutImages = timedOutImageIndices(intake);
  const canContinueWithPartialText =
    (documentType === "jd" || documentType === "offer" || documentType === "resume") &&
    !weak && extractedText.length >= (documentType === "jd" ? 40 : 24);
  const partialTimeoutHint = timedOutImages.length > 0 && canContinueWithPartialText
    ? partialOcrTimeoutHint(timedOutImages)
    : undefined;
  const partialReason = partialTimeoutHint ? "；部分图片超时，本次仅基于已识别文字" : "";

  if (timedOut && !canContinueWithPartialText) {
    return {
      route: "retry_image",
      reason: "OCR 服务处理这张图片时超时，不代表图片不清晰",
      retryHint: documentType === "resume" || matchedIntent === "resume"
        ? "你可以在当前对话直接粘贴简历文字继续评估，也可以重传清晰原图。"
        : "请稍后直接重试一次；若连续超时，可以粘贴原文或链接继续。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (hasNestedThumbnailSignal(intake)) {
    return {
      route: "retry_image",
      reason: "这张图像更像是聊天窗口里的小图预览，不是可稳定 OCR 的原始文档截图",
      retryHint: documentType === "resume" || matchedIntent === "resume"
        ? "请上传清晰的简历原图，或在当前对话粘贴简历文字继续评估。"
        : "请先点开图片大图，再保存或复制原图上传；也可以直接粘贴文字继续。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (documentType === "resume") {
    if (weak) {
      return {
        route: "retry_image",
        reason: "简历截图识别结果不够稳定",
        retryHint: "请换一张更清晰的原始简历截图，或直接粘贴简历文本。",
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }
    if (RESUME_DIAGNOSIS_RE.test(userText)) {
      return {
        route: "resume_diagnosis",
        reason: `识别到简历截图，按当前截图做只读诊断${partialReason}`,
        retryHint: partialTimeoutHint,
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }
    return {
      route: "resume_preview",
      reason: `识别到简历截图，先预览并等待确认保存${partialReason}`,
      clarificationQuestion: makeClarifyQuestion(documentType, matchedIntent),
      retryHint: partialTimeoutHint,
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (documentType === "jd" || documentType === "offer") {
    if (matchedIntent !== "unknown" && matchedIntent !== "general" && matchedIntent !== documentType) {
      return {
        route: "clarify_intent",
        reason: "用户文本和图片内容不一致，需要先确认目标",
        clarificationQuestion: makeClarifyQuestion(documentType, matchedIntent),
        retryHint: documentType === "jd"
          ? "如果传错了图，可以重新上传 JD 原图。"
          : "如果传错了图，可以重新上传 Offer 原图。",
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }

    if (weak || !hasUsefulExtraction) {
      return {
        route: "retry_image",
        reason: documentType === "jd"
          ? "JD 图片太小或 OCR 结果不够稳定"
          : "Offer 图片太小或 OCR 结果不够稳定",
        retryHint: documentType === "jd"
          ? "请换一张更清晰的原始 JD 截图，或直接粘贴 JD 文本/链接。"
          : "请换一张更清晰的原始 Offer 截图，或直接粘贴 Offer 文本。",
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }

    if (pureImage) {
      return {
        route: "clarify_intent",
        reason: "只上传图片时，需要先确认用户想做什么",
        clarificationQuestion: makeClarifyQuestion(documentType, matchedIntent),
        retryHint: documentType === "jd"
          ? "也可以直接粘贴 JD 文本，或上传更清晰的原图。"
          : "也可以直接粘贴 Offer 文本，或上传更清晰的原图。",
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }

    if (documentType === "jd" && (matchedIntent === "jd" || matchedIntent === "general")) {
      // 先判断多张截图是否同一岗位，再判断 JD 是否完整；两者都决定能不能直接评估。
      const grouping = detectJdImageGrouping(intake?.perImage);
      const truncation = detectJdTruncation(extractedText);
      const jdAnalysis = {
        truncated: truncation.truncated,
        missingSections: truncation.missingSections,
        sameJd: grouping.sameJd,
        groups: grouping.groups,
      };
      if (grouping.sameJd === false) {
        return {
          route: "clarify_intent",
          reason: `多张 JD 截图不是同一岗位：${grouping.reason}`,
          clarificationQuestion: differentJdQuestion(grouping),
          retryHint: "也可以一次只传一个岗位的截图，避免把两个岗位合并评估。",
          documentType,
          confidence,
          quality,
          matchedIntent,
          jdAnalysis,
        };
      }
      const insisted = userInsistsIncompleteEvaluation(userText);
      if (truncation.truncated && !insisted) {
        return {
          route: "clarify_intent",
          reason: `JD 截图不完整：${truncation.reasons.join("；")}`,
          clarificationQuestion: jdCompletenessQuestion(truncation),
          retryHint: "补发剩余截图或粘贴缺的文字即可；如果坚持现在评估，回“按现有内容评估”。",
          documentType,
          confidence,
          quality,
          matchedIntent,
          jdAnalysis,
        };
      }
      return {
        route: "evaluate_jd",
        reason: `${insisted ? "用户明确要求按现有内容评估" : "JD 文本意图与 JD 图片一致"}${partialReason}`,
        retryHint: partialTimeoutHint,
        documentType,
        confidence,
        quality,
        matchedIntent,
        jdAnalysis,
      };
    }

    if (documentType === "offer" && (matchedIntent === "offer" || matchedIntent === "general")) {
      return {
        route: "evaluate_offer",
        reason: `Offer 文本意图与 Offer 图片一致，进入评估流程${partialReason}`,
        retryHint: partialTimeoutHint,
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }
  }

  if (documentType === "chat_screenshot") {
    return {
      route: "describe_image",
      reason: "识别到聊天截图，不进入求职业务流",
      clarificationQuestion: "这看起来像是一张聊天截图。我可以简单描述内容，也可以继续看你要不要换成 JD、Offer、简历来处理。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (documentType === "unknown") {
    if (weak) {
      return {
        route: "retry_image",
        reason: "图片识别置信度太低，建议换清晰原图",
        retryHint: matchedIntent === "resume"
          ? "请在当前对话粘贴简历文字继续评估，或重传清晰的简历原图。"
          : "请换一张更清晰的原始截图，或直接粘贴图片中的文字。",
        documentType,
        confidence,
        quality,
        matchedIntent,
      };
    }

    return {
      route: pureImage ? "clarify_intent" : "describe_image",
      reason: "图片类型暂时无法稳定判断",
      clarificationQuestion: pureImage
        ? "这张图我已经看到了，但还不够确定。你想让我按 JD、Offer 还是简历来处理？"
        : "这张图不太像 JD、Offer 或简历。你想让我先描述图里内容，还是换一张图？",
      retryHint: "也可以直接上传原图，或者粘贴文字。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (matchedIntent === "jd") {
    return {
      route: "retry_image",
      reason: "文本说的是 JD，但图片还没稳定识别出来",
      retryHint: "请换一张更清晰的原始 JD 截图，或直接粘贴 JD 文本/链接。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (matchedIntent === "offer") {
    return {
      route: "retry_image",
      reason: "文本说的是 Offer，但图片还没稳定识别出来",
      retryHint: "请换一张更清晰的原始 Offer 截图，或直接粘贴 Offer 文本。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  if (matchedIntent === "resume") {
    return {
      route: "retry_image",
      reason: "文本说的是简历，但图片还没稳定识别出来",
      retryHint: "请换一张更清晰的原始简历截图，或直接粘贴简历文本。",
      documentType,
      confidence,
      quality,
      matchedIntent,
    };
  }

  return {
    route: "clarify_intent",
    reason: "需要先确认图片要走哪条业务流",
    clarificationQuestion: "这张图我已经识别到一些内容，但还不够明确。你要我按 JD、Offer 还是简历来处理？",
    retryHint: "也可以直接上传更清晰的原图，或者把文字贴出来。",
    documentType,
    confidence,
    quality,
    matchedIntent,
  };
}

export function buildImageIntakeStatusText(
  userText: string,
  intake?: ImageIntakeResult | null,
): string {
  const route = routeImageIntake(userText, intake);
  const lines = [
    `识别结果：${route.documentType}`,
    `置信度：${Math.round((route.confidence || 0) * 100)}%`,
    `质量：${route.quality || "unknown"}`,
    `路由：${route.route}`,
    `原因：${route.reason}`,
  ];
  if (route.clarificationQuestion) lines.push(`追问：${route.clarificationQuestion}`);
  if (route.retryHint) lines.push(`建议：${route.retryHint}`);
  return lines.join("\n");
}

export function buildImageRouteAssistantReply(
  decision: ImageIntakeRoutingDecision,
  intake?: ImageIntakeResult | null,
): string {
  const extractedText = cleanText(intake?.extractedText);
  const preview = extractedText
    ? extractedText.slice(0, 600) + (extractedText.length > 600 ? "..." : "")
    : "";

  if (decision.route === "clarify_intent") {
    return [
      decision.clarificationQuestion || "这张图我已经识别到一些内容，但还需要你确认要按哪类材料处理。",
      preview ? `\n我先看到的文字片段：\n${preview}` : "",
    ].filter(Boolean).join("\n");
  }

  if (decision.route === "retry_image") {
    return [
      decision.reason,
      decision.retryHint || "请换一张更清晰的原始截图，或直接粘贴文字。",
    ].filter(Boolean).join("\n\n");
  }

  if (decision.route === "resume_preview") {
    return [
      "我识别到这像是一份简历截图。先给你预览提取内容，确认后我再保存到简历里。",
      preview ? `\n提取预览：\n${preview}` : "\n但这张图里的文字还不够完整，建议换更清晰的原图或直接粘贴简历文本。",
      decision.retryHint ? `\n${decision.retryHint}` : "",
      "\n要保存的话，回复「保存到简历」；如果需要修改，直接告诉我改哪里。",
    ].join("\n");
  }

  if (decision.route === "resume_diagnosis") {
    return [
      "我会先评估这张简历截图的内容、结构和 ATS 可读性，并给出具体修改建议。",
      decision.retryHint,
    ].filter(Boolean).join("\n\n");
  }

  if (decision.route === "describe_image") {
    return [
      "这张图目前没有被识别为 JD、Offer 或简历，所以我不会把它送进求职评估流程。",
      preview ? `\n图中可读文字片段：\n${preview}` : "",
      "\n你可以告诉我想分析图片里的哪部分，或重新上传 JD / Offer / 简历截图。",
    ].filter(Boolean).join("\n");
  }

  return decision.clarificationQuestion || decision.reason || "我需要先确认这张图要怎么处理。";
}

export function buildImageIntakeToolSummary(
  decision: ImageIntakeRoutingDecision,
  intake?: ImageIntakeResult | null,
): string {
  const extractedText = cleanText(intake?.extractedText);
  const preview = extractedText
    ? extractedText.slice(0, 180) + (extractedText.length > 180 ? "..." : "")
    : "";
  return [
    `documentType=${decision.documentType}`,
    `route=${decision.route}`,
    `confidence=${Math.round((decision.confidence || 0) * 100) / 100}`,
    `quality=${decision.quality || "unknown"}`,
    `reason=${decision.reason}`,
    decision.retryHint ? `retryHint=${decision.retryHint}` : null,
    preview ? `preview=${preview}` : null,
  ].filter(Boolean).join("\n");
}
