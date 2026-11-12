// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import OptimizePanel from "@/app/cv/optimize-panel";
import type { OptimizeVariant } from "@/types";

const ADVISORY_VARIANT: OptimizeVariant = {
  label: "仅供参考：定向",
  content: "## 技能\n\n- 熟悉 RAG 检索增强生成链路，可独立完成数据提取。",
  approach: "keyword",
  advisory: true,
  factuality: {
    advisoryReason: "编造判定：unsupported_claim,fabricated_experience",
    flagged: [
      { scorer: "hallucination", kind: "fabricated", item: "熟悉 RAG 检索增强生成链路", reason: "RAG 只出现在岗位 JD 中" },
      { scorer: "faithfulness", kind: "unsupported", item: "", reason: "SOURCE 未明确可独立完成数据提取" },
    ],
  },
};

const CLEAN_VARIANT: OptimizeVariant = {
  label: "通用",
  content: "## 技能\n\n- 数据：SQL（熟练）、Python 数据分析（pandas）。",
  approach: "structure",
  advisory: false,
  factuality: { flagged: [] },
};

function mockFetch(variants: OptimizeVariant[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/cv/optimize-section")) {
      return { ok: true, json: async () => ({ success: true, data: { variants, artifactId: "a1", readBackVerified: true } }) } as Response;
    }
    return { ok: true, json: async () => ({ success: true, data: {} }) } as Response;
  });
}

function renderPanel(onSelect = vi.fn()) {
  render(
    <OptimizePanel
      sectionId="skills"
      sectionContent="## 技能\n\n- 数据：SQL（熟练，窗口函数/复杂关联）、Python 数据分析（pandas）、Excel 数据透视"
      fullCV={{ skills: "## 技能\n\n- 数据：SQL（熟练）" }}
      onSelect={onSelect}
      onClose={vi.fn()}
    />,
  );
  return onSelect;
}

describe("票21 Q15/Q33：advisory 方案应用守卫", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("advisory 方案点击选用不直接应用，先弹确认并列出全部可疑条目", async () => {
    mockFetch([ADVISORY_VARIANT]);
    const onSelect = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    const select = await screen.findByRole("button", { name: /选用此方案/ });
    fireEvent.click(select);

    const dialog = await screen.findByRole("alertdialog");
    expect(onSelect).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain("2 处无材料依据");
    // Q31：hallucination 给片段+reason，faithfulness 只给 reason
    expect(dialog.textContent).toContain("熟悉 RAG 检索增强生成链路");
    expect(dialog.textContent).toContain("RAG 只出现在岗位 JD 中");
    expect(dialog.textContent).toContain("SOURCE 未明确可独立完成数据提取");
  });

  it("取消不应用，方案仍留在面板", async () => {
    mockFetch([ADVISORY_VARIANT]);
    const onSelect = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: /选用此方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^取消$/ }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /选用此方案/ })).toBeTruthy();
  });

  it("显式确认后才应用，且传入方案原文", async () => {
    mockFetch([ADVISORY_VARIANT]);
    const onSelect = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: /选用此方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: /我已核对，仍要应用/ }));

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(ADVISORY_VARIANT.content));
  });

  it("非 advisory 方案保持一键应用，不加多余摩擦", async () => {
    mockFetch([CLEAN_VARIANT]);
    const onSelect = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    fireEvent.click(await screen.findByRole("button", { name: /选用此方案/ }));

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(CLEAN_VARIANT.content));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("票21 步骤7：advisory 方案卡常驻标注判定条目，无需先点选用", async () => {
    mockFetch([ADVISORY_VARIANT]);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    await screen.findByRole("button", { name: /选用此方案/ });

    // 未点选用、未弹确认框，判定条目已可见
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(/判官指出 2 处无材料依据/)).toBeTruthy();
    expect(screen.getByText("熟悉 RAG 检索增强生成链路")).toBeTruthy();
    expect(screen.getByText(/SOURCE 未明确可独立完成数据提取/)).toBeTruthy();
  });

  it("票21 步骤7：非 advisory 方案不显示判定标注", async () => {
    mockFetch([CLEAN_VARIANT]);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    await screen.findByRole("button", { name: /选用此方案/ });
    expect(screen.queryByText(/判官指出/)).toBeNull();
  });

  it("票21 步骤7：advisory 但无判定条目时不说「0 处无材料依据」，改给原因", async () => {
    mockFetch([{
      ...CLEAN_VARIANT,
      advisory: true,
      factuality: { advisoryReason: "忠实度评分 0.6 低于阈值", flagged: [] },
    }]);
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: /生成方案/ }));
    await screen.findByRole("button", { name: /选用此方案/ });
    expect(screen.queryByText(/判官指出 0 处/)).toBeNull();
    expect(screen.getByText(/此方案被判「仅供参考」/)).toBeTruthy();
  });
});
