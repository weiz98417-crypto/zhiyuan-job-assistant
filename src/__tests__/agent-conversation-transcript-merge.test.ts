import { describe, expect, it } from "vitest";
import { mergeServerTranscript, type MergeableMessage } from "@/lib/agent/transcript-merge";

describe("optimistic user message with images", () => {
  it("merges the local optimistic request with the server transcript copy even when images are stripped", () => {
    const timestamp = "2026-12-11T10:43:00.000Z";
    const local: MergeableMessage[] = [{ role: "user", content: "帮我评估一个JD：", timestamp, images: ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"] }];
    const server: MergeableMessage[] = [{ itemId: "msg_1", role: "user", content: "帮我评估一个JD：", timestamp: "2026-12-11T10:43:02.000Z" }];
    const merged = mergeServerTranscript(local, server);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ role: "user", itemId: "msg_1" });
  });

  it("still matches when the server re-encoded the images", () => {
    const timestamp = "2026-12-11T10:43:00.000Z";
    const local: MergeableMessage[] = [{ role: "user", content: "帮我评估一个JD：", timestamp, images: ["data:image/png;base64,AAAA"] }];
    const server: MergeableMessage[] = [{ itemId: "msg_2", role: "user", content: "帮我评估一个JD：", timestamp: "2026-12-11T10:43:01.000Z", images: ["data:image/jpeg;base64,ZZZZ"] }];
    expect(mergeServerTranscript(local, server)).toHaveLength(1);
  });

  it("keeps two genuinely different requests in the same minute", () => {
    const timestamp = "2026-12-11T10:43:00.000Z";
    const local: MergeableMessage[] = [{ role: "user", content: "帮我评估一个JD：", timestamp, images: ["data:image/png;base64,AAAA"] }];
    const server: MergeableMessage[] = [{ itemId: "msg_3", role: "user", content: "帮我评估另一个岗位", timestamp: "2026-12-11T10:43:05.000Z" }];
    expect(mergeServerTranscript(local, server)).toHaveLength(2);
  });
});
