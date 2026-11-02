"use client";

import { useState } from "react";
import AgentChat from "@/components/agent/AgentChat";
import { AnalystCanvas } from "@/components/agent/AnalystCanvas";
import type { AgentMessage } from "@/types";

const history: AgentMessage[] = Array.from({ length: 30 }, (_, index) => ({
  role: index % 2 ? "assistant" : "user",
  content: "流式布局历史" + index + "\n" + "可滚动的项目背景、行动和证据。".repeat(45),
  timestamp: "2026-11-02T00:00:00.000Z",
}));

export default function LayoutFixture() {
  const [chunks, setChunks] = useState(0);
  const [running, setRunning] = useState(false);
  const [canvas, setCanvas] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const messages: AgentMessage[] = [...history, { role: "assistant", content: "流式最新回复\n\n" + "本次增量输出与证据。\n\n".repeat(chunks + 1), timestamp: "2026-11-02T00:00:00.000Z" }];
  return <div className="fixed inset-0 z-[70] flex min-h-0 min-w-0 flex-col bg-[var(--color-bg)]">
    <div className="flex shrink-0 flex-wrap gap-2 p-2">
      <button onClick={() => setRunning(true)}>开始流式</button>
      <button onClick={() => setChunks(current => current + 10)}>下一片段</button>
      <button onClick={() => setCanvas(true)}>查看分析</button>
      <output aria-label="片段数量">{chunks}</output>
    </div>
    <div className="flex min-h-0 flex-1">
      {(!canvas || !maximized) && <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <AgentChat currentSessionId={999999} messages={messages} streaming={running} phase={running ? "responding" : null} onSend={async () => {}} onStop={() => setRunning(false)} emptyState={null} />
      </div>}
      {canvas && <AnalystCanvas payload={{ kind: "report", title: "布局证据", blocks: { a: "仅用于隔离应用的分析面板与焦点验收。" } }} maximized={maximized} onMaximize={() => setMaximized(current => !current)} onClose={() => { setCanvas(false); setMaximized(false); }} />}
    </div>
  </div>;
}
