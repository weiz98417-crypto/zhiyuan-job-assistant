import { describe, expect, it } from "vitest";
import { buildBaseResumeSections } from "@/lib/server/base-resume-draft-service";

describe("base resume draft sections", () => {
  it("builds a zero-start base CV from approved profile fields and test contact info", () => {
    const sections = buildBaseResumeSections({
      fields: {
        education: ["2018年9月到2022年6月在江城学院读信息管理与信息系统本科"],
        work: ["2022年7月到2026年8月在禾木服务公司做运营支持专员"],
        projects: ["访谈3位使用者、梳理需求；个人周报从5小时降到2小时"],
        skills: ["SQL：join、group by有工作实践", "Python：完全没经验也没在学"],
        directions: {},
        conditions: { location: "杭州优先、宁波备选", salary: "税前月薪底线18K、目标22K" },
      },
      contact: { name: "林澄", phone: "00000000000", email: "lincheng.qa@example.invalid", city: "杭州" },
    });
    expect(sections.map((section) => section.sectionId)).toEqual(["summary", "education", "experience", "projects", "skills"]);
    const summary = sections.find((section) => section.sectionId === "summary")?.content || "";
    expect(summary).toContain("林澄");
    expect(summary).toContain("lincheng.qa@example.invalid");
    expect(summary).toContain("杭州优先");
    expect(summary).toContain("18K");
    const serialized = JSON.stringify(sections);
    expect(serialized).not.toContain("26岁");
    expect(serialized).not.toContain("经济缓冲");
    expect(serialized).toContain("join、group by");
  });
});
