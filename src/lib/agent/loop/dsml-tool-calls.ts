import { extractAssistantToolProtocols } from "@/lib/agent/assistant-text-projection";

export interface ParsedDsmlToolCall {
  id: string;
  name: string;
  arguments: string;
}

export function extractDsmlToolCalls(text: string): { text: string; toolCalls: ParsedDsmlToolCall[]; detected: boolean; invalid?: boolean } {
  const projection = extractAssistantToolProtocols(text);
  if (!projection.detected) return { text: projection.text, toolCalls: [], detected: false };
  if (projection.invalid) return { text: projection.text, toolCalls: [], detected: true, invalid: true };

  const toolCalls: ParsedDsmlToolCall[] = [];
  const protocol = projection.blocks.join("\n");
  const prefix = "(?:[|｜▁\\s]*DSML[|｜▁:_\\s-]*)?";
  const invokePattern = new RegExp(`<${prefix}invoke\\b[^>]*(?:name\\s*=\\s*["']([^"']+)["']|function\\s*=\\s*["']([^"']+)["'])[^>]*>([\\s\\S]*?)</${prefix}invoke\\s*>`, "gi");
  for (const match of protocol.matchAll(invokePattern)) {
    const name = String(match[1] || match[2] || "").trim();
    if (!name) continue;
    const args: Record<string, unknown> = {};
    const body = match[3] || "";
    const parameterPattern = new RegExp(`<${prefix}parameter\\b[^>]*name\\s*=\\s*["']([^"']+)["'][^>]*>([\\s\\S]*?)</${prefix}parameter\\s*>`, "gi");
    for (const parameter of body.matchAll(parameterPattern)) {
      args[parameter[1]] = parseParameterValue(parameter[2]);
    }
    if (body.replace(parameterPattern, "").trim()) return { text: projection.text, toolCalls: [], detected: true, invalid: true };
    toolCalls.push({ id: `dsml-${toolCalls.length + 1}`, name, arguments: JSON.stringify(args) });
  }

  const hasInvocations = toolCalls.length > 0;
  if (!hasInvocations) {
    const jsonCandidates = projection.blocks.map((block) => block.replace(/^<[^>]*>|<\/[^>]*>$/g, "").trim());
    for (const candidate of jsonCandidates) {
      try {
        const parsed = JSON.parse(candidate) as Record<string, unknown>;
        const name = String(parsed.name || parsed.tool_name || "").trim();
        if (!name) return { text: projection.text, toolCalls: [], detected: true, invalid: true };
        const value = parsed.arguments ?? parsed.parameters ?? parsed.args ?? {};
        const args = typeof value === "string" ? JSON.parse(value) : value;
        if (!args || typeof args !== "object" || Array.isArray(args)) return { text: projection.text, toolCalls: [], detected: true, invalid: true };
        toolCalls.push({
          id: String(parsed.id || `dsml-${toolCalls.length + 1}`),
          name,
          arguments: JSON.stringify(args),
        });
      } catch {
        return { text: projection.text, toolCalls: [], detected: true, invalid: true };
      }
    }
  }

  const wrapperPattern = new RegExp(`</?${prefix}(?:tool_calls?|function_calls?|calls?)\\b[^>]*>`, "gi");
  if (hasInvocations && protocol.replace(invokePattern, "").replace(wrapperPattern, "").trim()) {
    return { text: projection.text, toolCalls: [], detected: true, invalid: true };
  }
  return { text: projection.text, toolCalls, detected: true, invalid: toolCalls.length === 0 };
}

function parseParameterValue(value: string): unknown {
  const text = value.trim();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
