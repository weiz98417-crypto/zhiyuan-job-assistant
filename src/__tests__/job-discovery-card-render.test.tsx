// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobDiscoveryConfirmationCard, JobDiscoveryRunCard, JobDiscoveryZeroResultStrategyCard } from "@/components/agent/AgentDomainCards";
import { normalizeJobDiscoveryCriteria } from "@/lib/job-discovery-criteria";

const onSend = async () => {};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Spec 20: JobDiscoveryRunCard render fallbacks", () => {
  it("renders the full lifecycle criteria with city priority, employment, tax basis and separate operation limits", () => {
    const criteria = normalizeJobDiscoveryCriteria({ query: "杭州优先、宁波备选；岗位为业务流程产品助理或商家数据运营分析；税前月薪不低于18000元，正式全职，排除外包、劳务派遣、固定996和销售KPI岗位；最多10个。不要替我投递，也不要保存画像。" });
    render(<JobDiscoveryConfirmationCard payload={{ criteria, criteriaHash: "b".repeat(64) }} onSend={onSend} />);
    expect(screen.getByText("业务流程产品助理、商家数据运营分析")).toBeTruthy();
    expect(screen.getByText("杭州（优先）、宁波（备选） / 10")).toBeTruthy();
    expect(screen.getByText("税前 不低于 18000 CNY / 月")).toBeTruthy();
    expect(screen.getByText("正式全职")).toBeTruthy();
    expect(screen.getByText("排除：外包、劳务派遣、固定996、销售KPI")).toBeTruthy();
    expect(screen.getByText("操作限制：禁止投递、禁止保存画像")).toBeTruthy();
  });

  it("reports only sources actually attempted and does not claim skipped companies or unexecuted platforms were searched", () => {
    render(<JobDiscoveryZeroResultStrategyCard snapshot={{ companies: [
      { name: "授权公司", status: "empty", attempted: 1 },
      { name: "未执行公司", status: "skipped", attempted: 0 },
      { name: "zero_result_strategy", level: "INFO", error: "没有新增岗位，请核对条件后重试。" },
    ] }} onSend={onSend} />);
    expect(screen.getByText("授权公司")).toBeTruthy();
    expect(screen.queryByText("未执行公司")).toBeNull();
    expect(screen.queryByText(/公司官网、BOSS直聘、智联招聘/)).toBeNull();
  });
  it("displays every discovery condition after reload and confirms the exact snapshot", async () => {
    const send = vi.fn(async () => {});
    const payload = JSON.parse(JSON.stringify({ criteriaHash: "a".repeat(64), criteria: {
      companies: ["腾讯", "网易"], titlePositive: ["AI产品经理"], titleNegative: ["996"], location: "杭州", maxResults: 3,
      salary: { min: 20_000, max: 30_000, currency: "CNY", period: "month" }, requestText: "原始条件完整保留" } }));
    const mounted = render(<JobDiscoveryConfirmationCard payload={payload} onSend={send} />);
    mounted.unmount();
    render(<JobDiscoveryConfirmationCard payload={payload} onSend={send} />);
    expect(screen.getByText("腾讯、网易")).toBeTruthy();
    expect(screen.getByText("杭州 / 3")).toBeTruthy();
    expect(screen.getByText("20000–30000 CNY / 月")).toBeTruthy();
    expect(screen.getByText("排除：996")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始岗位发现" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(`确认开始岗位发现 [条件凭据:${"a".repeat(64)}]`));
  });

  it("does not label missing location or salary as known defaults", () => {
    render(<JobDiscoveryConfirmationCard payload={{ criteria: { titlePositive: ["AI产品经理"] } }} onSend={onSend} />);
    expect(screen.queryByText(/全国/)).toBeNull();
    expect(screen.getAllByText("未指定").length).toBeGreaterThanOrEqual(2);
    expect((screen.getByRole("button", { name: "开始岗位发现" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("never shows the running state for a card without a scanId", () => {
    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", status: "pending" }} onSend={onSend} />);
    expect(screen.queryByText("岗位发现运行中")).toBeNull();
    expect(screen.getByText("岗位发现状态未知")).toBeTruthy();
  });

  it("explains that a legacy scope must be reconfirmed", () => {
    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "legacy", status: "failed", requiresReconfirmation: true }} onSend={onSend} />);
    expect(screen.getByText("任务缺少可信的公司范围，请重新确认后重试。")).toBeTruthy();
  });

  it("renders the unknown state without a spinner", () => {
    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s1", status: "unknown" }} onSend={onSend} />);
    expect(screen.queryByText("岗位发现运行中")).toBeNull();
    expect(screen.getByText("岗位发现状态未知")).toBeTruthy();
    expect(screen.getByText("未知")).toBeTruthy();
  });

  it("downgrades to unknown and stops the spinner when status polling fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Scan not found" }), { status: 404 })));

    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s404", status: "running" }} onSend={onSend} />);
    await waitFor(() => expect(screen.getByText("岗位发现状态未知")).toBeTruthy());
    expect(screen.queryByText("岗位发现运行中")).toBeNull();
    expect(screen.getByText(/Scan not found/)).toBeTruthy();
  });

  it("keeps the running presentation for an in-flight card with a scanId", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: { status: "running" } }), { status: 200 })));

    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s-live", status: "running" }} onSend={onSend} />);
    expect(screen.getByText("岗位发现运行中")).toBeTruthy();
  });
});
