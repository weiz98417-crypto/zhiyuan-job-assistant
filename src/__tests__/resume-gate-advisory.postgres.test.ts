import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

let fixture: PostgresFixture;
const content = "## 工作经历\n\n- 主导商家成长体系，覆盖 12000+ 商家。";

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('p2p2-user','p2p2-user','fixture','P2-2','active')");
  await fixture.database.query(
    `INSERT INTO resume_drafts (id,user_id,artifact_id,variant_id,title,status,content_json)
     VALUES ('draft-advisory','p2p2-user','artifact-a','v1','方案 A','selected',$1::jsonb),
            ('draft-plain','p2p2-user','artifact-b','v1','方案 B','draft',$2::jsonb)`,
    [
      JSON.stringify({ content, advisory: true, factuality: { advisory: true, advisoryReason: "编造判定：unsupported_claim", flagged: [
        { scorer: "faithfulness", kind: "unsupported", item: "提升 30%", reason: "原始简历无此数字" },
        { scorer: "faithfulness", kind: "fabricated", item: "主导项目", reason: "原文为参与" },
      ] } }),
      JSON.stringify({ content: "## 技能\n\n- SQL", advisory: false, factuality: { advisory: false, flagged: [] } }),
    ],
  );
  await fixture.database.query(
    `INSERT INTO resume_edit_proposals (id,user_id,section_id,proposed_content,status,reason)
     VALUES ('rep-advisory','p2p2-user','experience',$1,'pending','模型自定义原因'),
            ('rep-plain','p2p2-user','skills','## 技能\n\n- SQL','pending','模型自定义原因'),
            ('rep-missing','p2p2-user','experience','不存在的内容','pending','模型自定义原因')`,
    [content],
  );
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

describe("resume gate advisory", () => {
  it("links a proposal back to the advisory draft by proposed content", async () => {
    const { loadResumeGateAdvisory } = await import("@/lib/agent/resume-gate-advisory");
    const advisory = await loadResumeGateAdvisory({ userId: "p2p2-user" }, "rep-advisory");
    expect(advisory).toMatchObject({
      sourceDraftId: "draft-advisory",
      advisoryReason: "编造判定：unsupported_claim",
      flaggedCount: 2,
      flagged: [
        { item: "提升 30%", reason: "原始简历无此数字" },
        { item: "主导项目", reason: "原文为参与" },
      ],
    });
  });

  it("returns null for non-advisory drafts and unmatched content", async () => {
    const { loadResumeGateAdvisory } = await import("@/lib/agent/resume-gate-advisory");
    await expect(loadResumeGateAdvisory({ userId: "p2p2-user" }, "rep-plain")).resolves.toBeNull();
    await expect(loadResumeGateAdvisory({ userId: "p2p2-user" }, "rep-missing")).resolves.toBeNull();
    await expect(loadResumeGateAdvisory({ userId: "p2p2-user" }, "")).resolves.toBeNull();
  });
});
