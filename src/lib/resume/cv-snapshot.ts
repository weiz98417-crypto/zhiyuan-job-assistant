import { stableContentHash } from "@/lib/agent/verified-action";

export function cvWriteToken(value: unknown, writeRevision = ""): string {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (!item || typeof item !== "object") return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right, "en"))
      .map(([key, nested]) => [key, normalize(nested)]));
  };
  return stableContentHash(normalize({ activeVersion: data.activeVersion || "", versions: data.versions || {}, writeRevision }));
}
