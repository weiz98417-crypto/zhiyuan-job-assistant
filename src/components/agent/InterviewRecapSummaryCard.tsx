"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, ClipboardCheck } from "lucide-react";
import type { InterviewSessionState } from "@/types";
import { bandBadge } from "@/lib/agent/knowledge/registry/band-labels";
import { clipGapItem, compactReviewFromState } from "@/lib/agent/interview-recap-compact";

const REVIEW_FIELDS: Array<["effectiveEvidence" | "stateVerdict" | "mainGaps" | "betterStructure", string]> = [
  ["effectiveEvidence", "有效证据"],
  ["stateVerdict", "表现判定"],
  ["mainGaps", "主要缺口"],
  ["betterStructure", "更好的回答结构"],
];

/**
 * 票27 F20：复盘卡片只展示三态判定 + 主要缺口前 2 条；
 * rubric 四段全文收进「查看完整复盘」展开，卡片高度受控。
 */
export default function InterviewRecapSummaryCard({
  state,
  className = "",
}: {
  state?: InterviewSessionState;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  if (state?.status !== "completed") return null;
  const compact = compactReviewFromState(state);
  if (!compact.hasFullReview && !compact.gapItems.length && !compact.stateLines.length) return null;
  const topGaps = compact.gapItems.slice(0, 2);
  const reviewNodes = (state.questionGraph || []).filter((node) => {
    const review = node.score?.review;
    return Boolean(review?.effectiveEvidence || review?.mainGaps || review?.stateVerdict || review?.betterStructure);
  });
  const hasDetail = reviewNodes.length > 0 || Boolean(state.recap);

  return (
    <div className={`mb-3 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 space-y-2 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)]">
          <ClipboardCheck size={12} />
          面试复盘
        </p>
        {hasDetail ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs text-[var(--color-primary)] hover:underline"
            aria-expanded={expanded}
          >
            {expanded ? "收起完整复盘" : "查看完整复盘"}
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {compact.stateLines.length ? (
          compact.stateLines.map((line) => (
            <span
              key={line}
              className="inline-flex items-center rounded bg-[var(--color-surface)] border border-[var(--color-border)] px-1.5 py-0.5 text-xs text-[var(--color-text-soft)]"
            >
              {line}
            </span>
          ))
        ) : (
          <span className="text-xs text-[var(--color-muted)]">三态判定：本轮未标记「不会 / 没说清 / 简历没写」</span>
        )}
      </div>

      {topGaps.length ? (
        <div className="text-xs text-[var(--color-text-soft)] space-y-1">
          <p className="text-[var(--color-muted)]">
            主要缺口（前 {topGaps.length} 条{compact.gapItems.length > topGaps.length ? `，共 ${compact.gapItems.length} 条` : ""}）
          </p>
          <ol className="list-decimal pl-4 space-y-1">
            {topGaps.map((gap, index) => (
              <li key={index} className="leading-relaxed line-clamp-2">{clipGapItem(gap)}</li>
            ))}
          </ol>
        </div>
      ) : null}

      {expanded ? (
        <div className="max-h-[420px] overflow-y-auto border-t border-[var(--color-divider)] pt-2 space-y-3">
          {state.recap?.overallVerdict ? (
            <section>
              <p className="text-xs font-medium text-[var(--color-primary)] mb-1">复盘摘要</p>
              <p className="text-xs text-[var(--color-text-soft)] leading-relaxed">{state.recap.overallVerdict}</p>
            </section>
          ) : null}
          {reviewNodes.map((node, index) => {
            const review = node.score?.review;
            if (!review) return null;
            return (
              <section key={node.id} className="space-y-1">
                <p className="text-xs font-medium text-[var(--color-text)]">
                  第 {index + 1} 题
                  {typeof node.score?.overallBand === "number" ? ` · ${bandBadge(node.score.overallBand)}` : ""}
                </p>
                <p className="text-xs text-[var(--color-muted)] leading-relaxed line-clamp-2">{node.question}</p>
                {REVIEW_FIELDS.map(([key, label]) => {
                  const value = review[key];
                  return value ? (
                    <p key={key} className="text-xs text-[var(--color-text-soft)] leading-relaxed whitespace-pre-wrap">
                      <span className="text-[var(--color-text)]">{label}：</span>
                      {value}
                    </p>
                  ) : null;
                })}
              </section>
            );
          })}
          {state.recap?.nextPracticePlan?.length ? (
            <section>
              <p className="text-xs font-medium text-[var(--color-primary)] mb-1">下一步</p>
              <ul className="list-disc pl-4 space-y-1 text-xs text-[var(--color-text-soft)]">
                {state.recap.nextPracticePlan.map((item, index) => <li key={index}>{item}</li>)}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
