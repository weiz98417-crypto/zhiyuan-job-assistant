import { beforeEach, describe, expect, it, vi } from "vitest";

const { createExportArtifact } = vi.hoisted(() => ({ createExportArtifact: vi.fn() }));

vi.mock("@/lib/server/export-artifact-service", () => ({ createExportArtifact }));

import { exportFile } from "@/lib/agent/tools/action/export-file";

const context = { principal: { userId: "user-1" }, runId: "run-export-1", allowlist: ["export_file"] };

describe("LX-05 one export package per request", () => {
  beforeEach(() => {
    createExportArtifact.mockReset();
    createExportArtifact.mockImplementation(async (_principal, input) => ({
      filename: `${input.filename}.${input.format}`,
      format: input.format,
      sha256: "a".repeat(64),
      size: 128,
      readBackVerified: true,
      downloadUrl: `/api/agent/artifacts/${input.format}`,
    }));
  });

  it("reuses the first artifact when the model re-exports the same format under a new name", async () => {
    const first = await exportFile.handler(
      { content: "第一版", filename: "决策包_终版", format: "md" },
      context,
    );
    const second = await exportFile.handler(
      { content: "第二版", filename: "决策包_最终版", format: "md" },
      { ...context, runId: "run-export-1" },
    );

    expect(createExportArtifact).toHaveBeenCalledTimes(1);
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect((second.data as { reused?: boolean }).reused).toBe(true);
    expect(second.llmSummary).toContain("复用");
    expect(second.uiPayload).toBeUndefined();
  });

  it("still allows one pdf alongside the markdown package", async () => {
    await exportFile.handler({ content: "md", filename: "决策包", format: "md" }, { ...context, runId: "run-export-2" });
    const pdf = await exportFile.handler({ content: "pdf", filename: "决策包", format: "pdf" }, { ...context, runId: "run-export-2" });
    expect(createExportArtifact).toHaveBeenCalledTimes(2);
    expect((pdf.data as { format?: string }).format).toBe("pdf");
  });

  it("a new user turn (new run) can export a new file", async () => {
    await exportFile.handler({ content: "v1", filename: "决策包", format: "md" }, { ...context, runId: "run-export-3" });
    const nextTurn = await exportFile.handler({ content: "v2", filename: "决策包", format: "md" }, { ...context, runId: "run-export-4" });
    expect(createExportArtifact).toHaveBeenCalledTimes(2);
    expect((nextTurn.data as { reused?: boolean }).reused).toBeUndefined();
  });
});
