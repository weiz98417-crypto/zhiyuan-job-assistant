import { describe, expect, it } from "vitest";
import { buildCvHtml, stripHtmlTags } from "@/lib/server/cv-pdf-html";

const sections = [
  { id: "summary", title: "个人概述", content: "姓名：林澄\n手机：00000000000　邮箱：lincheng.qa@example.invalid\n现居：杭州\n求职方向：待确认" },
  { id: "education", title: "教育背景", content: "- 2018年9月到2022年6月在江城学院读信息管理与信息系统本科" },
  { id: "experience", title: "工作经历", content: "2022年7月到2026年8月 禾木服务公司｜运营支持专员\n需求梳理与使用者访谈：访谈3位使用者" },
  { id: "projects", title: "项目经验", content: "- 2024年3到6月参与商家服务周报流程改进" },
  { id: "skills", title: "技能", content: "- SQL：join、group by有工作实践" },
];

describe("CV PDF HTML", () => {
  it("derives the header identity from the summary when no profile is passed", () => {
    const html = buildCvHtml({ sections });
    expect(html).not.toContain("Your Name");
    expect(html).toContain("林澄");
    expect(html).toContain("00000000000");
    expect(html).toContain("lincheng.qa@example.invalid");
    expect(html).toContain("杭州");
    expect(stripHtmlTags(html)).toContain("需求梳理与使用者访谈");
  });

  it("keeps Chinese section headings", () => {
    const html = buildCvHtml({ sections });
    for (const heading of ["个人概述", "技能", "工作经历", "项目经验", "教育背景"]) {
      expect(html).toContain(heading);
    }
  });

  it("prefers an explicit profile over summary fields", () => {
    const html = buildCvHtml({ sections, profile: { fullName: "测试姓名", phone: "13800000000", location: "宁波" } });
    expect(html).toContain("测试姓名");
    expect(html).toContain("13800000000");
    expect(html).toContain("宁波");
    expect(html).not.toContain("Your Name");
  });
});
