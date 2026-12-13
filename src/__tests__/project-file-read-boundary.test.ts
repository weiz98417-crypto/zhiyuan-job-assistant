import { describe, expect, it, vi } from "vitest";
import { AgentReadService } from "@/lib/agent/runtime/agent-read-service";

// 多用户部署时，项目目录里的这些位置属于部署者（个人资料）或内部资料，不是任何终端用户的数据源。
// read_file 的“按路径读项目文件”分支不能把它们交给任意登录用户。
const service = () => new AgentReadService({ listApplications: vi.fn(async () => []) });

describe("project file read boundary", () => {
  it.each([
    "config/profile.yml",
    "data/applications.md",
    "deploy/auth-security/README.md",
    "docs/AUTH_SECURITY_RUNBOOK.md",
    "docs/testing/lifecycle-2026-12-11-pass-report.md",
    ".github/workflows/capability-evals.yml",
    ".env.local.md",
    "interview-prep/story-bank.md",
    "reports/0001-example.md",
    "jds/example.md",
    "output/pack.md",
    "cv.md",
    "article-digest.md",
    "portals.yml",
    "./config/profile.yml",
    "modes/../config/profile.yml",
  ])("refuses %s even though its extension is allowed", async (projectPath) => {
    await expect(service().readProjectFile(projectPath)).rejects.toThrow("不支持读取该位置的文件");
  });

  it("still refuses traversal that climbs out of the project directory", async () => {
    await expect(service().readProjectFile("modes/../../docs/x.md")).rejects.toThrow("不支持的文件路径");
  });

  it("still reads ordinary project markdown such as the shared skill modes", async () => {
    const context = await service().readProjectFile("modes/zh/jianzhi.md");
    expect(context.source).toBe("fs");
    expect(context.charCount).toBeGreaterThan(0);
  });
});
