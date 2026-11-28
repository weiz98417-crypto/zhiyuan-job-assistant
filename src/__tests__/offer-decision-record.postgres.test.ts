import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

const TEST_USER_ID = "user-offer-decision-record";
const principal = { userId: TEST_USER_ID };
let fixture: PostgresFixture;

async function loadHarness() {
  vi.resetModules();
  fixture = await createPostgresFixture();
  await fixture.database.query(
    "INSERT INTO users (id, username, password_hash, display_name, role, status, token_version) VALUES ($1, $2, $3, $4, $5, $6, 0)",
    [TEST_USER_ID, "offer-decision-user", "hash", "Offer Decision User", "member", "active"],
  );
  const { trackApplication, getApplicationContext } = await import("@/lib/application-workflow");
  const { evaluateOfferForAgent } = await import("@/lib/server/offer-agent-service");
  const { getDataRepositories } = await import("@/lib/data-repositories");
  const repositories = getDataRepositories();
  const tracked = await trackApplication({
    company: "杭州澄川协作科技有限公司（虚构）",
    role: "业务流程产品助理",
    status: "interview",
  }, TEST_USER_ID);
  expect(tracked.success).toBe(true);
  const applicationId = Number(tracked.data?.id);
  const report = await evaluateOfferForAgent(principal, {
    applicationId,
    company: "杭州澄川协作科技有限公司（虚构）",
    role: "业务流程产品助理",
    monthlySalary: 23,
    monthsPerYear: 12,
    probationMonths: 3,
    probationPayRate: 100,
  }, {
    adapters: {
      repositories,
      inspectImages: async () => ({ offerText: "", structured: {}, errors: [] }),
      getMemoryContext: async () => ({ structuredFacts: [], semanticSnippets: [], warnings: [] }),
    },
  });
  const offerId = Number(report.offerId);
  const offer = await repositories.offers.get(offerId, TEST_USER_ID);
  await repositories.offers.update(offerId, {
    benefits: {
      ...(typeof offer?.benefits_json === "string" ? JSON.parse(offer.benefits_json) : offer?.benefits_json || {}),
      source: "A-NEGOTIATION-v3",
      version: "v3",
      activeVersion: "v3",
    },
  }, TEST_USER_ID);
  return { applicationId, offerId, reportId: Number(report.id), getApplicationContext };
}

afterEach(async () => {
  await fixture?.close();
  vi.resetModules();
});

describe("Offer decision record", () => {
  it("previews without writing, records one approved intent, and reads it back without changing application status", async () => {
    const { applicationId, offerId, reportId, getApplicationContext } = await loadHarness();
    const { previewOfferDecisionForUser, recordOfferDecisionForUser } = await import("@/lib/server/offer-decision-service");
    const input = {
      offerId,
      choice: "select" as const,
      reason: "优先杭州和业务流程方向，接受 B 固定年现金高 12K 的取舍。",
      pendingConditions: ["社保和公积金基数比例", "加班补偿", "合同期限和主体"],
    };

    const before = await getApplicationContext({ id: applicationId }, TEST_USER_ID);
    expect(before.events.some((event) => event.event_type === "offer_decision")).toBe(false);

    const preview = await previewOfferDecisionForUser(principal, input);
    expect(preview).toMatchObject({
      offerId,
      applicationId,
      offerVersion: "v3",
      offerReportId: reportId,
      applicationStatus: "interview",
      choice: "select",
      acceptedOffer: false,
      onboarded: false,
      externalContact: false,
      readBackVerified: false,
    });
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.decisionKey).toMatch(/^[a-f0-9]{64}$/);

    await expect(recordOfferDecisionForUser(principal, { ...input, previewHash: preview.previewHash }))
      .rejects.toThrow("明确确认");
    await expect(recordOfferDecisionForUser(principal, { ...input, previewHash: "stale", confirmed: true }))
      .rejects.toThrow("预览已过期");

    const applied = await recordOfferDecisionForUser(principal, { ...input, previewHash: preview.previewHash, confirmed: true });
    const replayed = await recordOfferDecisionForUser(principal, { ...input, previewHash: preview.previewHash, confirmed: true });
    expect(applied).toMatchObject({ readBackVerified: true, replayed: false, eventId: expect.any(Number) });
    expect(replayed).toMatchObject({ readBackVerified: true, replayed: true, eventId: applied.eventId });

    const after = await getApplicationContext({ id: applicationId }, TEST_USER_ID);
    expect(after.application?.status).toBe("interview");
    const decisions = after.events.filter((event) => event.event_type === "offer_decision");
    expect(decisions).toHaveLength(1);
    expect(JSON.parse(decisions[0].metadata_json)).toMatchObject({
      decisionKey: preview.decisionKey,
      offerId,
      applicationId,
      offerVersion: "v3",
      offerReportId: reportId,
      choice: "select",
      reason: input.reason,
      pendingConditions: input.pendingConditions,
      acceptedOffer: false,
      onboarded: false,
      externalContact: false,
    });
    expect(decisions[0].from_status).toBeNull();
    expect(decisions[0].to_status).toBeNull();
  });
});
