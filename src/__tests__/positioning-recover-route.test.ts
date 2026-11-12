import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn(), verifyTokenVersion: vi.fn() }));
vi.mock("@/lib/auth", () => auth);
let fixture: PostgresFixture;
let POST: typeof import("@/app/api/profile/positioning/recover/route").POST;

beforeEach(async () => {
  vi.resetModules();
  fixture = await createPostgresFixture();
  auth.getCurrentUser.mockReset().mockResolvedValue({ userId: "recover-owner", role: "member" });
  auth.verifyTokenVersion.mockReset().mockResolvedValue(undefined);
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('recover-owner','recover-owner','fixture','Owner','active')");
  POST = (await import("@/app/api/profile/positioning/recover/route")).POST;
});
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });

function post(body: unknown) {
  return POST(new Request("http://localhost/api/profile/positioning/recover", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

describe("票22 步骤9 历史定位补救 HTTP 入口", () => {
  it("为无场次边界的历史定位会话建立边界并重放（幂等）", async () => {
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const conversationId = await repositories.sessions.create({ title: "历史定位", messages: [
      { role: "user", itemId: "opening", content: "帮我做自我定位" },
      { role: "assistant", itemId: "q", content: "你最希望得到什么？" },
      { role: "user", itemId: "goal", content: "我想做AI产品" },
      { role: "user", itemId: "skill", content: "我还在学React" },
      { role: "user", itemId: "close", content: "先给我阶段性结论" },
    ] }, "recover-owner");

    const response = await post({ conversationId });
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toMatchObject({ success: true, data: { alreadyEstablished: false, scene: { startAfterTurnId: "opening" } } });
    expect(json.data.scopedMessageCount).toBeGreaterThan(0);

    const again = await (await post({ conversationId })).json();
    expect(again).toMatchObject({ success: true, data: { alreadyEstablished: true } });
  });

  it("显式 boundaryTurnId 排除之前的面试语料", async () => {
    const { getDataRepositories } = await import("@/lib/data-repositories");
    const repositories = getDataRepositories();
    const conversationId = await repositories.sessions.create({ title: "混合会话", messages: [
      { role: "user", itemId: "interview", content: "我把800条商家FAQ结构化。" },
      { role: "assistant", itemId: "iq", content: "面试追问：检索策略？" },
      { role: "user", itemId: "positioning-start", content: "帮我做自我定位" },
      { role: "user", itemId: "goal", content: "我想做AI产品" },
      { role: "user", itemId: "skill", content: "我正在学SQL" },
      { role: "user", itemId: "close", content: "先给我阶段性结论" },
    ] }, "recover-owner");
    const json = await (await post({ conversationId, boundaryTurnId: "positioning-start" })).json();
    expect(json).toMatchObject({ success: true, data: { scene: { startAfterTurnId: "positioning-start" }, scopedMessageCount: 3 } });
  });

  it("缺少会话时返回 400", async () => {
    const response = await post({});
    expect(response.status).toBe(400);
  });
});
