# Edge Case Review — v9-m1-fail-fast-sem-postgres (implementation plan)

Date: 2026-07-26
Plan analyzed: `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md` (v1.0)
Tasks analyzed: 7 (T1.1, T1.2, T1.3, T2.1, T2.2, T3.1, T3.2)
Cases found: 19 across two independent passes (EDGE: 8, NEGATIVE: 11 | MUST FIX: 5, SHOULD TEST: 7, DOCUMENT: 7)
First pass: EC-1…EC-11. Second independent pass (see `# Addendum` at the foot): EC-12…EC-19.
All five MUST FIX entries live in the single `## MUST FIX` section below, including EC-12 from the addendum.

> **Not to be confused with** `v9-m1-fail-fast-sem-postgres-edge-cases-2026-07-26.md`, which reviews the
> *discovery* plan of the same slug. This file reviews the **implementation** plan produced by `/to-plan`.

Every claim below was verified against the working tree at `9a06fe4e` before being written. Where a suspected
risk turned out to be already-safe, it is recorded under DOCUMENT with the evidence rather than dropped —
recording a negative result is the point (Unbreakable Rule 3).

## MUST FIX

### EC-1: `process.exit(1)` truncates the refusal message on a pipe — the milestone's own defect, reintroduced

- **Affected task:** T1.3
- **Kind:** NEGATIVE (failure path)
- **Family:** Timing / Resource
- **Scenario:** The plan's boot handler is `bootServer().catch((e) => { logger.error(...); process.exit(1); })`.
  `createJsonLogger`'s default sink is `console.log` (`packages/api/src/server/shared/logger.ts:33`). When
  stdout is a **pipe** rather than a TTY — which is exactly the case under Docker, Kubernetes, CI, and the
  `spawn()` in T3.1 — Node's stdout writes are asynchronous. `process.exit()` terminates immediately and
  **discards buffered writes**. The refusal line can be lost precisely in the containerized context where it
  matters most.
- **Impact:** Highest-severity finding in this review, because it silently defeats the milestone's purpose.
  EST-1/SIS-2 rated the original defect high-risk *because `console.warn` gets discarded*; shipping a fix
  whose own error message gets discarded on a pipe reproduces the same class of failure one layer over. It
  also makes T3.1 case (a) flaky: the test asserts on that stdout line, so it would pass on a fast machine and
  fail under load.
- **Suggested fix:** Set `process.exitCode = 1` and let the event loop drain naturally instead of calling
  `process.exit(1)`; the boot path has nothing left running after the throw, so the process ends on its own
  with the buffer flushed. (If a hard exit is ever required, it must go inside the
  `process.stdout.write(line, cb)` callback.) Add a RED assertion to T1.3's static tests:
  `packages/api/src/server.ts` contains zero occurrences of `process.exit(` — replacing the existing
  "exactly one occurrence" assertion.

### EC-2: `pnpm start` has no `--env-file`, so the primary local-dev command breaks for every developer

- **Affected task:** T1.3 (and Coverage Matrix row 7, which claims the local-dev sweep was done)
- **Kind:** NEGATIVE (invalid/absent config in the normal dev flow)
- **Family:** Input / Permission
- **Scenario:** `packages/api/package.json` declares `"start": "tsx src/server.ts"` — **no** `--env-file`
  flag. Its siblings do have one: `"dogfood-run": "node --env-file=../../.env --import tsx ./dogfood/runner.ts"`
  and `"eval:v8-m4-cost": "node --env-file=../../.env --import tsx ./eval/ingest-cost-envelope.ts"`. A
  developer who keeps `LOOPKNOWLEDGE_PG_URI` in the repo-root `.env` (the documented convention that the other two
  scripts encode) and runs `pnpm --filter looprag-api start` gets **no** `LOOPKNOWLEDGE_PG_URI` in
  `process.env`. Today that silently boots in-memory; after this plan it refuses to boot.
- **Impact:** This is exactly M1's declared top risk 1 ("algum fluxo de desenvolvimento local depende hoje do
  boot silencioso sem Postgres"), and the plan's Coverage Matrix row 7 claims the sweep covered
  `dogfood/`, `eval/` and the vitest configs — it did not cover the `start` script itself. Every developer's
  primary command breaks on the first run after this merges, with a message that tells them to export a
  variable they believe they already set.
- **Suggested fix:** Change the script to `"start": "node --env-file-if-exists=../../.env --import tsx src/server.ts"`
  — matching the sibling scripts' convention, using the `-if-exists` variant (Node 22, already the declared
  runtime) so a missing `.env` is not itself a boot failure. Add the change to T1.3's `#### Files to edit` and
  add `packages/api/package.json` to that task's file list.

### EC-3: A URI with trailing whitespace or a trailing newline passes shape validation and fails obscurely later

- **Affected task:** T1.1
- **Kind:** NEGATIVE (malformed-but-close input)
- **Family:** Format / Input
- **Scenario:** The plan's schema is
  `z.string().min(1).refine(v => v.startsWith('postgres://') || v.startsWith('postgresql://'))`. A Kubernetes
  ConfigMap written with a YAML block scalar, a `.env` line with a trailing space, or a value pasted with a
  newline yields `"postgresql://u:p@h:5432/d\n"`. `startsWith` passes, so the guard approves it, and the
  malformed string reaches `new Pool({ connectionString })` — the exact handoff the plan's own D2 says must be
  protected, since `pg` will fail with a parse error far from the cause. The mirror case is worse: a value
  with **leading** whitespace fails `startsWith` and produces a message saying the value must start with
  `postgres://` — about a value that visibly does, which is a confusing message on a real operator mistake.
- **Impact:** Both halves of the pg-boss phantom-localhost trap the guard exists to close remain reachable
  through the most common real-world config-transport mistake.
- **Suggested fix:** Trim before validating and return the trimmed value:
  `z.string().transform(v => v.trim()).pipe(z.string().min(1).refine(...))`, and have
  `validateBootEnvironment` return the **trimmed** `pgUri` so the caller cannot re-introduce the untrimmed
  value. Add two RED cases to T1.1: a trailing-`\n` URI returns `{mode:'persistent'}` with the trimmed value,
  and a leading-space URI does too.

### EC-4: `console.log` and JSON share stdout, so a naive line parser in T3.1 throws before it finds the record

- **Affected task:** T3.1
- **Kind:** EDGE (valid output at its format boundary)
- **Family:** Format
- **Scenario:** After T1.3, stdout carries **mixed** content: `createJsonLogger` emits JSON lines, but the
  listening banner at `packages/api/src/server.ts:171` is a plain-text `console.log`
  (`looprag-api listening on http://127.0.0.1:${actualPort}`), and `setupGracefulDrain`'s logger adapter
  at `packages/api/src/server.ts:196-199` also emits plain text. T3.1's assertions scan stdout for a JSON
  record with `level === 'error'`. A `stdout.split('\n').map(JSON.parse)` throws on the first plain line.
- **Impact:** T3.1 is the milestone's proof; a parser that throws on well-formed output makes all three cases
  fail for a reason unrelated to the behaviour under test — and the natural "fix" under time pressure is to
  weaken the assertion to a substring match, which would silently abandon the DoD's "typed message, not just
  throws" requirement.
- **Suggested fix:** In T3.1's helper, parse defensively —
  `lines.flatMap(l => { try { return [JSON.parse(l)] } catch { return [] } })` — and assert over the resulting
  record array. State it explicitly in T3.1's `#### Deep Dives` so the implementer does not discover it by
  debugging.

### EC-12: the refusal / boot-failure log can echo the connection string, which carries a password

- **Affected task:** T1.1 (`BootConfigError` construction), T1.3 (the non-`BootConfigError` catch branch)
- **Kind:** NEGATIVE (dependency failure → secret disclosure into the log sink)
- **Family:** Permission / Format
- **Scenario:** `LOOPKNOWLEDGE_PG_URI` is `postgres://user:PASSWORD@host:5432/db`. Two paths put it on stdout.
  (a) T1.1's malformed-shape error: including the received value is the natural way to make a shape message
  actionable, and zod's `safeParse` issues are readily spread into a structured log payload. (b) T1.3's
  fallback `logger.error({ err: String(error) }, 'boot failed')` — the plan's own `## Failure scenarios`
  adds a row routing `queue.start()` / `ensureQueues()` failures into exactly this branch, and a
  `pg`/`pg-boss` bootstrap error can embed the connection configuration.
- **Impact:** Credentials written to the sink this plan deliberately makes durable and scraped. Strictly
  worse than today, where that path is an unstructured stderr stack trace nobody ingests. It also
  interacts with EC-1's fix: making the write reliable makes the leak reliable.
- **Suggested fix:** State the invariant in T1.1's `**Invariants.**` — *the validator never places the
  value of `LOOPKNOWLEDGE_PG_URI` in any message or field; it names the variable, never its content* — and log
  `error.message` + `error.stack` through a `redactUri()` one-liner in T1.3 rather than `String(error)`.
  Add one assertion to T3.1 case (a) and to the queue-failure row: no stdout line contains the password
  substring.

## SHOULD TEST

### EC-5: `ephemeral: false` passed explicitly must behave exactly like omitting it

- **Affected task:** T2.2
- **Kind:** EDGE (boundary of a valid tri-state: `true` / `false` / absent)
- **Suggested test:** `test_ready_reports_skipped_200_when_ephemeral_is_explicitly_false()` — call
  `createApp({ ephemeral: false })` and assert `200 {status:'ready', checks:{db:'skipped'}}`, identical to
  `createApp({})`. T2.1's `#### Deep Dives` asserts this equivalence in prose but no test pins it, and a
  future refactor to `if (ephemeral !== undefined)` would silently turn every explicit-`false` caller into a
  503.

### EC-6: The persistent path must be proven to construct a `Pool` only *after* the guard approves

- **Affected task:** T1.3
- **Kind:** NEGATIVE (ordering invariant under a failure)
- **Suggested test:** `test_no_pool_is_constructed_when_the_guard_refuses()` — extend T3.1 case (a) to assert
  that stdout/stderr contain **no** `pg`-originated connection error and that the process exits within a short
  deadline (< 2s), which is only possible if `new Pool()` was never constructed (a constructed pool with a
  bad URI would consume the 5s `connectionTimeoutMillis` at
  `packages/api/src/server.ts:71`). T1.3's static source-order assertion proves the *text* order; this proves
  the *runtime* order, which is what D2's pg-boss argument actually claims.

### EC-7: Ephemeral mode with a valid `LOOPKNOWLEDGE_PG_URI` also present — the two signals disagree

- **Affected task:** T1.1, T2.2
- **Kind:** EDGE (both inputs valid, in combination)
- **Suggested test:** `test_ephemeral_flag_wins_when_pg_uri_is_also_set()` at the integration level (T3.1),
  not only at the unit and contract levels. Spawn with **both** the real URI and the opt-in; assert readiness
  is 503 `db:'ephemeral'` even though a `Pool` was successfully constructed. The plan reasons about this case
  in three places (T1.1 edge cases, T2.1 edge cases, T2.2 edge cases) but tests it only in-process; the
  precedence rule is exactly the kind of thing that is correct at the handler and lost at the composition
  root, and this is the developer's most likely real configuration (URI in `.env`, flag exported ad hoc).

### EC-8: SIGTERM during ephemeral mode

- **Affected task:** T3.1
- **Kind:** NEGATIVE (cancellation mid-lifetime)
- **Suggested test:** `test_ephemeral_process_drains_on_sigterm()` — the plan's concurrency test covers SIGTERM
  only for case (c) (persistent). In ephemeral mode `pool` and `queue` are both `undefined`, so the
  `drainables` array built at `packages/api/src/server.ts:157-193` contains only the `server.close` entry.
  A restructure that assumes at least one queue/pool drainable would hang the shutdown here and nowhere else.
  Assert exit 0 within `SHUTDOWN_DEADLINE_MS`.

## DOCUMENT

### EC-9: Compose, Dockerfile and the integration workflow were swept and are all safe — record the result

- **Kind:** NEGATIVE (config absence in deployment surfaces)
- **Accepted risk:** none — this was verified, not assumed, and the finding is benign. The plan's Coverage
  Matrix row 7 claims a sweep of `dogfood/`, `eval/` and the vitest configs but does not name the deployment
  surfaces, which is where a missing variable would be most expensive. Verified at `9a06fe4e`:
  `docker-compose.yaml` sets `LOOPKNOWLEDGE_PG_URI: ${LOOPKNOWLEDGE_PG_URI:-postgresql://therag:therag@pgvector:5432/therag}`
  on the `api` service (with `depends_on: pgvector: condition: service_healthy`);
  `.github/workflows/integration.yml:57` exports it into `$GITHUB_ENV`; `scripts/deploy-dev.sh` runs against
  compose. All three keep booting. **Action:** widen Coverage Matrix row 7 to name these three surfaces and
  cite this verification, so a reader does not have to redo it.

### EC-10: The top-level `.catch` is boot-scoped, not process-scoped

- **Kind:** NEGATIVE (post-boot failure)
- **Accepted risk:** `bootServer()` resolves once `serve()` returns, so the `.catch` covers the guard,
  `queue.start()`, `ensureQueues()` and `queue.work()` registration — but **not** later throws from the
  webhook reconciler interval (`packages/api/src/server.ts:135-149`) or from a delivery handler. That is
  pre-existing behaviour, unchanged by this plan, and fixing it means adding a global
  `unhandledRejection` handler — a different concern with its own failure modes (Unbreakable Rule 11).
  **Action:** one sentence in T1.3's Deep Dives stating the catch is boot-scoped, so no reviewer reads the new
  handler as global coverage.

### EC-11: `worker.ts` deliberately does NOT honor the ephemeral opt-in

- **Kind:** EDGE (asymmetry between two entrypoints)
- **Accepted risk:** `packages/api/src/worker.ts:794-800` exits 1 without a pool **or** a queue, with no
  opt-in path. That is correct — a worker with no database has no jobs table to consume and nothing to write
  to, so an ephemeral worker is not a degraded mode but a no-op process. The asymmetry is intentional but
  undocumented, and the obvious "consistency" refactor (add the opt-in to the worker too) would be a
  regression. **Action:** record it in ADR 0008 (T1.2) as an explicit non-goal, one line.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 1 | 1 (EC-3) | 1 (EC-7, shared) | 0 |
| T1.2 | 1 | 0 | 0 | 0 | 1 (EC-11) |
| T1.3 | 0 | 3 | 2 (EC-1, EC-2) | 1 (EC-6) | 1 (EC-10) |
| T2.1 | 1 | 0 | 0 | 0 | 0 |
| T2.2 | 1 | 0 | 0 | 2 (EC-5, EC-7) | 0 |
| T3.1 | 1 | 2 | 1 (EC-4) | 2 (EC-6, EC-8) | 0 |
| T3.2 | 0 | 0 | 0 | 0 | 1 (EC-9) |

**Coverage check:** every task touching an input boundary has at least one EDGE and one NEGATIVE case
considered. T1.2 (ADR authoring) and T3.2 (file deletion) touch no runtime input boundary — for those the
NEGATIVE lens is applied to the *artifact* (a citation that does not resolve; a reference to the deleted script
that was missed), both of which the plan already carries as executable VERIFY commands.

**Two lenses, honestly applied.** The NEGATIVE lens produced the two most consequential findings (EC-1, EC-2),
and both are of the same family: the plan's fail-fast mechanism failing to be *observed*. That is not a
coincidence — this milestone's entire thesis is that an unobserved failure is the dangerous one, and the
review confirms that thesis applies to the fix as much as to the bug.

**Verdict:** PLAN NEEDS ADJUSTMENT — 4 MUST FIX items to absorb into v1.1. None of them changes the plan's
architecture, its ADRs, or its task decomposition: EC-1 and EC-3 are one-line implementation changes, EC-2
adds one file to T1.3's edit list, and EC-4 is a stated technique in an existing task's Deep Dives. The plan's
structure survives the review intact.

---

# Addendum — second independent pass (2026-07-26, cycle-plan Phase 2 resumption)

A second reviewer re-ran the two-lens checklist against the plan without reading the pass above, to test
whether the first pass was complete. It **independently reproduced EC-1 and EC-3** (same mechanism, same
suggested fix) — strong evidence both are real and not one reviewer's hobby-horse — and did not reproduce
EC-2 or EC-4, which are credited to the first pass alone. It found eight cases the first pass did not.
Numbering continues from EC-11. Every claim below was verified against the working tree at `9a06fe4e`.

## MUST FIX (addendum)

The addendum's single MUST FIX — **EC-12** (credential disclosure in the refusal /
boot-failure log) — is filed in the primary `## MUST FIX` section above, so the whole MUST-FIX list
lives in one place and `inject_must_fix.py` reads it in one pass.

## SHOULD TEST (addendum)

### EC-13: the integration-lane gate decides whether the milestone's headline negative test runs at all

- **Affected task:** T3.1
- **Kind:** NEGATIVE (missing precondition → the proof silently does not execute)
- **Suggested test:** `test_boot_guard_cases_a_and_b_run_without_a_database()` —
  `packages/api/tests/integration/_helpers/env.ts:36` exports
  `describeIntegration = describe.skipIf(!hasDb)`, gating on `LOOPKNOWLEDGE_PG_URI` in the **runner's** env. The
  plan does not say how `boot-guard.integration.test.ts` uses it. Cases (a) and (b) need no database and
  are the direct proof of the milestone; case (c) needs a real one. Wrapping the whole file skips (a) and
  (b) on any DB-less run; wrapping nothing makes (c) fail spuriously in local dev. Put (a) and (b) in a
  plain `describe` and only (c) inside `describeIntegration`, and say so in T3.1's
  `**Per-case mechanics.**`.

### EC-14: the spawned child must be invoked the way production invokes it, and must prove it actually booted

- **Affected task:** T3.1
- **Kind:** EDGE (the boundary between "the entrypoint under test" and "the entrypoint that ships")
- **Suggested test:** `test_boot_guard_child_actually_entered_the_boot_path()` — the plan spawns
  `process.execPath` with `['--import','tsx', SERVER_ENTRY]`; the shipped container runs
  `node_modules/.bin/tsx src/server.ts` (`packages/api/Dockerfile:66`). The boot block is gated by the
  string comparison ``import.meta.url === `file://${process.argv[1] ?? ''}` `` (`packages/api/src/server.ts:83`),
  which is sensitive to how the entry path is spelled. If the two disagree the child imports the module,
  boots nothing and exits 0 — case (a) then fails loudly on `exitCode === 1`, but (b) and (c) fail as a
  **port-wait timeout** whose diagnostic points at the network instead of at the guard. Assert the
  `looprag-api listening on …` line (`packages/api/src/server.ts:171`) before asserting any HTTP
  response, and spawn with the Dockerfile's command shape so the test proves the entrypoint that ships.

### EC-15: a boot failure that is not a `BootConfigError` must keep its stack

- **Affected task:** T1.3
- **Kind:** NEGATIVE (dependency failure → observability regression)
- **Suggested test:** `test_boot_failure_that_is_not_a_config_error_logs_message_and_stack()` — the plan's
  fallback is `logger.error({ err: String(error) }, 'boot failed')`, which yields
  `"Error: connect ECONNREFUSED 127.0.0.1:5432"` and drops the stack. Today the same failure surfaces as an
  unhandled rejection, which Node prints **with** a stack: the change is an improvement in structure and a
  regression in detail, in a milestone whose thesis is that unobserved failures are the dangerous ones. In
  the T3.1 queue-failure variant (well-formed URI at a closed port), assert the stdout JSON line carries a
  non-empty `stack` field alongside `msg` — and, per EC-12, no password.

## DOCUMENT (addendum)

### EC-16: `PORT` is not validated by the new env guard

- **Kind:** NEGATIVE
- **Accepted risk:** `Number(process.env['PORT'] ?? 8787)` (`packages/api/src/server.ts:89`) yields `NaN`
  for `PORT=abc`. Pre-existing, and outside M1's DoD. It earns a sentence because the milestone introduces
  a module named "boot environment validator": every future reader will infer "the environment is
  validated" and be wrong. **Action:** one line in T1.1 scoping the guard to persistence configuration
  only, so the omission is a recorded decision rather than an oversight.

### EC-17: T3.1's spawn+SIGTERM reverses a decision already recorded in this repository

- **Kind:** EDGE
- **Accepted risk:** `packages/api/tests/integration/worker-drain.integration.test.ts:22-25` explicitly
  declines to spawn a subprocess and signal it, because "it adds CI flakiness without proving anything more
  than what the `processRef` injection seam already covers in unit tests". T3.1 does exactly that for the
  server entrypoint. The reversal is defensible — the server case must prove the exit code reaches the OS
  and the record reaches stdout, which no in-process seam can show, and `## Drawbacks & Risks` already
  names process-spawn tests as the flakiest shape in this repo with its mitigations. **Action:** cite the
  prior decision in T3.1 and state why the server entrypoint differs, so review does not read it as an
  unnoticed inconsistency.

### EC-18: T1.3's static-source assertions test structure, not behavior

- **Kind:** EDGE
- **Accepted risk:** `server_entrypoint_calls_validate_before_constructing_any_client()` reads the file and
  compares string indices. `.claude/rules/testing.md` § 6 names "tests asserting on internal structure" as
  an anti-pattern. The plan already argues the exception (they fail today; they pin an ordering invariant a
  refactor breaks silently; the behavioural proof is T3.1 — and EC-6 above adds the runtime proof).
  **Action:** record the exception explicitly next to the rule it bends, so the review agent does not
  re-litigate it.

### EC-19: case (c) depends on `fileParallelism: false` remaining set

- **Kind:** NEGATIVE
- **Accepted risk:** T3.1 case (c) spawns a real server that runs `queue.start()` + `ensureQueues()`,
  bootstrapping the pg-boss schema against the same database other integration files TRUNCATE. Safe today
  only because `packages/api/vitest.integration.config.ts:20` sets `fileParallelism: false`.
  **Action:** note the dependency in T3.1's `**Invariants.**` so a future parallelism change does not
  silently turn this suite flaky.

## Addendum summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 1 | 1 (EC-12) | 0 | 1 (EC-16) |
| T1.3 | 1 | 2 | 1 (EC-12) | 1 (EC-15) | 1 (EC-18) |
| T3.1 | 2 | 2 | 0 | 2 (EC-13, EC-14) | 2 (EC-17, EC-19) |

(EC-12 spans T1.1 and T1.3; counted under both.)

**Combined verdict across both passes:** PLAN NEEDS ADJUSTMENT — **5 MUST FIX** (EC-1, EC-2, EC-3, EC-4,
EC-12), 7 SHOULD TEST (EC-5…EC-8, EC-13…EC-15), 7 DOCUMENT (EC-9…EC-11, EC-16…EC-19). The two passes agree
on the shape of the risk: every MUST FIX is about the fail-fast mechanism failing to be *observed*
correctly (truncated, unparseable, leaking, or absent), never about the decisions themselves. D1's guard
placement, D5's readiness verdict, D6's production-marker refusal and D7's `smoke.sh` deletion are
unchallenged by either reviewer.
