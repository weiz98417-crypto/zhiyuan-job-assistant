// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobDiscoveryConfirmationCard, JobDiscoveryRunCard, JobDiscoveryZeroResultStrategyCard } from "@/components/agent/AgentDomainCards";

const onSend = async () => {};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Spec 20: JobDiscoveryRunCard render fallbacks", () => {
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

  it("labels 27/27 while the worker is still finishing as a finishing state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { status: "running", companiesDone: 27, companiesTotal: 27, jobsFound: 0, jobsNew: 0, companies: [] },
    }), { status: 200 })));

    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s-finishing", status: "running" }} onSend={onSend} />);
    await waitFor(() => expect(screen.getByText("岗位发现收尾中")).toBeTruthy());
    expect(screen.getByText("正在补充招聘平台线索")).toBeTruthy();
    expect(screen.queryByText("岗位发现运行中")).toBeNull();
  });

  it("waits for criteria before rendering the zero-result strategy card", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: { status: "done", companiesDone: 27, companiesTotal: 27, jobsFound: 0, jobsNew: 0, companies: [] },
    }), { status: 200 })));

    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s-zero-loading", status: "done", jobsFound: 0 }} onSend={onSend} />);
    expect(screen.getByText("正在加载本次扫描条件…")).toBeTruthy();
    expect(screen.queryByText("0 结果策略卡")).toBeNull();
  });

  it("renders the zero-result strategy card once criteria arrive", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      success: true,
      data: {
        status: "done", companiesDone: 27, companiesTotal: 27, jobsFound: 0, jobsNew: 0,
        companies: [{ name: "授权公司", status: "empty", attempted: 1 }],
        titleFilter: { positive: ["业务数据分析师"], negative: [] },
        locationFilter: "杭州",
      },
    }), { status: 200 })));

    render(<JobDiscoveryRunCard payload={{ type: "job_discovery_run", scanId: "s-zero", status: "done", jobsFound: 0 }} onSend={onSend} />);
    await waitFor(() => expect(screen.getByText("0 结果策略卡")).toBeTruthy());
    expect(screen.getByText("关键词：业务数据分析师")).toBeTruthy();
  });
});
