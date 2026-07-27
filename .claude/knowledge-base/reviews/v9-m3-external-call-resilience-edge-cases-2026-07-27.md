# Discover Edge Case Review — v9-m3-external-call-resilience

Date: 2026-07-27
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/v9-m3-external-call-resilience-plan.md` (v1.0)
Research questions analyzed: 9
Edge cases found: 9 (MUST FIX: 3, SHOULD TEST: 4, DOCUMENT: 2)

Method: every Fase A command declared in the plan was **executed** against the clones under
`.claude/knowledge-base/references/` before this review was written. Edge cases below are grounded in what
those commands actually returned, not in speculation.

> **CORRECTION (2026-07-27, post-execute — Unbreakable Rule 3).** **EC-1 below is substantially WRONG and is
> retracted.** It was written after globbing only `*.unit.test.ts`. `/discover-execute` found
> `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.integration.test.ts` (11 KB),
> which covers **all four** transitions explicitly — `closed→open` (`:100-113`), `open→half-open` after cooldown
> (`:115-127`), `half-open→open` on probe failure (`:129-148`, `:195-214`), `half-open→closed` on probe success
> (`:150-167`, `:216-232`), plus per-key isolation (`:82-96`) and window expiry (`:66-81`). The 3-state breaker
> is **well tested**, not "almost entirely untested". What survives of EC-1 is only the narrow, still-true
> observation that the *unit* test file covers one fallback path — and the plan edit it produced (report
> per-transition coverage rather than a prose summary) remains useful, so the v1.1 plan change is kept. The
> lesson is recorded rather than erased: **a glob narrower than the question is how a false gap gets
> manufactured.**

## MUST FIX

### EC-1: Q4's primary test source does not test what Q4 asks — **RETRACTED, see correction above**

- **Affected question:** Q4 (tests — "how is *open → half-open* proven by an automated test?")
- **Family:** Method / Interpretation
- **Scenario:** The plan names two nango breaker test files. Executed:
  `.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.unit.test.ts` is **29 lines and
  contains exactly one `it()`** — `'execute runs fn when getState redis fails'` — which asserts the
  *redis-unavailable fallback*, not any state transition. The 3-state breaker
  (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:66,76,117,126` — OPEN /
  HALF_OPEN / re-open-on-probe-failure) is therefore **almost entirely untested** in its own repo. The richer
  file, `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.unit.test.ts:31,39,60,87,93`,
  does test open/close/counter-reset — but that breaker is 2-state (`'healthy' | 'unhealthy'`, see
  `.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:2`) and **has no
  half-open at all**.
- **Impact:** `/discover-execute` would either report a thin single-source answer or, worse, blur the two
  breakers together and claim half-open is tested when it is not — feeding M3 a fabricated pattern for a DoD
  bullet that explicitly says *"não basta existir a classe"*.
- **Suggested fix:** In Q4's Fase B, require the answer to state per-transition test coverage
  (`closed→open`, `open→half-open`, `half-open→closed`, `half-open→open`) and to record **`no test found in
  any reference`** for any transition nobody covers — that null result is the answer, per D3.

### EC-2: superglue was budgeted as a null-result corroborator but actually ships a third breaker

- **Affected question:** Q1 (techniques — breaker granularity/state machine); knock-on to D1 time budget
- **Family:** Scope / Reference path
- **Scenario:** The plan gives composio + superglue a **combined 0.5h breadth-only** budget and explicitly
  anticipates "an explicit *absent in composio/superglue* row". Executed: composio is indeed null (its only
  `circuit` hits are the phrase "short-circuit" in
  `.claude/knowledge-base/references/composio/ts/packages/core/test/tools/requestOptions.test.ts:171,272`), but
  **superglue has a real breaker** — `.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts:63,75,141,166,181-182`
  with a `consecutiveFailures >= 3 → "disabled"` rule, persisted per-org, reset only on a manual test
  (`:270`). It is a genuinely *different third design*: no half-open, no auto-recovery timer, human-in-the-loop
  reset.
- **Impact:** 0.5h shared with composio under-funds the only source that gives Q1 its third independent
  datapoint and its clearest granularity signal (per-org, not per-host). Under-budgeting risks superglue being
  BLOCKED on budget and Q1 landing two-source instead of three.
- **Suggested fix:** In D1, split the 0.5h into `superglue 0.5h` (named Q1 source) and `composio 0.25h`
  (null-result confirmation only), raising the total budget to 9.25h.

### EC-3: Q2's named Anthropic hotspot is a helper utility, not the core retry path

- **Affected question:** Q2 (techniques — what vendor SDK retry does that a shared layer must absorb)
- **Family:** Reference path / Interpretation
- **Scenario:** The plan names `.claude/knowledge-base/references/anthropic-sdk/src/internal/utils/backoff.ts`
  and asks D2 to read it end-to-end as a primary. Executed: the file is 40 lines and its own docstring says it
  *"mirrors the jitter the core client applies to its own retry timeout"* — it belongs to the **helper client**
  (`.claude/knowledge-base/references/anthropic-sdk/src/lib/helper-client.ts`), not to the SDK's real retry
  loop. The Q2 grep returned **1 hit** there versus **27** in
  `.claude/knowledge-base/references/anthropic-sdk/src/client.ts`.
- **Impact:** Reporting `backoff.ts` as "Anthropic's retry policy" would misstate exactly the behaviour M3
  proposes to switch off with `maxRetries:0` — i.e. it would mis-price the milestone's own Top Risk #2.
- **Suggested fix:** Reorder Q2's hotspots so `anthropic-sdk/src/client.ts` (`shouldRetry` /
  retry-timeout calculation) is the primary end-to-end read and `internal/utils/backoff.ts` is labelled a
  *helper-client corroborator*, not the core policy.

## SHOULD TEST

### EC-4: nango's two breakers disagree by design — a merged synthesis would be wrong

- **Affected question:** Q1, Q9
- **Suggested halt-loop checkpoint:** Before closing Q1 or Q9, assert the answer reports **each breaker
  separately** with its substrate and its state set — Redis-backed 3-state with `failureThreshold` /
  `windowSecs` / `cooldownDurationSecs` / `autoResetSecs`
  (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts:17-19,42-44`) versus
  in-process 2-state health-check-driven
  (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts:2,36-50`). If the
  answer contains a single merged "nango does X" row, re-iterate (1 retry max). Two breakers in one repo with
  different state machines is a **trade-off to record**, not an inconsistency to resolve (D3).

### EC-5: Q3 has a fourth source the plan does not list

- **Affected question:** Q3 (deadline/AbortSignal propagation)
- **Suggested halt-loop checkpoint:** If Q3's four named files yield fewer than two independent datapoints on
  *per-attempt vs total-call* deadline semantics, permit citing
  `.claude/knowledge-base/references/composio/ts/packages/core/test/tools/requestOptions.test.ts:171,272`
  (pre-aborted-signal short-circuit behaviour) as an additional source rather than marking Q3 single-source.
  Note the grep counts already measured: `mcp-typescript-sdk/src/shared/protocol.ts` = 60 hits (rich),
  `stripe-node/src/RequestSender.ts` = 10, but both `openai-node/src/internal/request-options.ts` and
  `anthropic-sdk/src/internal/request-options.ts` = **3 hits each** (thin — the signal handling likely lives in
  `client.ts`, so follow it there before declaring the question exhausted).

### EC-6: Q7's pg-boss defaults may be documented rather than coded

- **Affected question:** Q7 (job-runner retry semantics)
- **Suggested halt-loop checkpoint:** If the `retryLimit|retryDelay|retryBackoff` grep over
  `.claude/knowledge-base/references/pg-boss/src/` returns no default *values* (only option plumbing), the
  question is NOT exhausted — read `.claude/knowledge-base/references/pg-boss/docs/` before marking it BLOCKED.
  pg-boss is the queue theo-rag actually runs; a BLOCKED Q7 removes the arithmetic base for the
  attempt-multiplication finding the milestone needs.

### EC-7: Q6's null result must be established by an argued search, not one grep

- **Affected question:** Q6 (build vs adopt — breaker dependency census)
- **Suggested halt-loop checkpoint:** Before recording "no reference declares a breaker dependency", assert the
  search covered **both** `package.json` dependency blocks **and** import statements in the breaker source
  files themselves (a vendored/inlined breaker would not appear in `package.json`). Record the exact commands
  run in the blueprint so the null result is reproducible (D3 requires the search that established the
  absence). Note: the clones carry **no `node_modules/`**, so transitive false positives are not a risk here.

## DOCUMENT

### EC-8: reference clones are un-pinned in the plan

- **Accepted risk:** The plan cites paths without recording which commit was read. All ten clones are real git
  repos and resolvable today — nango `36e6462` (2026-07-03), stripe-node `b8e8c23` (2026-06-22), openai-node
  `7c35bcd` (2026-06-22), anthropic-sdk `ab700dc` (2026-06-18), superglue `93ca941` (2026-07-01), composio
  `a3e58a4` (2026-07-03), pg-boss `2f44efd` (2026-05-01), bullmq `3fe7cb1` (2026-06-02), inngest-js `f126ac7`
  (2026-06-04), mcp-typescript-sdk `e12cbd7` (2026-03-30). The risk (a later `git pull` invalidating a
  `path:line` citation) is real but cheap to neutralise: the blueprint header should record these SHAs. This is
  a one-line blueprint addition, not a plan rewrite — hence DOCUMENT, not MUST FIX.

### EC-9: every breaker in the prior art guards a cheap, fast, mostly-idempotent call — ours are not

- **Accepted risk:** The three breakers found guard webhook delivery
  (`.claude/knowledge-base/references/nango/packages/webhooks/lib/circuitBreaker.ts`), log shipping
  (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts`) and Slack
  notifications (`.claude/knowledge-base/references/superglue/packages/core/notifications/notification-service.ts`).
  All are sub-second, cheap, and safely repeatable. theo-rag's protected calls are LLM completions and
  embeddings: seconds-to-minutes, metered per token, and **not** safely repeatable — which is exactly what
  makes a half-open *probe* expensive and load-bearing. No reference in scope answers "how do you probe safely
  when the probe costs money and is non-idempotent". The blueprint MUST carry this as a named applicability
  caveat rather than transplanting thresholds calibrated for webhooks onto LLM calls. Adding a new reference
  project to close this gap is out of bounds for this review (anti-pattern #1) — it is a seed for the next
  discovery, and a decision the M3 plan must make with its own ADR.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|---|---|---|---|---|
| Q1 | 3 | 1 (EC-2) | 1 (EC-4) | 1 (EC-9) |
| Q2 | 1 | 1 (EC-3) | 0 | 0 |
| Q3 | 1 | 0 | 1 (EC-5) | 0 |
| Q4 | 2 | 1 (EC-1) | 0 | 1 (EC-9) |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 1 | 0 | 1 (EC-7) | 0 |
| Q7 | 1 | 0 | 1 (EC-6) | 0 |
| Q8 | 0 | 0 | 0 | 0 |
| Q9 | 2 | 0 | 1 (EC-4) | 1 (EC-8) |

(EC-8 and EC-9 are cross-cutting and counted against the questions they most affect.)

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — three MUST FIX items (EC-1, EC-2, EC-3). All three are
one-line-per-item edits to existing questions/ADRs; none requires a new phase, a new reference project, or a
new research question. The Coverage Matrix, the 9-question budget and the four-corner mapping are unaffected.
