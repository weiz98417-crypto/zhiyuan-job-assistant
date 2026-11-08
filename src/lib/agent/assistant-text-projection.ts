export interface AssistantTextProjection {
  text: string;
  internalProtocolDetected: boolean;
  blockedSensitiveValue: boolean;
}

export class AssistantOutputError extends Error {
  constructor(message: string) { super(message); this.name = "AssistantOutputError"; }
}

interface AssistantTextScan extends AssistantTextProjection {
  toolProtocolDetected: boolean;
  incompleteToolProtocol: boolean;
}

const INTERNAL_TAGS = new Set([
  "think", "thinking", "analysis", "reasoning", "tool_call", "tool_calls",
  "function_call", "function_calls", "invoke", "parameter", "parameters",
]);
const TOOL_PROTOCOL_TAGS = new Set(["tool_call", "tool_calls", "function_call", "function_calls", "invoke"]);
const SENSITIVE_VALUE = /(?:bearer\s+[a-z0-9._-]{12,}|sk-[a-z0-9_-]{12,}|postgres(?:ql)?:\/\/[^\s]+|-----begin [^-]+ key-----)/i;
const PENDING_CREDENTIAL = /(?:sk-[a-z0-9_-]*|(?:authorization\s*:\s*)?bearer\s+[a-z0-9._-]*)$/i;

function literalMarkdownEnd(text: string, index: number): number | null {
  const atLineStart = index === 0 || text[index - 1] === "\n";
  if (atLineStart) {
    const opening = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(text.slice(index));
    if (opening) {
      const delimiter = opening[2];
      const closing = new RegExp(`^ {0,3}${delimiter[0]}{${delimiter.length},}[\\t ]*(?:\\r?\\n|$)`, "gm");
      closing.lastIndex = index + opening[0].length;
      const match = closing.exec(text);
      return match ? match.index + match[0].length : text.length;
    }
    if (/^ {0,3}>/.test(text.slice(index))) {
      const newline = text.indexOf("\n", index);
      return newline < 0 ? text.length : newline + 1;
    }
    if (/^(?: {4}|\t)/.test(text.slice(index))) {
      const newline = text.indexOf("\n", index);
      return newline < 0 ? text.length : newline + 1;
    }
  }
  if (text[index] !== "`") return null;
  const delimiter = /^`+/.exec(text.slice(index))![0];
  const closing = text.indexOf(delimiter, index + delimiter.length);
  return closing >= 0 ? closing + delimiter.length : null;
}

function toolJsonEnd(text: string, index: number): { end: number; hidden: boolean } | null {
  if (!/^\{\s*(?:"|$)/.test(text.slice(index))) return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let cursor = index; cursor < text.length; cursor += 1) {
    const character = text[cursor];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth !== 0) continue;
      try {
        const value = JSON.parse(text.slice(index, cursor + 1)) as Record<string, unknown>;
        return { end: cursor + 1, hidden: hasToolCallShape(value) };
      } catch {
        return { end: cursor + 1, hidden: true };
      }
    }
  }
  return { end: text.length, hidden: true };
}

function hasToolCallShape(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) { pending.push(...current); continue; }
    const object = current as Record<string, unknown>;
    const named = typeof object.name === "string" || typeof object.tool_name === "string";
    if (named && ["arguments", "parameters", "args"].some((key) => key in object)
      || "tool_calls" in object || "function_call" in object) return true;
    pending.push(...Object.values(object));
  }
  return false;
}

function scanAssistantText(value: unknown, onToolProtocol?: (block: string) => void): AssistantTextScan {
  if (typeof value !== "string") return { text: "", internalProtocolDetected: false, blockedSensitiveValue: false, toolProtocolDetected: false, incompleteToolProtocol: false };
  const raw = value.slice(0, 80_000);
  if (SENSITIVE_VALUE.test(raw)) return { text: "已隐藏内部内容", internalProtocolDetected: false, blockedSensitiveValue: true, toolProtocolDetected: false, incompleteToolProtocol: false };
  const pendingCredential = PENDING_CREDENTIAL.exec(raw);
  const text = pendingCredential ? raw.slice(0, pendingCredential.index) : raw;
  const hiddenTags: string[] = [];
  let toolProtocolStart: number | null = null;
  let toolProtocolDetected = false;
  let incompleteToolProtocol = false;
  let output = "";
  let internalProtocolDetected = false;
  for (let index = 0; index < text.length;) {
    if (hiddenTags.length === 0 && text.startsWith("<<TOOL>>", index)) {
      const closing = text.indexOf("<</TOOL>>", index + 8);
      internalProtocolDetected = true;
      toolProtocolDetected = true;
      if (closing < 0) {
        incompleteToolProtocol = true;
        index = text.length;
      } else {
        index = closing + 9;
      }
      continue;
    }
    if (hiddenTags.length === 0) {
      const literalEnd = literalMarkdownEnd(text, index);
      if (literalEnd !== null) {
        output += text.slice(index, literalEnd);
        index = literalEnd;
        continue;
      }
      if (text[index] === "{") {
        const json = toolJsonEnd(text, index);
        if (json) {
          if (json.hidden) {
            internalProtocolDetected = true;
            toolProtocolDetected = true;
            incompleteToolProtocol = true;
          }
          else output += text.slice(index, json.end);
          index = json.end;
          continue;
        }
      }
    }
    if (text[index] !== "<") {
      if (hiddenTags.length === 0) output += text[index];
      index += 1;
      continue;
    }
    const end = text.indexOf(">", index + 1);
    if (end < 0) {
      if (/^<\/?[a-zA-Z|｜▁_]/.test(text.slice(index)) || /^<\/?$/.test(text.slice(index))) {
        internalProtocolDetected = true;
        if (/DSML|tool[_-]?calls?|function[_-]?calls?|invoke/i.test(text.slice(index))) {
          toolProtocolDetected = true;
          incompleteToolProtocol = true;
        }
        break;
      }
      if (hiddenTags.length === 0) output += text[index];
      index += 1;
      continue;
    }
    const tag = text.slice(index, end + 1);
    const normalized = tag.slice(1, -1).replace(/[|｜▁]/g, "").replace(/^(\/?)(?:DSML)[:_]*/i, "$1");
    const name = /^\/?([\w-]+)/.exec(normalized)?.[1]?.toLowerCase();
    if (name && INTERNAL_TAGS.has(name)) {
      internalProtocolDetected = true;
      if (normalized.startsWith("/")) {
        if (hiddenTags.at(-1) === name) hiddenTags.pop();
        if (hiddenTags.length === 0 && toolProtocolStart !== null) {
          onToolProtocol?.(text.slice(toolProtocolStart, end + 1));
          toolProtocolStart = null;
        }
      } else if (!normalized.endsWith("/")) {
        if (hiddenTags.length === 0 && TOOL_PROTOCOL_TAGS.has(name)) {
          toolProtocolStart = index;
          toolProtocolDetected = true;
        }
        hiddenTags.push(name);
      }
    } else if (/^<\|/.test(tag)) {
      internalProtocolDetected = true;
      if (name === "final") hiddenTags.length = 0;
      else if (name !== "end" && name !== "eot_id") hiddenTags.push(name || "internal");
    } else if (hiddenTags.length === 0) output += tag;
    index = end + 1;
  }
  return {
    text: output.trim() ? output.slice(0, 20_000) : "",
    internalProtocolDetected,
    blockedSensitiveValue: Boolean(pendingCredential),
    toolProtocolDetected,
    incompleteToolProtocol: incompleteToolProtocol || toolProtocolStart !== null,
  };
}

export function projectAssistantText(value: unknown): AssistantTextProjection {
  return scanAssistantText(value);
}

export function extractAssistantToolProtocols(value: string): { blocks: string[]; text: string; detected: boolean; invalid: boolean } {
  const blocks: string[] = [];
  const projection = scanAssistantText(value, (block) => blocks.push(block));
  return { blocks, text: projection.text, detected: projection.toolProtocolDetected, invalid: projection.incompleteToolProtocol };
}

export function safeAssistantText(value: unknown): string {
  return projectAssistantText(value).text;
}

export function requireAssistantAnswer(value: unknown): string {
  const projection = projectAssistantText(value);
  if (projection.blockedSensitiveValue || !projection.text.trim()) {
    throw new AssistantOutputError("模型未返回可安全展示的答案，请重试。");
  }
  return projection.text;
}
