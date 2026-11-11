import { describe, expect, it } from "vitest";
import { getActionToolRisk } from "@/lib/agent/tools/action-tool-risk";
import { getToolGovernance, resolveToolEffectForCall } from "@/lib/agent/tool-governance";

describe("票21 F32：optimize_resume_section 风险声明须与实际写入一致", () => {
  it("声明 cv 为写入目标——service 确实持久化草稿，授权校验按 targets 放行", () => {
    const risk = getActionToolRisk("optimize_resume_section");
    expect(risk).toBeDefined();
    expect(risk?.targets).toContain("cv");
    expect(risk?.risk).not.toBe("read-only");
  });

  it("不升级为 high-risk-write，避免触发无适配器的读回硬门", () => {
    const risk = getActionToolRisk("optimize_resume_section");
    expect(risk?.risk).toBe("low-risk-write");
    expect(risk?.requiresVerifiedWrite).toBe(false);
  });

  it("summary/successContract 不再声称「无持久化」", () => {
    const risk = getActionToolRisk("optimize_resume_section");
    const governance = getToolGovernance("optimize_resume_section");
    expect(risk?.summary).not.toMatch(/without durable save|must go through save_resume_section/i);
    expect(governance?.successContract).not.toMatch(/without durable save/i);
    expect(governance?.successContract).toMatch(/persist/i);
  });

  it("effect 保持 guide，general_chat 的 read_only 策略仍可调用", () => {
    expect(resolveToolEffectForCall("optimize_resume_section", {})).toBe("guide");
    expect(getToolGovernance("optimize_resume_section")?.allowedTaskTypes).toContain("general_chat");
  });

  it("对照：真正改活简历的 save_resume_section 仍是 high-risk-write + 需验证写入", () => {
    const risk = getActionToolRisk("save_resume_section");
    expect(risk?.risk).toBe("high-risk-write");
    expect(risk?.targets).toContain("cv");
    expect(risk?.requiresVerifiedWrite).toBe(true);
  });
});
