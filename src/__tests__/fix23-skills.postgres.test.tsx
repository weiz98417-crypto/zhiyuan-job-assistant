// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createPostgresFixture, type PostgresFixture } from "./helpers/postgres-fixture";
import EditSkillsDialog from "@/components/profile/EditSkillsDialog";

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ userId: "fix23-skills" }), verifyTokenVersion: async () => undefined }));
let fixture: PostgresFixture;
const skills = [{ name: "SQL", proficiency: 0, evidence: ["本人确认"], source: "manual" as const }];
beforeAll(async () => {
  fixture = await createPostgresFixture();
  await fixture.database.query("INSERT INTO users(id,username,password_hash,display_name,status) VALUES('fix23-skills','fix23-skills','synthetic','Owner','active')");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
afterAll(async () => { await fixture?.close(); });

it("persists an explicit unlock and zero proficiency through the profile HTTP boundary, while cancellation writes nothing", async () => {
  const { PUT, GET } = await import("@/app/api/data/profile/route");
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    writes.push(JSON.parse(String(options.body)));
    return PUT(new Request("http://localhost/api/data/profile", options));
  });
  const onClose = vi.fn();
  render(<EditSkillsDialog open skills={skills} onClose={onClose} onSaved={() => undefined} />);
  fireEvent.click(await screen.findByTitle("已锁定 — 点击解锁"));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(writes).toHaveLength(0);
  expect((await fixture.database.query("SELECT * FROM profiles")).rows).toHaveLength(0);
  cleanup();
  render(<EditSkillsDialog open skills={skills} onClose={onClose} onSaved={() => undefined} />);
  fireEvent.click(await screen.findByTitle("已锁定 — 点击解锁"));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  const saved = (await fixture.database.query("SELECT data_json FROM profiles WHERE user_id='fix23-skills'")).rows[0];
  expect(JSON.parse(saved.data_json).skills).toEqual([{ ...skills[0], source: "auto" }]);
  const read = await (await GET()).json();
  expect(read.data.data.skills).toEqual([{ ...skills[0], source: "auto" }]);
});
