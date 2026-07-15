# Implementation summary — v8-m3-verdict-fork (ROADMAP-v8 M3)

**Date:** 2026-07-14 · **Branch:** develop · **Plan:** `knowledge-base/plans/v8-m3-verdict-fork-plan.md` (SHIPPABLE_WITH_CAVEATS)

## Goal

Ship the v8 GO/NO-GO verdict ADR consolidating M1+M2 (disconfirming-evidence-first) and annotate ROADMAP-v8
M4-M6 with the branch, gated by an executable structural check.

## Commits

| Task | Commit | What |
|---|---|---|
| T1.1 + T2.1 | `afaebda` | ADR 0006 (CONDITIONAL GO, disconfirming-first) + ROADMAP-v8 M4-M6 branch annotation + `v8-m3-verdict-adr.integration.test.ts` structural gate |

> A doc milestone (ADR + roadmap annotation + one file-reading test). Per `rules/loop-engine-convention.md`, a
> ralph-loop for a 2-task doc slice is an anti-pattern; the cycle-implement TDD discipline (RED → GREEN →
> validation) was executed directly, committed atomically.

## The verdict (CONDITIONAL GO)

Consolidating M1 (community-hit 0.38±0.27 vs vector 0.00, GO-leaning) + M2 (advantage grows across 4→8→16,
R²=0.832, no crossover): **CONDITIONAL GO** — take the thin GO-path (M4-M6 build) because the proxy signal is
real, consistent, and grows with scale; but treat the core "beats vector on ANSWER QUALITY at TRUE scale"
question as INCONCLUSIVE. M6's relax stays fail-closed / per-collection / size-gated AND gated on M8's
answer-quality validation; the production `strategy:'global'` default is UNCHANGED. The ADR states the
DISCONFIRMING evidence FIRST (roadmap risk 2, anti-confirmation-bias): proxy≠answer-quality; v7-M7 recall_at_k
still favors vector; 4–16 docs is not true scale; router accuracy 50%; 3 points can't fix the functional form.

## TDD (RED → GREEN, executed)

- **RED:** `v8-m3-verdict-adr.integration.test.ts` (3 cases) written first → all 3 failed (ADR absent, roadmap
  markers absent).
- **GREEN:** wrote ADR 0006 → the 2 ADR cases went green (after fixing the repo-root path depth — EC-2 proven
  in practice); annotated ROADMAP-v8 M4-M6 → the 3rd case (marker count == 3) went green. **3/3 pass.**

## Wiring triad per task (doc milestone)

| Task | (a) Caller / observable | (b) Boundary test | (c) Runtime metric |
|---|---|---|---|
| T1.1 ADR 0006 | the structural test IS the caller (reads + asserts the ADR); consumed by M4-M6 roadmap annotations | `v8-m3-verdict-adr.integration.test.ts` (disconfirming-first, citations resolve) | n/a (decision doc — the test is the observable gate) |
| T2.1 roadmap annotation | ROADMAP-v8 M4-M6 objectives carry the branch marker | same test (marker count == 3) | n/a |

## Automated proof

- M3 structural gate: **3 passed** (`pnpm exec vitest run --config vitest.integration.config.ts v8-m3`).
- Contract suite: **892 passed** (125 files), 0 type errors. Lint clean.
- code-quality: **PASS (100)** — no dead code / symbol fabrication / orphan exports.

## Edge cases absorbed (from `/edge-case-plan`)

- **EC-1 (MUST FIX):** "Disconfirming" contains the substring "confirming" — a bare `/confirming/i` search would
  self-match inside the disconfirming heading and defeat the anti-confirmation-bias gate. FIXED: the test matches
  FULL heading lines `## Disconfirming evidence` / `## Confirming evidence`. Proven: the test passes with the
  correct ordering and the collision is avoided.
- **EC-2 (MUST FIX):** repo-root path resolution from the integration-test cwd (`packages/core`). FIXED: resolve
  from the module URL (`../../../../../` = 5 dirs up to repo root). Proven: the initial 4-level depth failed
  (resolved to `packages/`), corrected to 5 → green.
- **EC-3 (DOCUMENT):** the test proves shape, not substance — `/review`'s domain agent reads the ADR for
  substance (no overclaim, fail-closed relax, proxy caveats present).

## Files touched

- `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` (NEW) — the decision ADR
- `packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts` (NEW) — structural gate
- `ROADMAP-v8.md` — M4/M5/M6 objectives annotated with the CONDITIONAL-GO branch (M0-M3 headers/checkboxes untouched)
- `CHANGELOG.md` — `[Unreleased] § Added`
