import { beforeEach, describe, expect, it, vi } from "vitest";

const boundaries = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  load: vi.fn(),
  databaseDriver: vi.fn(),
  postgresConfigured: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: boundaries.getCurrentUser }));
vi.mock("@/lib/data-repositories", () => ({
  getDataRepositories: () => ({ sessions: { list: boundaries.list, get: boundaries.get } }),
}));
vi.mock("@/lib/postgres", () => ({
  getDatabaseDriver: boundaries.databaseDriver,
  isPostgresConfigured: boundaries.postgresConfigured,
}));
vi.mock("@/lib/memory/postgres-memory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/memory/postgres-memory")>()),
  getSessionMemoryAdapter: () => ({ load: boundaries.load }),
}));

const session = {
  id: 131,
  title: "你好，你是谁",
  messages_json: "[]",
  created_at: "2026-09-27T00:00:00.000Z",
  updated_at: "2026-09-27T00:01:00.000Z",
};

describe("Agent session durable memory read-back", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    boundaries.getCurrentUser.mockResolvedValue({ userId: "user-1" });
    boundaries.list.mockResolvedValue([session]);
    boundaries.get.mockResolvedValue(session);
    boundaries.load.mockResolvedValue([
      { role: "user", content: "你好，你是谁", createdAt: "2026-09-27T00:00:00.000Z" },
      { role: "assistant", content: "你好，我是纸鸢。", createdAt: "2026-09-27T00:01:00.000Z" },
    ]);
    boundaries.databaseDriver.mockReturnValue("postgres");
    boundaries.postgresConfigured.mockReturnValue(true);
  });

  it("returns the worker's assistant reply from durable memory in session detail", async () => {
    const route = await import("@/app/api/sessions/[id]/route");
    const response = await route.GET(new Request("http://localhost/api/sessions/131"), {
      params: Promise.resolve({ id: "131" }),
    });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(JSON.parse(payload.data.messages_json)).toEqual([
      expect.objectContaining({ role: "user", content: "你好，你是谁" }),
      expect.objectContaining({ role: "assistant", content: "你好，我是纸鸢。" }),
    ]);
    expect(boundaries.load).toHaveBeenCalledWith({ userId: "user-1", conversationId: 131 });
  });

  it("returns the same durable reply in the session list", async () => {
    const route = await import("@/app/api/sessions/route");
    const response = await route.GET();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(JSON.parse(payload.data[0].messages_json)).toEqual([
      expect.objectContaining({ role: "user", content: "你好，你是谁" }),
      expect.objectContaining({ role: "assistant", content: "你好，我是纸鸢。" }),
    ]);
  });

  it("FIX-16 applies the same protocol boundary to legacy rows and durable memory in detail and list", async () => {
    const messages = [
      { role: "user", content: "请解释示例", timestamp: "2026-10-28T00:00:00.000Z" },
      { role: "assistant", content: "<think>FIX16_HISTORY_PRIVATE</think>正常结论。\n```xml\n<note>代码原样保留</note>\n```", timestamp: "2026-10-28T00:00:01.000Z" },
      { role: "assistant", content: '<｜DSML｜tool_calls><invoke name="read_file"></invoke></｜DSML｜tool_calls>', timestamp: "2026-10-28T00:00:02.000Z" },
    ];
    boundaries.get.mockResolvedValue({ ...session, messages_json: JSON.stringify(messages) });
    boundaries.list.mockResolvedValue([{ ...session, messages_json: JSON.stringify(messages) }]);
    const detail = await import("@/app/api/sessions/[id]/route");
    const list = await import("@/app/api/sessions/route");
    const outputs: string[] = [];
    for (const durable of [false, true]) {
      boundaries.postgresConfigured.mockReturnValue(durable);
      boundaries.load.mockResolvedValue(messages.map((message) => ({ ...message, createdAt: message.timestamp })));
      const detailResponse = await detail.GET(new Request("http://localhost/api/sessions/131"), { params: Promise.resolve({ id: "131" }) });
      const listResponse = await list.GET();
      const detailBody = await detailResponse.json();
      const listBody = await listResponse.json();
      expect(detailResponse.status).toBe(200);
      expect(listResponse.status).toBe(200);
      for (const raw of [detailBody.data.messages_json, listBody.data[0].messages_json]) {
        const projected = JSON.parse(raw);
        expect(projected).toHaveLength(2);
        expect(projected[1].content).toBe("正常结论。\n```xml\n<note>代码原样保留</note>\n```");
        expect(raw).not.toContain("FIX16_HISTORY_PRIVATE");
        expect(raw).not.toContain("DSML");
        outputs.push(projected[1].content);
      }
    }
    expect(new Set(outputs).size).toBe(1);
  });
});
