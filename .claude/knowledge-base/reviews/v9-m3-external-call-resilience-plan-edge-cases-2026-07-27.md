# Edge Case Review — v9-m3-external-call-resilience (implementation plan)

Date: 2026-07-27
Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` (v1.0)
Tasks analyzed: 9 (T0.1, T0.2, T0.3, T1.1, T1.2, T2.1, T2.2, T3.1, T3.2)
Cases found: 11 (EDGE: 4, NEGATIVE: 7 | MUST FIX: 4, SHOULD TEST: 4, DOCUMENT: 3)

> **Filename note.** The conventional path `{slug}-edge-cases-{date}.md` was already taken by the **discovery**
> cycle's report (`/discover-edge-cases`, same slug, same day). This file is the **cycle-plan** phase-2 review
> of the implementation plan; the two are different artifacts over different documents and neither supersedes
> the other.
>
> **Scope note.** This plan *is* about resilience, so SKILL.md § Anti-Patterns item 5 ("disguised complexity —
> let's add retry + circuit breaker + fallback") does not apply. Every fix below is a threaded field, an `if`,
> a counter, or a test. No new module is proposed.

---

## MUST FIX

### EC-1: The per-workspace breaker key (ADR D2) is unreachable from the provider — `GenerateOptions` carries no `workspaceId`

- **Affected task:** T2.1 (registry API), T2.2 (wiring), T3.1 (rollout)
- **Kind:** NEGATIVE (the plan's own pseudo-code cannot be implemented as written)
- **Family:** State / Integration
- **Scenario:** T2.2's pseudo-code wires
  `createOpenAiLlmProvider({..., resilience: registry.for('openai', workspaceId)})` at the composition root.
  `workspaceId` is **not in scope there**. Two independent facts block it:
  1. The LLM provider is constructed **once at app construction**, not per request —
     `packages/api/src/server/app.ts:380` (`const llmProvider = selectLlmProvider(...)`), inside
     `buildPipelineDeps` (declared `:350`, invoked `:619`). There is no request context at that point.
  2. Even at call time the provider cannot see the tenant: `GenerateOptions`
     (`packages/core/src/domain/llm-providers/types.ts:17-30`) declares only `model`, `temperature`,
     `maxTokens`, `signal`. `packages/core/src/domain/pipeline/answer.ts:49-53` builds it field-by-field and
     does **not** copy `workspaceId` — even though `QueryOptions.workspaceId` exists
     (`packages/core/src/domain/pipeline/types.ts:106`) and `answers.ts:341` already populates it.
- **Impact:** Implemented literally, D2 silently degrades to a **global per-provider breaker** — the exact
  alternative D2 considered and rejected — reintroducing the failure mode D2 exists to prevent: one tenant's
  exhausted quota or malformed prompts open the circuit for every tenant. The degradation is silent; nothing
  fails to compile if the implementer simply drops the second argument.
- **Suggested fix:** Inject the **registry** rather than a resolved breaker, and add `workspaceId?: string` to
  `GenerateOptions` (and the embedder's options), copied through in `answer.ts` alongside `signal`; the
  provider then resolves `registry.for('openai', opts.workspaceId ?? 'unknown')` per call.

### EC-2: The plan names the wrong composition root, pointing the implementer at a file that constructs nothing

- **Affected task:** T1.2, T2.2, T3.1 (each lists `packages/api/src/server.ts` under `#### Files to edit`)
- **Kind:** NEGATIVE (imprecise file target in the Baseline Context)
- **Family:** Integration
- **Scenario:** The embedder → retriever → pipeline chain is built in `packages/api/src/server/app.ts`:
  `buildPipelineDeps` at `:350`, `selectLlmProvider` at `:380`, `createAnswerPipeline` at `:397`, invoked at
  `:619`. `packages/api/src/server.ts` performs no provider construction.
- **Impact:** An implementer following `#### Files to edit` opens the wrong file, finds nothing to wire, and
  either improvises a second wiring path or places the breaker somewhere that violates `architecture.md §2`'s
  composition-root rule. It also makes two Baseline Context rows wrong, which `/plan-confidence` scores as
  fabricated.
- **Suggested fix:** Replace `packages/api/src/server.ts` with `packages/api/src/server/app.ts` in the
  Baseline Context table and in the `#### Files to edit` blocks of T1.2, T2.2 and T3.1 — keeping
  `packages/api/src/worker.ts`, which is a genuine second composition root.

### EC-3: "Unknown shape → terminal" silently disables **both** retry and the breaker for any unmatched vendor error

- **Affected task:** T1.1 (classifier), consumed by T2.2 and T3.1
- **Kind:** NEGATIVE (unrecognised input)
- **Family:** Format / Input
- **Scenario:** T1.1's deep dive makes the default branch `terminal`, justified as "an unrecognised error must
  not silently trip a circuit". That is correct for the breaker and **wrong for retry** — the same function
  answers both questions (that is ADR D7's whole point). If a vendor exposes its status somewhere the
  classifier does not look (`err.response.status` rather than `err.status`, or a `cause` chain), a genuine 503
  is classified `terminal`: never retried, never counted. The repo cannot rule this out by inspection, because
  `openai` is a `peerDependency` and `@anthropic-ai/sdk` / `cohere-ai` are `optionalDependencies`
  (`packages/core/package.json`), so the classifier cannot `instanceof`-check vendor error classes and must
  match structurally.
- **Impact:** A **silent availability regression**. Today `executeWithBackoff` retries every non-abort failure
  (`execute-with-backoff.ts:50-65`), so a mis-shaped 503 gets 3 attempts. After this change it would get 1, and
  the breaker would never open either — strictly worse than the status quo, and invisible because no test
  covers a shape nobody anticipated. This is the "swallowed error" class `error-handling.md §5` names.
- **Suggested fix:** Add an `unclassified` outcome to T1.2's **recorder** (not to the classifier's return
  type) and increment it on the default branch, so the blind spot is a visible counter rather than silence;
  assert it stays zero for one real recorded error object from each of the three vendor SDKs.

### EC-4: The kill switch is read at construction, so the emergency lever needs a redeploy

- **Affected task:** T2.1
- **Kind:** NEGATIVE (operational failure path)
- **Family:** Timing / Permission
- **Scenario:** T2.1's deep dive describes `LOOPKNOWLEDGE_BREAKER_ENABLED=false` as returning "a pass-through
  policy". Read once when the registry is constructed at app startup, flipping it requires restarting every
  replica — during the very incident the switch exists to end.
- **Impact:** The `## Drawbacks & Risks` table names the kill switch as the last-resort mitigation for the
  milestone's **Top Risk #1** (a mis-calibrated breaker opening under normal load and causing the outage it
  was meant to prevent). A mitigation that requires a redeploy is not available during an in-progress outage,
  which makes the plan's own risk register optimistic — a Rule 3 problem, not just an ergonomics one.
- **Suggested fix:** Evaluate the flag **per `execute()` call** (a single env read, or a read cached with a
  short TTL), and add a test asserting the breaker becomes pass-through **without** reconstructing the
  registry.

---

## SHOULD TEST

### EC-5: Reading `c.req.raw.signal` eagerly materialises the `Request` before the handler parses the body

- **Affected task:** T0.2
- **Kind:** EDGE (ordering at a boundary)
- **Suggested test:** `test_answers_reads_signal_before_body_parse_without_breaking_validation` — assert that
  a request with a **malformed JSON body** still returns the existing typed 400 unchanged after the eager
  `.signal` read is introduced.
  - Why: T0.2 correctly requires the eager read (the controller is created lazily at
    `@hono/node-server` `dist/index.mjs:117`, and the `outgoing.on('close')` handler at `:591-592` is a no-op
    when it was never created). But that read runs `getRequestCache()`, which constructs the `Request` from
    the incoming stream at `:116-123` — ahead of the handler's own body parse. The shared cache makes this
    safe in principle; the test pins it, because a regression turns every malformed-body 400 into something
    else.
  - NEGATIVE companion: assert the **specific** existing error code, not merely that the request fails
    (`testing.md §4.1`).

### EC-6: A breaker-open during ingest is permanent, because `INGEST_SEND_OPTIONS` pins `retryLimit: 0`

- **Affected task:** T3.1 (OpenAI embeddings rollout)
- **Kind:** NEGATIVE (interaction between two individually-correct decisions)
- **Suggested test:** `test_embedder_breaker_rejection_leaves_the_document_recoverable` — with the embeddings
  circuit open, run an ingest job and assert the document lands in a state a later retry or reconciler can
  pick up, and that the failure surfaces as a **typed** breaker error rather than a generic one.
  - Why: `packages/api/src/server/queue/queue.ts:67-68` pins `retryLimit: 0` for `ingest_document` —
    deliberate, because ingest carries its own idempotency. Combined with a breaker that rejects for the whole
    cooldown, a **transient** provider brownout becomes a **permanent** document failure with no job-level
    retry to recover it. Neither decision is wrong alone; the interaction is created by this plan.
  - Boundary note: ingest outbox + reconciler is `ROADMAP-v9.md §"M6"`'s declared scope (plan ADR D8), so the
    action here is to assert recoverability and record the interaction — not to build the reconciler.

### EC-7: Promoting `withTimeout` must not weaken Tavily's never-throws contract

- **Affected task:** T1.1
- **Kind:** NEGATIVE (invariant regression during a move)
- **Suggested test:** `test_tavily_search_still_returns_empty_array_on_every_failure_path` — assert `[]`
  (never a throw) across four paths: pre-aborted caller signal, timeout fired, non-2xx response, malformed
  JSON.
  - Why: `packages/core/src/domain/web-search/tavily-web-search.ts` documents "NEVER throws from `search` —
    every failure path resolves to `[]` (ADR D4)", and the plan's Baseline Context marks that invariant
    load-bearing. T1.1 deletes the private helper and imports a shared one; if the promoted version differs in
    the pre-aborted case (the private one short-circuits *before* calling `withTimeout`, at
    `tavily-web-search.ts:101`), the contract breaks silently. The plan says existing tests must pass
    unchanged — this makes the specific invariant explicit rather than assuming the suite covers all four.

### EC-8: Adding a deadline dep to `AnswersRoutesDeps` must not force the SSE sibling to change

- **Affected task:** T0.2
- **Kind:** EDGE (shared type at a module boundary)
- **Suggested test:** `test_answers_stream_route_compiles_and_behaves_unchanged` — regression assertion that
  the streaming route requires no new dep and its abort behaviour is unchanged.
  - Why: `packages/api/src/server/handlers/answers-stream.ts:40` imports both `AnswerRequestSchema` and
    `AnswersRoutesDeps` from `answers.ts`. T0.2 adds a deadline field to that deps type; if it is added as
    **required**, the stream route stops compiling and the task's "parity, not disruption" framing is
    violated. The plan says "with a default" — this test pins it.

---

## DOCUMENT

### EC-9: T0.1's spaced `connector_sync` retries interact with M6's TTL-less `syncing` claim

- **Kind:** NEGATIVE (cross-milestone interaction)
- **Accepted risk:** `ROADMAP-v9.md §"M6"` records that the connector sync claim sets `status=syncing` with no
  TTL and no reaper, so a dead worker traps the connection. T0.1 does **not** make this worse: pg-boss already
  retries `connector_sync` twice today — that is precisely the defect T0.1 fixes — and T0.1 only **spaces**
  those retries, which if anything gives a stuck claim more time to clear. Recorded so a reviewer does not read
  "we added retries to connector_sync" and conclude the claim hazard is newly introduced. Claim TTL + reaper
  remains M6's declared bullet (plan ADR D8).

### EC-10: `AbortSignal.any` is safe for the published SDK — verified, not assumed

- **Kind:** EDGE (runtime-version boundary of a published artifact)
- **Accepted risk:** none — checked rather than assumed, and recorded so it is not re-litigated in review.
  T0.3's pseudo-code merges signals inside `looprag-sdk`, which declares `engines: {node: '>=20.6.0'}`
  (`packages/sdk/package.json`). `AbortSignal.any()` shipped in Node 20.3.0 and `AbortSignal.timeout()` in
  Node 17.3, so both are available across the entire supported range. No polyfill and no `engines` bump is
  needed.

### EC-11: `app.ts` (688 LoC) and `worker.ts` (1030 LoC) are already over the file-size budget

- **Kind:** EDGE (pre-existing overage at files the plan must touch)
- **Accepted risk:** `architecture.md` sets a 500-LoC budget; both composition roots already exceed it, and
  EC-2's correction routes more wiring into `app.ts`. The plan's Global DoD already declares these
  pre-existing and forbids growing them materially. Recorded here so `/review` does not attribute the overage
  to this milestone, and so the implementer keeps the additions to wiring lines rather than logic.

---

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T0.1 | 0 | 1 | 0 | 0 | 1 |
| T0.2 | 2 | 1 | 0 | 2 | 0 |
| T0.3 | 1 | 0 | 0 | 0 | 1 |
| T1.1 | 0 | 2 | 1 | 1 | 0 |
| T1.2 | 0 | 0 | 0 | 0 | 0 |
| T2.1 | 0 | 2 | 2 | 0 | 0 |
| T2.2 | 0 | 1 | (EC-1, EC-2 shared) | 0 | 0 |
| T3.1 | 0 | 2 | (EC-1, EC-2 shared) | 1 | 0 |
| T3.2 | 1 | 0 | 0 | 0 | 0 |
| cross-cutting | 0 | 0 | 0 | 0 | 1 |

**Coverage check:** every task touching an input boundary has at least one EDGE **and** one NEGATIVE case
considered. Two tasks have neither, with reason: **T1.2** (metrics recorder) takes internally-produced inputs
and its only boundary is the injected logger/tracer, a lens the plan already covers with
`recorder_never_throws_when_the_sink_fails` plus an atomic-counter concurrency test; **T3.2** is test-only and
introduces no production boundary.

**Verdict:** PLAN NEEDS ADJUSTMENT

Four MUST FIX items must be absorbed before `/plan-confidence` is re-run. Two are structural — as written the
plan's own pseudo-code cannot be implemented (EC-1) and three of its `#### Files to edit` blocks point at a
file that constructs nothing (EC-2). The other two are honesty gaps: each would ship a mitigation that reads
as present in the plan but does not work when it is needed (EC-3, EC-4).
