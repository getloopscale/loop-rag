# Review: v8-m3-verdict-fork

**Date:** 2026-07-14
**Reviewers (spawned agents):** 3 — verdict-adversary (right-sized for a decision milestone), cross-validation, tests
**Findings:** 0 BLOCKER, 0 HIGH, 2 MEDIUM (both fixed), 4 LOW/INFO
**Verdict:** READY_TO_MERGE

## Why 3 agents (not 6)

M3 is a DECISION milestone — one ADR + one file-reading test + a roadmap annotation, no production code. Per
`rules/loop-engine-convention.md` (smallest tool that does the job) and FAANG-level right-sizing, the review
that matters is an ADVERSARIAL challenge to the verdict (confirmation-bias check — roadmap risk 2) plus
plan-vs-impl cross-validation and a correctness check on the structural gate. A 6-agent code review on a doc
slice would be ceremony, not rigor.

## Verdict rationale

The verdict-adversary — briefed to CHALLENGE, not rubber-stamp — concluded the ADR's **CONDITIONAL GO is
evidence-faithful, NOT confirmation bias**: disconfirming evidence is genuinely first and complete, the
strongest NO-GO case is stated and fairly rebutted (declining a clean GO, default unchanged, core question
INCONCLUSIVE), there is no overclaim, and the M6 relax gate is genuinely triple-gated (size + advantage + M8
answer-quality-must-not-contradict — the proxy alone can never fire the relax). It independently verified the
load-bearing citation (v7-M7 `router_gs=0.3667 vector_gs=0.7167`) is cited EXACTLY, not softened.

Cross-validation confirmed 4/4 ROADMAP-v8 M3 DoD items satisfied, both MUST-FIX edge cases absorbed in code, the
gate green (3/3), Coverage Matrix 5/5, no plan drift. The tests reviewer independently constructed the failure
cases and proved EC-1 (heading ordering) + EC-2 (repo-root) are genuinely enforced, marker-count == 3 is robust,
and there is no test theatre or silent-skip trap.

The 2 MEDIUM findings were **honesty completeness gaps in the ADR** — fixed proactively (they make the verdict
MORE honest, which is the entire point of a disconfirming-first decision milestone).

## MEDIUM findings + resolutions (both fixed)

| ID | Agent | Finding | Resolution |
|---|---|---|---|
| V8M3-ADV-02 | verdict-adversary | M1's "factoid strata not regressed" guard is VACUOUS — both router and vector score 0.00±0.00 on `local_fact`/`multi_hop`; "no regression from a floor of zero" proves nothing about factoid harm at scale (and hints at a gold-coverage gap). The ADR repeated it as a passing guard without disclosing it measured nothing. | Added Disconfirming #6: the guard is vacuous + the gold-coverage hint; softened the Confirming M1 bullet to drop "factoid strata not regressed" as a claim. |
| V8M3-ADV-03 | verdict-adversary | M1's 0.38±0.27 (n=3) has std ≈71% of the mean; lower band (~0.11) barely clears the 0.10 GO margin — the ADR framed M1 as cleaner than the band supports. | Added Disconfirming #7 (M1 is near-margin, marginal in isolation); rewrote the Confirming M1 bullet to state M1 counts ONLY in conjunction with M2's trend, never alone. |

## LOW / INFO (addressed or accepted)

- V8M3-ADV-07 (LOW): "M4/M5/M6 valuable regardless" over-justifies M5 (genuinely GO-branch-contingent — it
  re-opens a v7-M4 NO-GO). FIXED: added a note to the ADR's M5 scope row that M5 is more GO-contingent than
  M4/M6 and its value collapses first if M8 falsifies the core question.
- TESTS-EC1-02 (LOW): the test docstring said "Disconfirming contains substring confirming" — true only
  case-insensitively; the guard relies on the `## ` prefix + capital C. FIXED: docstring made precise.
- TESTS-THEATRE-01 (LOW): the hollow-but-well-shaped-ADR gap — accepted + delegated to this verdict-adversary
  review, which DID read the 5 disconfirming items for substance (and found the 2 MEDIUMs above). Covered.
- Cross-validation INFO: the plan's Deep-Dives prose says `../../../../` (4 up); the implementation correctly
  uses 5 up. The impl caught + documented the off-by-one; the plan is frozen post-implementation (editing it is
  a cycle anti-pattern), so the erratum stays noted in the impl summary. No code defect.

## Cross-validation summary

- ROADMAP-v8 M3 DoD: 4/4 satisfied. Plan tasks T1.1+T2.1 implemented (commit `afaebda`). Coverage Matrix 5/5.
  Plan drift: none (CONDITIONAL GO is the roadmap-sanctioned borderline branch, M3 risk 1).

## Quality gates summary

- M3 structural gate: **3 passed** (`pnpm exec vitest run --config vitest.integration.config.ts v8-m3`), re-run post-fix.
- Contract suite: **892 passed**, 0 type errors. Lint: clean.
- code-quality: **PASS (100)**.
- Wiring triad (doc milestone): the structural test is the caller/observable; ADR consumed by the M4-M6 roadmap
  annotations; the committed ADR + green gate are the runtime evidence.

## Spawned agents (audit trail)

- `.claude/agents/review-v8-m3-verdict-fork-2026-07-14/findings/verdict-adversary.yaml`
- `.claude/agents/review-v8-m3-verdict-fork-2026-07-14/findings/cross-validation.yaml`
- `.claude/agents/review-v8-m3-verdict-fork-2026-07-14/findings/tests.yaml`

## Handoff decision

**READY_TO_MERGE** → proceed to `/release` (rc.79; flips ROADMAP-v8 M3 `[x]`).
