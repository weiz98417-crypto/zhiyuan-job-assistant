import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const { analyzeATSResume } = vi.hoisted(() => ({ analyzeATSResume: vi.fn() }));
vi.mock("@/lib/server/ats-analysis-service", () => ({ analyzeATSResume }));

import { checkATS } from "@/lib/agent/tools/query/ats-check";

let fixture: PostgresFixture;

afterEach(async () => {
  analyzeATSResume.mockReset();
  vi.unstubAllEnvs();
  await fixture?.close();
});

describe("ATS CV version binding", () => {
  it("checks the requested submitted CV version instead of the current active CV", async () => {
    fixture = await createPostgresFixture();
    const userId = "ats-version-" + randomUUID();
    await fixture.database.query(
      "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','ATS','active')",
      [userId],
    );
    const cvData = {
      activeVersion: "v4",
      versions: {
        v1: { sections: [{ id: "skills", title: "技能", content: "A_SNAPSHOT: SQL join、Excel 透视表" }] },
        v4: { sections: [{ id: "skills", title: "技能", content: "B_CURRENT: 数据运营、复杂 SQL 调优" }] },
      },
    };
    await fixture.database.query("INSERT INTO cv_data(user_id,data_json,write_revision) VALUES($1,$2::jsonb,'cv-before')", [userId, JSON.stringify(cvData)]);
    await fixture.database.query(
      "INSERT INTO jds(id,user_id,company,role,source_type,body,keywords_json) VALUES(2,$1,'A公司','A岗位','synthetic','A JD 要求 SQL 与 Excel','[\"SQL\",\"Excel\"]'::jsonb)",
      [userId],
    );
    analyzeATSResume.mockResolvedValue({ score: 88, issues: [] });

    const result = await checkATS.handler({ jd_id: 2, cv_version: "v1" }, {
      principal: { userId },
      runId: "ats-version-run",
      allowlist: ["check_ats_compatibility"],
    });

    expect(result).toMatchObject({
      success: true,
      data: {
        score: 88,
        cvVersion: "v1",
        cvSource: "cv_data.versions",
        keywordCoverage: { matched: 2, total: 2, percent: 100 },
      },
    });
    expect(analyzeATSResume).toHaveBeenCalledWith(
      expect.stringContaining("A_SNAPSHOT"),
      expect.objectContaining({ jdText: expect.stringContaining("A JD") }),
    );
    expect(analyzeATSResume.mock.calls[0][0]).not.toContain("B_CURRENT");
    const stored = await fixture.database.query("SELECT data_json,write_revision FROM cv_data WHERE user_id=$1", [userId]);
    expect(JSON.parse(stored.rows[0].data_json)).toEqual(cvData);
    expect(stored.rows[0].write_revision).toBe("cv-before");
  });

  it("refuses a missing CV version without falling back to the active version", async () => {
    fixture = await createPostgresFixture();
    const userId = "ats-missing-" + randomUUID();
    await fixture.database.query(
      "INSERT INTO users(id,username,password_hash,display_name,status) VALUES($1,$1,'synthetic','ATS','active')",
      [userId],
    );
    await fixture.database.query(
      "INSERT INTO cv_data(user_id,data_json,write_revision) VALUES($1,$2::jsonb,'cv-before')",
      [userId, JSON.stringify({ activeVersion: "v4", versions: { v4: { sections: [{ id: "skills", title: "技能", content: "B_CURRENT" }] } } })],
    );

    const result = await checkATS.handler({ cv_version: "v1" }, {
      principal: { userId },
      runId: "ats-missing-run",
      allowlist: ["check_ats_compatibility"],
    });

    expect(result).toMatchObject({ success: false, errorCategory: "need_user_input" });
    expect(String(result.error)).toContain("v1");
    expect(analyzeATSResume).not.toHaveBeenCalled();
  });
});
