# Review: graphrag-v6-m4-gate

**Date:** 2026-07-12
**Reviewers (spawned agents):** 1 fresh-eyes (driver code + live-verdict honesty, `a9d67fd5f14464d62`, two rounds) + my own empirical eval-only replay
**Findings:** driver code READY_TO_MERGE (2 INFO); live verdict **GO_IS_HONEST** (1 INFO caveat — closed empirically)
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v6 M4 — reopen the global-sensemaking GO/NO-GO gate with the LLM extractor. Plan
`.claude/knowledge-base/plans/graphrag-v6-m4-gate-plan.md` (SHIPPABLE 99.2), blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m4-gate-blueprint.md`. Commits `e863300`…
→ `e473ee3` (plan) → `0e65214` (pre-existing fixes) → `7932c07` (T0.1 driver) → `116a96a` (header polish)
→ `245225c` (reports-at-end + 60min timeout) → `2f8e56d` (TF.1 live GO recorded) → `f547c2a` (errored counts).

## The result — GO

The live gate ran over **real Postgres + real OpenAI** (8 docs → LLM extraction single-pass → 11
communities via deterministic Louvain seed '42' → 10 community reports): `strategy:'global'`
global_sensemaking recall_at_k = **0.3667** vs **0.0000** for both baselines, no `local_fact` regression,
multi_hop ok → **VERDICT: GO** (computed by the shipped `computeGateVerdict`, not forced). This reopens
the v5 M2 NO-GO with exactly the documented reopen trigger (LLM extractor + entity-rich corpus).

## Cross-validation — clean

The driver faithfully mirrors the v5 M2 live gate driver, swapping ONLY the extractor (heuristic →
`createLlmGraphExtractor`, real OpenAI) + corpus/dataset (synthetic → real M3) + audit path (Rule 9 — the
gate mechanism is reused, not reinvented). All ADRs honored: ADR-M4-1 (mirror+swap), ADR-M4-2 (live-only,
gated on PG+OpenAI), ADR-M4-3 (asserts a valid verdict, not a forced GO), ADR-M4-4 (single-pass under the
throttle, config recorded). Coverage Matrix 6/6.

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| INFO (code) | the M4 audit embedded `verdict.report` which hardcodes a v5-M2 title (shared `computeGateVerdict`, correctly reused per Rule 9) | `116a96a` — relabel that one line at embed time without forking the shared fn |
| INFO (code) | tests/** not covered by `tsc` (pre-existing repo convention) | acknowledged; the two `0e65214` fixes target `src/`-tree files that ARE typecheck-covered |
| HIGH-equiv (verdict honesty) | is the GO an artifact of crashed baselines (0.00 from `mean([])`) vs a genuine miss (`mean([0,0,0])`)? | **Closed empirically** — an eval-only replay against the seeded DB (query embeddings only) recorded `evaluated=7, errored=0, error_samples=[]` for ALL 3 configs; verdict + recall reproduced exactly. Baselines' 0.00 is a genuine STRUCTURAL miss. Driver now writes these counts; current audit annotated. |
| — | (pre-existing) M0 port-widening broke `graph-extractor.test.ts` tsc + `extract-stage.test.ts` lint | `0e65214` — `SyncGraphExtractor` (LSP-clean) + named `GraphEdgeInput` import; core contract suite 833/833, 0 type errors |

## Reviewer's independent GO verification (`a9d67fd5f14464d62` → GO_IS_HONEST)

1. **GO computed correctly** — `globalGS > bestGS` strict `>`, no epsilon on the primary win; `0.3667 > 0.0` is a genuine strict win (the `1e-9` epsilon is only on the `≥` no-regression guards).
2. **Baselines 0.00 = structural, not crash** — three lines: the retrievers' fail-close-to-`[]` code; cross-config consistency (one seeded DB / embedder / process; global's 0.3667 proves shared infra healthy); v5 M2 prior-art corroboration. **Now also proven directly:** `errored=0` for all configs.
3. **local_fact no-regression honest AND discriminating** — v5 M2 recorded `local_fact: REGRESSED` → NO-GO, proving the guard fails when it should; M4 is `ok`.
4. **0.37 is a valid GO** — the DoD is a relative structural win, not an absolute threshold.
5. **Not rigged (Rule 3)** — committed M3 corpus + gold; single-pass `maxGleanings=0` (the least-favorable/cheapest setting — a rigged run would max gleaning); deterministic seed '42'; config recorded.

## Evidence (100% functional)

- Live gate: 1/1 pass, real PG + real OpenAI, ~15 min; audit written with GO + per-config recall + errored counts + config.
- Empirical honesty replay: `evaluated=7, errored=0` per config; GO + 0.3667 reproduced.
- Core contract suite: 833/833, 0 type errors; typecheck exit 0; lint 0 errors.
- DB state proving the retrievable global set is real: 4 level-0 communities with embedded reports covering the corpus documents.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, zero open HIGH. GO is honest and empirically verified. Delivered on
`develop` (main-merge/tag is the Rule-4 human-gated step). **GO → M5** (prove GQSR 0→>0 on the real corpus
+ document the `strategy:'global'` default-posture recommendation).

## Spawned agents (audit trail)

- `a9d67fd5f14464d62` — driver code review (READY_TO_MERGE) + live-verdict honesty (GO_IS_HONEST), resumed via SendMessage.
