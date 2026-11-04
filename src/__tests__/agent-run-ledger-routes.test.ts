import { describe, expect, it } from "vitest";

describe("legacy Agent Run ledger mutation routes", () => {
  it("rejects direct status mutation and deletion", async () => {
    const route = await import("@/app/api/agent/runs/[id]/route");

    const patchResponse = await route.PATCH(new Request("http://localhost/api/agent/runs/run-1", { method: "PATCH" }), { params: Promise.resolve({ id: "run-1" }) });
    const deleteResponse = await route.DELETE(new Request("http://localhost/api/agent/runs/run-1", { method: "DELETE" }), { params: Promise.resolve({ id: "run-1" }) });

    expect(patchResponse.status).toBe(405);
    expect(patchResponse.headers.get("Allow")).toBe("GET");
    expect(deleteResponse.status).toBe(405);
  });

  it("rejects client-authored execution Step records", async () => {
    const route = await import("@/app/api/agent/runs/[id]/steps/route");

    const response = await route.POST(new Request("http://localhost/api/agent/runs/run-1/steps", { method: "POST" }), { params: Promise.resolve({ id: "run-1" }) });

    expect(response.status).toBe(405);
  });
});
