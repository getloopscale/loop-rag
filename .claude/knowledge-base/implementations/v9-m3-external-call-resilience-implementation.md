---
slug: v9-m3-external-call-resilience
milestone_id: M3
roadmap: ROADMAP-v9.md
date: 2026-07-27
plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md
span: 88a3edea..HEAD
promise: IMPLEMENTATION_COMPLETE
---

# v9-M3 — External-call resilience — implementation summary

## Goal, restated

Before this milestone the repository had **zero circuit breakers** against ~17 external
provider families, with retry layers nested three deep. Under a provider brownout the
failure mode was **latency collapse, not load shedding** — every caller kept retrying into
a provider that was already failing, multiplying the load exactly when it could least be
served, and burning metered tokens on each retried attempt.

## Route taken — and its cost

Three agents ran this milestone; the first two were interrupted mid-flight. All drove TDD
by hand rather than through the `ralph-loop` halt-loop, so **no `.progress-{slug}.json`
exists** and `run_validation.py` **SKIPped four checks**: `progress_schema`,
`checkpoint_consistency`, `wiring_triad`, and `coverage`.

The `wiring_triad` SKIP is the one that matters — that gate exists so wiring is
*"independently re-verified, never self-reported"* (`cycle-implement.md`). It is also
broken on this repo regardless (issue #137). Wiring below was hand-verified. A reviewer
should treat it as **claimed, then spot-checked**, not gate-proven.

## Tasks

| Task | Commit | What landed |
|---|---|---|
| T0.1 | `88a3edea` | `CONNECTOR_SYNC_SEND_OPTIONS` — the repo's only unguarded enqueue; `retryDelay: 30` + backoff |
| T0.2 | `54a3d5d7` | `/v1/answers` request deadline + eager `c.req.raw.signal`; typed 504 `deadline_exceeded` |
| T0.3 | `f7ef3004` | SDK default per-attempt timeout in `buildRequest` |
| T1.1 | `5fddc2b8` | Shared failure classifier; promoted the existing `withTimeout` |
| T1.2 | `1458a5b7` | Per-provider outcome metrics recorder |
| T2.1 | `44c20861` | Breaker port + `cockatiel` adapter + bounded registry |
| T2.2 | `8fa02af4` | **OpenAI LLM wired through the breaker end to end — the Goal metric** |
| T3.1 | `d4ef7874`, `7e5a4a6c` | Per-SDK audit; breaker on the remaining three providers; worker recorder |
| T3.2 | `93059c23` | Declared attempt budget, proven by test |

Also in span: `c286a79e` (line budget), `c284dc3b` (fixed #145 — see below), and two CI
commits (`60782630`, `7b35fe87`) authored outside this milestone.

## The Goal metric — independently re-run, not accepted as reported

`packages/api/tests/integration/resilience/breaker-openai.test.ts`, re-run by the
orchestrator: **4 passed**. The assertions are substantive, not presence checks:

> **Caveat on that verification, added after review.** One passing run is weaker evidence
> than it looked. The cross-validation reviewer measured this file at **5 failures in 14
> isolated runs (~36%)** — SQLSTATE 23503 from the shared seed/TRUNCATE harness, not from
> the breaker. So "I re-ran it and it passed" was luck-dependent; the honest claim is that
> **when it passes, it passes for the right reasons** (the assertions below are real), and
> that the flake is attributable to a pre-existing lane-wide race, not to M3. Attribution
> was established rather than assumed: `seed-corpus.ts` is untouched in the span, and the
> pre-M3 file `answers-pg.integration.test.ts` flakes at the same ~33%. Tracked as
> reopened issue #105 and as #146.

| Line | Assertion |
|---|---|
| `:192` | circuit reaches `open` under sustained failure |
| `:197` | **`vendor.calls()` unchanged after the shed** — the Goal metric |
| `:210` | ~~`openai:rejected_by_breaker` counted~~ — **this one IS a presence check** (see below) |
| `:219` | **exactly one** probe admitted after cooldown (half-open) |
| `:222` | state returns to `closed` |
| `:237` | a shed request costs **zero** upstream calls |
| `:251` | breaker is **per tenant** — another workspace's circuit is untouched |

**The `:210` row was wrong, and mutation proved it.** This summary listed every assertion
above as "substantive, not presence checks". The tests reviewer removed the per-shed-call
metric recording (mutant M5) and **all 39 tests stayed green** — `:210`'s `> 0` is an OR
across two code paths and cannot see per-rejection recording being dropped. The other rows
survived their mutants: notably M2 (breaker rejects but still calls the vendor — the
blueprint's named anti-pattern) **killed 8 tests**, so `vendor.calls()` at `:197`/`:237` is
genuinely load-bearing and the Goal metric is real. One row of six was a presence check I
asserted was not.

It runs real HTTP → real `/v1/answers` handler → real answer pipeline → real
`createOpenAILlmProvider` → real `cockatiel` → real Postgres. The only double is the vendor
HTTP client, which the plan mandates (there is no `OPENAI_API_KEY` in this environment, and
a breaker test must inject failure anyway).

A second test closes the gap the Goal test alone leaves: because the Goal test injects
`llmProvider`, it proves provider↔breaker but not that `app.ts` wires **its own** registry.
The companion test uses no explicit provider and asserts `registry.for('openai','default')`
was called and returned 429.

## Two findings that outrank the code

**1. The plan's classifier sketch would have made the breaker inert.** `LlmProviderError`
wraps the vendor error in `cause`, so reading only the top level classified *every real
provider failure* as `terminal` — not retried, not counted — **with every unit test green**.
A breaker that never counts a failure never opens. Pinned by a RED test over a wrapped
OpenAI 503.

**2. `cockatiel` answers the question the entire reference corpus could not.** Every breaker
in the corpus guards cheap, repeatable calls; none addressed probing in half-open when the
probe **costs money and is non-idempotent**. `cockatiel` does not reject excess callers — it
**parks** them on `state.decision.promise` (`CircuitBreakerPolicy.js:193-197`). One paid call
while the verdict is pending; a failed probe sheds the parked callers without a second paid
call. The implementing agent initially assumed rejection, read the source, and rewrote the
assertion to the verified contract.

## Corrections to the plan's premises — measured, not assumed

The per-SDK audit read `node_modules`, and **two of the plan's premises were wrong**:

- **The stripe idempotency hazard does not apply.** The orchestrator warned that
  `maxRetries: 0` would silently disable idempotency-key generation, extrapolating from
  `stripe-node/src/RequestSender.ts:361`. Verified in the installed source: `openai
  client.js:607` and `anthropic client.js:806` gate the key on
  `idempotencyHeader && method !== 'get'` — **not** on `maxRetries > 0`. The warning was the
  right hypothesis to test, but it was a hypothesis.
- **Q3's hypothesis was wrong**: `cohere-ai` does retry, and is the **only** one of the three
  that **caps** `Retry-After` (60s). OpenAI and Anthropic honour it uncapped.

| axis | openai@6.42.0 | anthropic@0.105.0 | cohere-ai@8.0.0 |
|---|---|---|---|
| default attempts | 3 | 3 | 3 |
| honours `Retry-After` | yes | yes | yes |
| **capped** | **no** | **no** | **yes, 60s** |
| coupled behaviour on `maxRetries:0` | none | none | none |

With that established, all four sites migrated and **`executeWithBackoff` reached zero
callers and was deleted** — verified: the file is gone, and the sole remaining mention
(`anthropic-llm-provider.ts:169`) is a comment recording the removal.

## A regression this milestone caused and fixed

`c284dc3b` — the CHANGELOG assertion in `graphrag-excision.contract.test.ts` sliced to the
**literal** `## [0.0.0-rc.88]`, so it went red the moment v9-M2 actually shipped as rc.89,
punishing the release it was written to protect, and would have re-broken at every release
after. **No gate caught it because `/review` runs BEFORE the release commit exists** — the
release-time CHANGELOG rewrite falls outside every pre-merge gate's window. Rewritten to
scan any `### Removed` block, and **mutation-tested**: deleting `seedrandom` turns it red,
so it is load-bearing rather than tautological. Issue #145.

## Suite counts, reconciled

| Lane | Before | After | Δ |
|---|---|---|---|
| api | 1525 | **1585** (1582 + 3 todo), 147 files | +60 |
| core | 915 | **978**, 127 files | +63 |
| sdk | 72 | **83** | +11 |
| mcp | 80 | **81** | +1 |
| `pnpm -r typecheck` | 0 | **exit 0 ×4** | — |

Re-run independently by the orchestrator, matching the implementer's figures.

## Declared gaps — carried into review, not rounded away

1. **The threshold is NOT calibrated.** Q2 remains open **by design**: ADR D4 forbids
   choosing a threshold before the measurement exists, and T1.2's recorder is what will
   eventually produce it. The shipped defaults are documented as *starting points*. The
   roadmap's Top Risk #1 (a breaker opening under normal load) is mitigated by "cheap to
   change, loud when wrong" — env-overridable — **not** by having found the right number.
   No claim of measurement appears anywhere in the code.
2. **Streaming is unguarded** on both chat providers. A stream's success is only knowable at
   the end, so `execute()` cannot render a verdict it does not have. Declared in code,
   commit and CHANGELOG rather than half-guarded.
3. **Per-tenant keying is partial, and this entry originally overstated it.** It said "Chat
   *does* key per tenant". **That is false and was corrected by the wiring reviewer.** Only
   the main completion passes `workspaceId` (`answers.ts:266`). Three production call sites
   on the *same guarded provider* omit it — `llm-grader.ts:63`, `llm-grader.ts:89`,
   `llm-query-rewriter.ts:27` — so within a single `self_check`/`corrective` request the
   completion uses `openai:<tenant>` while grader and rewriter use the shared
   `openai:__unknown__`. One noisy tenant can open that circuit and deny grading to **every**
   tenant, which is verbatim the counter-example `breaker-registry.ts:6-11` was written to
   reject.
   Embedder circuits are separately per-provider: `EmbedOptions` carries no tenant, and
   adding a field nothing populates would be per-tenant keying in name only. The concurrency
   reviewer narrowed that one — what can actually open an embedder circuit (429/5xx/socket
   codes) are shared-API-key conditions, so shedding globally there is correct rather than a
   leaked blast radius.
4. **`wiring_triad` never ran** (see § Route taken), and is broken on this repo (#137).
5. **Coverage is unmeasurable** — no `test:coverage` script exists (#140).
6. **One unidentified single-test flake** in the core integration lane: one run reported
   `1 failed`, the implementer did not capture which test, and 4 subsequent runs were clean.
   Not claimed as identified. Separate from the known `connectors.contract` flake (#144).
7. **BREAKING, deliberate:** `maxRetries` / `initialBackoff` / `maxBackoff` removed from both
   embedder factories in `@usetheo/rag` — they configured the deleted layer.
8. **File growth — this entry originally understated `app.ts` by more than 3×.** It said
   "732→751 (+19)". The pre-milestone baseline is **688** (`git show 88a3edea~1`, and the
   plan's own Baseline Context agrees), so real growth is **688→751 = +63** (numstat 71/8).
   "732" was a mid-milestone snapshot taken after T1.2, not the baseline. Caught by the
   cross-validation reviewer. `worker.ts` 1074→1091 (+17) is correct. Both files were
   already over the 500-line budget before this milestone.

## Gates

`run_validation.py` — **exit 0 (PARTIAL)**: 4 PASS, **0 FAIL**, 4 SKIP, 2 WARN, 1 N/A.
WARNs are `acceptance_criteria` (39 criteria needing human evidence) and `code_quality`
`PASS_WITH_CAVEATS` with cap `symbol_fab_unverifiable_typescript`. No hard cap fired.

## Cross-references

- Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md`
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/v9-m3-external-call-resilience-blueprint.md`
- Roadmap amendments: `ROADMAP-v9.md` § M3 (post-discover, and scope/advisory)
- Cycle: `.claude/rules/cycle-implement.md`
