# 0048 - Production soft-gate vetoes demote resume proposals to advisory, never discard them

Date: 2026-11-11

## Status

Accepted

## Context

ADR-0041 established a graded factuality gate for resume artifacts: number provenance is deterministic and hard, faithfulness is an LLM judge and soft, and its decision text says "a low score demotes the proposal to advisory-only rather than blocking". Spec 24 repeats that semantics.

The implementation reused the Spec 15 scorer adapter without rewriting it, and in doing so carried the eval-layer veto discipline into the production verify position: `vetoFor()` returns a veto code whenever the judge's `fabricated` or `unsupported` array is non-empty, and both resume services treated any veto as grounds to **discard** the variant. When every variant was discarded the flow threw, so no draft artifact was ever created.

That zero-tolerance rule is deliberate — but it belongs to the eval stack. Spec 15 states the veto convention, and ADR-0042 acknowledges it ("fabricated-array non-empty → fail regardless of total"), while Spec 15 also states the eval layer runs on sample sets only and does not judge live production traffic. No ADR or spec authorised promoting it to a production hard discard.

The consequence was measured in an isolated full-lifecycle browser test: resume AI optimization failed 100% of the time through both entry points (the Agent tool and the /cv page), and `resume_edit_proposals` and `resume_drafts` stayed at zero rows, so the proposal approval/apply/rollback chain that already existed was never reachable.

Instrumenting the judge (its raw arrays were previously dropped inside `vetoFor()` and never persisted anywhere) produced the decisive evidence: **the judge was right**. Across reruns the flagged items were genuine fabrications — JD requirements written as the candidate's existing abilities ("熟悉 RAG 检索增强生成链路", "了解向量检索与 Prompt Engineering"), assistance promoted to ownership ("协同优化 bad case" → "能定义评测集与闭环机制"), and scope silently widened ("可阅读英文产品文档" → "与技术文档"). The failure was therefore not an over-strict judge but a generator that fabricated, combined with a production disposition that turned a correct judgement into total unavailability.

## Decision

1. **Production soft gate demotes, never discards.** In both resume production call sites (`resume-optimization-service`, `resume-generation-service`), a judge veto marks the variant `advisory` and prefixes its label 「仅供参考」, reusing the existing low-score demotion path. No variant is eliminated by the soft gate and the soft gate no longer throws.
2. **Judge detection is unchanged.** `vetoFor()` and the scorer prompts are untouched. The eval-layer veto convention (Spec 15, ADR-0042) is unchanged and still fails samples regardless of aggregate score.
3. **The deterministic hard gate keeps zero tolerance.** Number provenance still blocks untraceable content, still retries once with the violation list as feedback, and still leaves the section original on failure. Hard-gate-failed content never becomes a draft and therefore has no apply path.
4. **Advisory proposals require explicit informed confirmation to apply.** The apply action lists every flagged item before writing; the user must confirm. Flagged items are shown as "fragment — reason" when the judge supplied an item, and reason-only when it did not (the faithfulness scorer returns no item). Proposals are annotated, not silently pruned, so the user can distinguish fabrication from judge error.
5. **Placeholders are a closed whitelist and only mask numbers.** `[XX]`, `[XX: …]`, `[待补充]`, `[待确认]` are recognised deterministically, never by judge judgement. A placeholder standing in for a skill, tool or platform name is a violation and demotes the variant. Enabling quantified inference relaxes numeric values only — experiences, skills, responsibilities, companies and dates may never be added.
6. **The generator carries an evidence boundary that outranks the JD filter.** JD requirements select which existing experiences to emphasise; they may not be written as abilities the candidate has, assistance may not be promoted to ownership, and source scope may not be widened.
7. **Judge verdicts are persisted per variant.** Raw flagged items are stored in the draft's `factuality` field and logged before any elimination point, so the gate is auditable and a failure path cannot destroy its own evidence.

## Consequences

Resume optimization becomes usable again without weakening the anti-fabrication promise: detection is unchanged, the hard gate still blocks, and fabrication now reaches the user as an annotated, non-default proposal that requires informed confirmation rather than being either silently discarded or silently applied. Measured effect of the generator boundary on the same resume and JD: flagged items on the targeted variant fell from 21/14 to 4, and the generic variant reached zero flagged items with `advisory=false`.

The cost is that advisory proposals can contain fabricated statements, so the apply confirmation is load-bearing and must not be bypassed; a future change that lets advisory content apply without listing its flagged items would reopen the hole this ADR closes. Because the disposition now differs between the eval stack (fail) and production (demote), the two must not be re-merged by "reusing the adapter" — the seam is intentional and this ADR is the record of it.

Two related defects were fixed alongside and are worth remembering as a pattern: the resume section format guard rejected Markdown headings while every stored section begins with one (so faithful structure preservation could never pass), and the soft-gate failure message claimed "重试后仍失败" although the soft gate never retried. Fixing one gate exposed the next; both were only found by running the real flow end to end.
