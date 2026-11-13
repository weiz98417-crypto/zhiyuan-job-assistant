// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ChatSession } from "@/types";
import InterviewRecapReview from "@/app/interview/InterviewRecapReview";

afterEach(() => cleanup());

function session(id: number, status: string, score = 3, recap = false): ChatSession {
  return {
    id,
    title: "模拟面试",
    updatedAt: "2026-11-13T06:00:00Z",
    messages: [],
    interviewState: {
      planSnapshot: {
        jdSnapshot: { company: "某公司", role: "产品经理" },
        resumeSnapshot: { title: "简历" },
        source: { jdId: 1, resumeId: "r1" },
        snapshotId: "snapshot-12345678",
        createdAt: "2026-11-13T05:00:00Z",
        focusAreas: [],
        mode: "realistic",
      },
      status,
      questionGraph: [{
        id: "q1", kind: "main", question: "请介绍一个项目", answerTurnIds: ["t1"],
        score: { overall: score }, createdAt: "2026-11-13T05:10:00Z",
      }],
      transcript: [{ id: "t1", role: "user", content: "我做过一个项目", questionNodeId: "q1", createdAt: "2026-11-13T05:10:00Z" }],
      rebindHistory: [],
      ...(recap ? {
        recap: {
          generatedAt: "2026-11-13T06:00:00Z", overallVerdict: "整体扎实，细节可再补。",
          strengths: ["结构清楚"], weaknesses: ["缺量化"], nextPracticePlan: ["补数字"], sourceTurnIds: ["t1"],
        },
      } : {}),
    },
  } as unknown as ChatSession;
}

it("票28 F21：进行中会话标注「进行中 · 暂无复盘」且不显示评分；已完成会话照常显示评分与复盘", () => {
  render(<InterviewRecapReview sessions={[session(1, "active"), session(2, "completed", 3, true)]} onOpenSession={() => {}} />);
  expect(screen.getByText("进行中 · 暂无复盘")).toBeTruthy();
  expect(screen.getByText("已完成")).toBeTruthy();
  expect(screen.getByText("整体扎实，细节可再补。")).toBeTruthy();
  // 进行中卡片不再显示评分 → 只有已完成卡片出现一次「基础 · 2/4」
  expect(screen.getAllByText("基础 · 2/4")).toHaveLength(1);
});

it("暂停/中止同样不显示完成态评分", () => {
  render(<InterviewRecapReview sessions={[session(1, "paused")]} onOpenSession={() => {}} />);
  expect(screen.getByText("已暂停 · 暂无复盘")).toBeTruthy();
  expect(screen.queryByText("基础 · 2/4")).toBeNull();
});
