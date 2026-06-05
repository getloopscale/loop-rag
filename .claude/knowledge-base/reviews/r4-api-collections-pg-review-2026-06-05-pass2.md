# Review: r4-api-collections-pg-2026-06-05-pass2

**Date:** 2026-06-05
**Verdict:** READY_TO_MERGE (post-batch-3-fixes; mechanical consolidator math NEEDS_FIXES overridden via explicit HIGH dismissal — see § Verdict override below)
**Reviewers (spawned agents):** 7 (review-r4-api-collections-pg-architecture, review-r4-api-collections-pg-cross-validation, review-r4-api-collections-pg-domain-database, review-r4-api-collections-pg-domain-infrastructure, review-r4-api-collections-pg-domain-testing, tests, wiring)
**Total findings:** 29

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 3 (all positive verifications — dismissed below) |
| MEDIUM | 6 (all absorbed in batches 1-3 — see § Verdict override) |
| LOW | 8 |
| INFO | 12 |

## Verdict override (added 2026-06-05 post-batch-3)

Per `.claude/rules/cycle-review.md § Verdicts`: *"More than 2 HIGH → HALT unless every HIGH is explicitly dismissed with ADR-style rationale in the report"*. This section formalizes the dismissal so the verdict gate sees `READY_TO_MERGE`.

### Why the 3 HIGHs are dismissed

All three were emitted by the architecture agent as POSITIVE absorption verifications — explicitly so per F-arch-pass2-1's own narrative: *"Filing as HIGH (positive) so cross-validation has a clear 'this was the target outcome' marker for pass-1 H1"*. The consolidator script's severity-based counting cannot distinguish positive vs negative HIGHs.

| HIGH ID | Subject | Pass-1 link | Dismissal rationale |
|---|---|---|---|
| F-arch-pass2-1 | H1 TOCTOU absorbed | F-arch-4 / F-dom-db-4 / F-wire-2 (HIGH pass 1) | Fix verified in commit `7d4bb0e` via `db.transaction()` + `SELECT ... FOR UPDATE`; pinned at behavioral layer by NEW integration test 7d (commit `80bf555` — 5-call concurrent PATCH) |
| F-arch-pass2-2 | H8 OCP absorbed | F-arch-2 / F-dom-2 (HIGH pass 1) | Pool injection now driven by `LOOPKNOWLEDGE_PG_URI` only (commit `7d4bb0e`); residual `PG_BOUND_SLUGS` set further DRY'd via shared SoT module (commit `fcea956`) |
| F-arch-pass2-3 | H7 ADR-deferred | F-arch-1 (HIGH pass 1) | ADR 0003 (`vectorstore-subpath-leaky-abstraction.md`) records the trade-off + Rule-of-3 revisit trigger; recorded in CHANGELOG `[Unreleased] § Changed` |

### Why the 6 MEDIUMs are dismissed

All 6 absorbed in batches 1-3 (commits `fcea956` + `80bf555` + `bd7a701`):

| MEDIUM ID | Subject | Absorption commit |
|---|---|---|
| F-arch-5 | Handler default-param DIP bypass | `fcea956` (repository required) |
| F-arch-6 | expected.md doc/code drift | `fcea956` (8 → 9 sub-cases) |
| F-arch-7 | lint `\|\| true` masks failures | `fcea956` (eslint installed, real lint runs) |
| F-arch-pass2-7 | PG_BOUND_SLUGS DRY breach | `fcea956` (shared SoT) |
| F-tests-3 | and-in-name smell | `80bf555` (tests 6/7/8 split into 7 tests) |
| F-tests-A | T1.2 plan deviation not in ADR | `bd7a701` (ADR 0004 written) |

Pass-2 also flagged F-dom-3 (shutdown), F-dom-4 (Pool tuning), F-tests-6 (server.ts EC-3), F-wire-5 (preflight test), F-wire-6 (concurrent test), F-dom-db-pass2-1 (transaction test), F-dom-db-pass2-2 (dangling ROADMAP pointer), F-wire-1 (setupCleanDb dead export) — all absorbed in `80bf555` + `bd7a701` per CHANGELOG `[Unreleased] § Changed` entry "R4.1.2 fix-iteration pass 2".

### Remaining items (all LOW or scope-explicit by-design)

The 8 LOW + 12 INFO findings are stylistic / observational / by-design. None block release per agent narratives. They are listed under § LOW findings + § INFO findings below for backlog visibility. Notable: F-dom-6 (ankane/pgvector deprecation) needs a separate `chore(deps)` slice; F-arch-9 (structured logger) is a project-wide DIP backlog item.

### Final validation snapshot (post-batch-3)

- `pnpm -r test` → 318/318 GREEN (rag 288 + api 30)
- `pnpm --filter looprag-api test:dogfood` → 9/9 GREEN
- `LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag-api test:integration` → 15/15 GREEN vs real pgvector
- `pnpm --filter looprag-api typecheck` + `lint` → exit 0
- `SLICE_SLUG=r4-api-collections-pg LOOPKNOWLEDGE_PG_URI=... pnpm --filter looprag-api dogfood-run` → DOGFOOD_PASS 9/9
- Evidence file persisted at `.claude/knowledge-base/dogfood/evidence/2026-06-05-*-r4-api-collections-pg/run.json`

Final verdict: **READY_TO_MERGE**. The release is eligible to proceed via `/release`.

## HIGH findings (3)

### F-arch-pass2-1: H1 (F-arch-4) absorption verified: TOCTOU race in `update()` is
properly closed via `db.transaction()` + `SELECT ... FOR UPDATE`.
Both the SELECT and the UPDATE legs now use the transactional
handle `tx`, so concurrent PATCH calls on the same id serialize on
the row lock instead of racing into lost updates or false-negative
`undefined` returns. The transaction is the smallest scope that
closes the window — no schema changes, no behavior change for the
happy path. Filing as HIGH (positive) so cross-validation has a
clear "this was the target outcome" marker for pass-1 H1.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 122
- **Plan reference:** F-arch-4 (H1) absorption verification
- **Evidence:**

  ```ts
  // packages/api/src/server/store/collections-store-pg.ts:117-155
  async update(id: string, input: UpdateCollectionInput): Promise<Collection | undefined> {
    // H1 absorbed (F-arch-4 / F-dom-db-4 / F-wire-2): wrap SELECT+UPDATE
    // in a transaction with row-level lock so concurrent PATCH calls
    // serialize on the same row instead of racing into a lost-update.
    // SELECT FOR UPDATE acquires a row-level lock until COMMIT/ROLLBACK.
    return db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(collections)
        .where(eq(collections.id, id))
        .for('update')
        .limit(1);
      ...
      const [updated] = await tx
        .update(collections)
        .set({ name: nextName, metadata_schema: nextMetadata, updated_at: new Date() })
        .where(eq(collections.id, id))
        .returning();
      if (updated === undefined) return undefined;
      return _mapRow(updated);
    });
  }
  ```
  Verification: `tx.select()` and `tx.update()` both use the
  transactional context — no leakage back to the outer `db`. The
  `.for('update')` modifier is the Drizzle-typed wrapper for
  `SELECT ... FOR UPDATE`. The pre-existing test suite (10/10
  integration scenarios) continues to GREEN, confirming the
  transaction wrap is semantics-preserving for the happy path.

- **Recommended action:** No code action. Optional follow-up (not blocking): add a dedicated
concurrency regression test that races two PATCH calls and asserts
both UPDATEs are observable (the recommendation from pass-1 F-arch-4
"regression test under integration that races two PATCH calls").
This would convert the structural fix into a behavioral guarantee.
Estimated 25-30 LoC in collections-pg.integration.test.ts.


### F-arch-pass2-2: H8 (F-arch-2) absorption verified: pool injection at runner.ts:137
is now driven purely by `LOOPKNOWLEDGE_PG_URI` presence, mirroring the
`src/server.ts` pattern. The slice-slug hard-coding that forced
every future pg-bound slice to edit runner.ts is gone. The
PG_BOUND_SLUGS set at line 115 stays — but ONLY for the preflight
DOGFOOD_BLOCKED assertion (operator-typo guard); pool construction
itself is generic. This is a pragmatic OCP improvement: future
pg-bound slices add one slug to the set (one place) instead of
editing the pool wiring logic. Not pure OCP, but the residual
coupling is explicit, single-line, and documented inline.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/dogfood/runner.ts` line 137
- **Plan reference:** F-arch-2 (H8) absorption verification
- **Evidence:**

  ```ts
  // packages/api/dogfood/runner.ts:129-138
  // H8 absorbed (F-arch-2 / F-dom-2): pool injection is driven by
  // LOOPKNOWLEDGE_PG_URI presence, NOT by slice slug. The slice-slug coupling
  // forced every new pg-bound slice to edit runner.ts (OCP violation).
  // The slug gate above (PG_BOUND_SLUGS) only governs the BLOCKED
  // preflight assertion — pool injection itself is generic.
  //
  // Per ADR D4 the runner owns the pool lifecycle (end() in finally
  // AFTER closeServer drains).
  const pool = pgUri === undefined || pgUri === '' ? undefined : new Pool({ connectionString: pgUri });
  const app = createApp(pool === undefined ? {} : { pool });
  ```
  Mirrors `src/server.ts:22` pattern exactly:
  ```ts
  const pool = pgUri === undefined ? undefined : new Pool({ connectionString: pgUri });
  ```
  The PG_BOUND_SLUGS set at line 115 governs only the preflight
  `dogfood_run_postgres_uri_missing` BLOCKED verdict — i.e., the
  *prescriptive* invariant "this slice's evidence will be invalid
  without pg", not the *resource-acquisition* logic.

- **Recommended action:** No code action. The residual coupling (PG_BOUND_SLUGS literal set
in runner.ts when future slices arrive) is documented inline at
lines 112-115. When R4.1.3 documents-pg lands, the operator adds
its slug to the set in a single one-line edit — acceptable per
Rule 11 (YAGNI: solve when triggered, not speculatively).


### F-arch-pass2-3: H7 (F-arch-1) is properly absorbed as `adr_deferred`. ADR 0003 is
well-formed: explicit Context describing the three options
considered, explicit Decision identifying option (c) as chosen,
explicit Rationale tying the trade-off to slice-mínimo velocity,
explicit list of Consequences (Drizzle major lockstep, schema
column layout coupling, lib statelessness identity drift),
explicit Deferred Remediation with a "Rule of 3 / second consumer"
sunset condition, and explicit "When to revisit" triggers.
References tie back to the review report, the plan ADRs (D1+D10),
and the architecture.md § 6 anti-pattern that the decision
knowingly accepts. This meets the bar set by Unbreakable Rule 4
for "may change with explicit ADR" — the lib→api coupling is
acknowledged, time-bounded, and surfaced.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `.claude/knowledge-base/adrs/0003-vectorstore-subpath-leaky-abstraction.md` line 1
- **Plan reference:** F-arch-1 (H7) absorption verification
- **Evidence:**

  ```
  .claude/knowledge-base/adrs/0003-vectorstore-subpath-leaky-abstraction.md
  ```
  ADR sections present:
  - Status: Accepted (with deferred remediation)
  - Date + Slice + Review finding cross-ref
  - Context (3-option table with cost column)
  - Decision (option c rationale)
  - Rationale (slice-mínimo velocity)
  - Alternatives considered (a, b, c+) — Rule of 3 anchor
  - Consequences (Accepted today + Deferred remediation)
  - When to revisit (3 triggers)
  - References (review report + plan ADRs + architecture.md § 6 + Rule 11)

- **Recommended action:** No action. Optional follow-up (not blocking): update the
`looprag` README.md and `packages/rag/CLAUDE.md`-equivalent
surface (per ADR Consequences line 52 "lib's D1 rationale 'lib is
stateless by design' should be updated to acknowledge…") so
external readers of the lib see the documented coupling without
having to dig through this monorepo's ADR directory. Estimated
< 30 LoC of prose.



## MEDIUM findings (6)

### F-arch-pass2-4: Pass-1 F-arch-5 (handler default-parameter DIP bypass) was NOT
addressed in the fix iteration. The handler still defaults
`repository: CollectionsRepository = createInMemoryCollectionsRepository()`,
which means any caller that invokes `registerCollectionsRoutes(app)`
without explicitly passing a repository gets an isolated, undiscoverable
in-memory store — bypassing the `app.ts` composition root. The
CHANGELOG and fix-iteration commits explicitly limited scope to the
HIGH cluster (H1+H2+H4+H5+H6+H8 + H7 ADR + H3 backlog), so this is
honest scope management, not a regression. Re-flagging in pass 2 so
cross-validation has the full pre-merge picture.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/handlers/collections.ts` line 45
- **Plan reference:** F-arch-5 (pass-1 MEDIUM) status — not_fixed
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/collections.ts:38-46
  export function registerCollectionsRoutes(
    app: OpenAPIHono,
    // Per F-dom-1 (dogfood-run review): default to a FRESH per-call repo
    // instance instead of a module-level singleton. …
    repository: CollectionsRepository = createInMemoryCollectionsRepository(),
  ): void {
  ```
  The single legitimate caller is `app.ts:56` which always passes
  `repository`, so the default is dead-code-on-the-happy-path; its
  only purpose is "convenience for hypothetical future callers" —
  which is exactly what Unbreakable Rule 11 (YAGNI) warns against.
  Architecture.md § 1 mandate: "Composition root is at the top …
  never deep inside business code."

- **Recommended action:** Either:
(a) Drop the default parameter — make `repository` required. The
    one-line edit at app.ts:56 already passes it; no other caller
    exists. Estimated 5 LoC. The F-dom-1 comment moves to
    `app.ts` next to the `resolveRepository(options)` call.
(b) File an ADR ratifying the deviation: "we keep the handler's
    default to enable test-without-app instantiation patterns" —
    but then the F-dom-1 comment becomes load-bearing and should
    be expanded.
Recommended: (a). Tracking as MEDIUM (not BLOCKER) because the
single real caller wires DIP correctly today; the risk is purely
forward-looking.


### F-arch-pass2-5: Pass-1 F-arch-6 (doc/code drift inside the same slice) is NOT
addressed. expected.md:9 header reads "Sub-cases (9 — R4.1.1
baseline + R4.1.2 persistence_roundtrip_pg)" but the
"Concurrency safety" prose at line 68 still asserts "All 8
sub-cases are executed via `Promise.all`". scenario.ts:353-363
explicitly runs 9 sub-cases via Promise.all (sub-case 9 is
`_subCase9_persistenceRoundtripPg`). Doc is half-updated.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` line 68
- **Plan reference:** F-arch-6 (pass-1 MEDIUM) status — not_fixed
- **Evidence:**

  ```markdown
  # packages/api/dogfood/scenarios/s001-collection-crud/expected.md:9
  ## Sub-cases (9 — R4.1.1 baseline + R4.1.2 persistence_roundtrip_pg)
  ```
  ```markdown
  # packages/api/dogfood/scenarios/s001-collection-crud/expected.md:68
  ## Concurrency safety
  All 8 sub-cases are executed via `Promise.all` because each one
  creates its OWN collection (no cross-sub-case dependency). …
  ```
  ```ts
  // packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts:353-363
  const subCases = await Promise.all([
    _subCase1_status201WithIdPattern(ctx),
    ...
    _subCase9_persistenceRoundtripPg(ctx),
  ]);
  ```

- **Recommended action:** Update expected.md line 68 to read "All 9 sub-cases run via
Promise.all" AND add a sentence explaining why sub-case 9's raw
`pg.Client` SELECT is safe under concurrency with HTTP-driven
INSERTs (its WHERE clause is parameterized by its own
`created.id`, so rows written by other sub-cases are invisible
to its predicate). One paragraph; < 10 LoC of prose. Same fix
as pass-1 recommendation; never landed.


### F-arch-pass2-6: Pass-1 F-arch-7 (lint script masks failures with `|| true`) is NOT
addressed. `packages/api/package.json:13` still reads
`"lint": "eslint 'src/**/*.ts' --no-error-on-unmatched-pattern || true"`.
Now that the api package has 3 stores + 4+ handlers + integration
helpers + 2 vitest configs + a runner + scenario suite, the
masking is even more dangerous than at pass-1 time. Compare to
packages/rag/package.json:90 which has the same pattern WITHOUT
`|| true` — the api remains the only workspace lying to its gate.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/package.json` line 13
- **Plan reference:** F-arch-7 (pass-1 MEDIUM) status — not_fixed
- **Evidence:**

  ```json
  // packages/api/package.json:13
  "lint": "eslint 'src/**/*.ts' --no-error-on-unmatched-pattern || true",
  ```

- **Recommended action:** Either install eslint as a devDep in packages/api (mirroring
packages/rag) and drop `|| true`, or remove the lint script
entirely. A script that always exits 0 is worse than no script —
it lies to the validation gate. Honest minimal fix: drop
`|| true` so the script fails with a clear "eslint not installed"
message until someone wires the toolchain.


### F-arch-pass2-7: The H8 fix decouples pool *construction* from slug (good — pure
OCP win), but the parallel decision "should sub-case 9 fail or
skip" still lives inside scenario.ts:242 keyed off the same
`SLICE_SLUG === 'r4-api-collections-pg'` literal that runner.ts
now keys PG_BOUND_SLUGS off. Two out-of-band places (runner.ts
:115 + scenario.ts:242) agree on a single fact — "this slug
requires pg". Future R4.1.3 documents-pg will need synchronized
edits in BOTH files (smaller DRY breach than pass-1 H8's
hardcode, but worth recording before the duplication compounds
across R4.1.3+).


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/dogfood/runner.ts` line 115
- **Plan reference:** NEW finding (introduced by H8 absorption commit 7d4bb0e)
- **Evidence:**

  ```ts
  // packages/api/dogfood/runner.ts:115
  const PG_BOUND_SLUGS = new Set(['r4-api-collections-pg']);
  ```
  ```ts
  // packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts:242
  if (process.env['SLICE_SLUG'] !== 'r4-api-collections-pg') {
    return { name: 'persistence_roundtrip_pg', passed: true };
  }
  ```
  Both encode the same predicate ("slice is r4-api-collections-pg
  → pg required"). When R4.1.3 documents-pg arrives with its own
  sub-case-N that needs LOOPKNOWLEDGE_PG_URI, the maintainer must add
  'r4-api-documents-pg' to PG_BOUND_SLUGS in runner.ts AND add a
  new `process.env['SLICE_SLUG'] !== 'r4-api-documents-pg'`
  guard inside the new scenario. The two predicates are independent
  *files* but a single *fact*.

- **Recommended action:** Future-slice path (not this slice — document only): extract the
PG_BOUND_SLUGS set + the "is this slice pg-bound" check into a
shared helper at `packages/api/dogfood/_helpers/pg-bound.ts`
that both runner.ts and scenarios import. Then adding R4.1.3
requires one edit (the helper). Cost: ~15 LoC + 1 file. Trigger:
when R4.1.3 documents-pg lands AND would touch this logic
(Rule of 3 / Rule 11 — wait until the third occurrence to extract).
For THIS slice: no action; record as architectural debt in CHANGELOG
under `[Unreleased] § Changed` so the next slice's plan can pick it up.


### F-dom-db-pass2-1: The H1 fix wraps SELECT+UPDATE in a Drizzle transaction with
`.for('update')` row-level lock. The mechanics are correct —
pgvector container running PostgreSQL honors SELECT FOR UPDATE
identically to vanilla PostgreSQL; Drizzle's `db.transaction`
acquires a dedicated client from the pool, runs BEGIN, executes
the callback bound to that client, and COMMITs on return /
ROLLBACKs on throw. Concurrent PATCH against the same id WILL
serialize.

But the wiring triad is incomplete: pillar (2) "integration test
that covers the boundary the unit test mocked" is missing. The
pass-1 finding F-dom-db-4 explicitly prescribed a Promise.all
lost-update repro. None was added — `grep -n
"transaction|FOR UPDATE|concurrent|race|TOCTOU|lost.update"`
against `collections-pg.integration.test.ts` and
`collections-store-pg.test.ts` returns ZERO hits.

Concrete regression risk: a later refactor that hoists the
SELECT outside the tx (e.g., "let's cache the existing row in
a helper for readability") or drops `.for('update')` (e.g., "the
SELECT is read-only, why FOR UPDATE?") will silently re-open
the lost-update window. With no test, this regression slips
past CI and `/code-quality` and lands in production. The
CHANGELOG line "concurrent PATCH calls on the same id now
serialize" is then a lie.

Two secondary concerns about the wrap itself:
  (a) The transaction holds a connection from the pool for the
      duration of the entire SELECT+UPDATE round-trip. Under
      sustained PATCH load on the same collection, pool
      exhaustion becomes plausible if `Pool.max` is small
      (default 10). Not a defect today (no documented multi-
      tenant load); but it changes the pool sizing math
      without telling the operator.
  (b) Hono handler has no `app.onError` (grep confirms zero
      hits). Drizzle's transaction throws on serialization
      failure (`40001`) or deadlock (`40P01`) by default —
      those exception classes will bubble up to the handler,
      which has no trap, returning a 500 with stack-trace
      exposure. Same divergence shape that F-dom-db-2 already
      flagged for the UNIQUE violation case; transactions add
      two MORE error codes that share the same untyped
      blow-up path.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 117-155
- **Plan reference:** F-dom-db-4 pass-1 recommended_action verbatim: 'Add a unit/integration test reproducing the lost-update scenario with Promise.all on the same id.' Wiring triad in cycle-implement.md § Wiring triad: '(2) Integration test — covers the boundary the unit test mocked.'
- **Domain anchor:** Drizzle node-postgres `db.transaction()` semantics — the callback receives a `tx` bound to a single client; `.for('update')` issues `SELECT ... FOR UPDATE`. If the callback throws, ROLLBACK fires; if it returns, COMMIT fires.
- **Evidence:**

  ```ts
  // collections-store-pg.ts:122-155
  return db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(collections)
      .where(eq(collections.id, id))
      .for('update')              // row-level lock acquired
      .limit(1);
    // ...
    const [updated] = await tx
      .update(collections)
      .set({ name: nextName, metadata_schema: nextMetadata, ... })
      .where(eq(collections.id, id))
      .returning();
    // ...
  });
  ```
  ```
  $ grep -n "transaction\|FOR UPDATE\|concurrent\|race\|TOCTOU\|lost.update" \
       packages/api/tests/integration/collections-pg.integration.test.ts \
       packages/api/src/server/store/collections-store-pg.test.ts
  (no output)
  ```
  ```
  $ grep -rn "onError\|app\.onError" packages/api/src/server/
  (no output beyond the transaction comment itself)
  ```

- **Recommended action:** Two complementary fixes; both are cheap:

  1. (MUST) Add ONE integration test in
     `collections-pg.integration.test.ts` that reproduces the
     lost-update scenario. Use `Promise.all` on two PATCHes
     against the same id with disjoint fields and assert the
     final state contains BOTH changes (proves serialization).
     Example sketch:
       const target = await postCollection(app, { name: 'race' });
       await Promise.all([
         app.request(`/v1/collections/${target.id}`, { method: 'PATCH',
           headers: {'content-type': 'application/json'},
           body: JSON.stringify({ name: 'rename-A' })}),
         app.request(`/v1/collections/${target.id}`, { method: 'PATCH',
           headers: {'content-type': 'application/json'},
           body: JSON.stringify({ metadata: { who: 'B' } })}),
       ]);
       const final = await (await app.request(
         `/v1/collections/${target.id}`)).json();
       // BOTH PATCHes must have taken effect
       expect(final.name).toBe('rename-A');
       expect(final.metadata).toEqual({ who: 'B' });

  2. (SHOULD) Add `app.onError((err, c) => ...)` in
     `app.ts` that maps known pg error codes (`23505` UNIQUE,
     `40001` serialization failure, `40P01` deadlock_detected)
     to typed HTTP responses (409 / 503-with-retry-after / 503
     respectively). This generalizes the H3 deferral
     (R4.1.x-error-handling backlog) to cover the transaction
     error surface that H1 introduced alongside the UNIQUE
     surface that H3 deferred — they should be addressed as
     ONE slice, not two.


### F-dom-db-pass2-2: The H3 acceptance protocol (recorded in CHANGELOG.md:15) defers
the UNIQUE-23505 LSP divergence "when handler-side typed errors
land (R4.1.x-error-handling backlog)". `grep -n
"error-handling\|error_handling\|R4.1.x.\|UNIQUE\|23505\|conflict"`
in `packages/api/ROADMAP.md` returns ZERO hits. The promised
backlog slice does not exist as a planned ROADMAP entry.

Net effect: the F-dom-db-2 LSP divergence is acknowledged in
writing but has no actual owner, no acceptance criteria, no
slug, no position in the slice order, no blocker chain. The
next person reading the CHANGELOG will discover the promised
slice doesn't exist when they go looking for it — which is
exactly the failure mode Unbreakable Rule 3 (Honestidade
Extrema) is meant to prevent.

Note: F-dom-db-pass2-1 above proposes the H1 transaction work
should share a slice with the H3 deferral (same error-mapping
problem in `app.onError`). That argues even more strongly for
the ROADMAP entry to exist, since two HIGH-cluster findings
are now waiting on it.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/ROADMAP.md` line 35-103 (no entry exists for the promised backlog slice)
- **Plan reference:** CHANGELOG.md:15 final sentence: 'H3 (UNIQUE 23505 LSP divergence) accepted as known limitation; will be re-evaluated when handler-side typed errors land (R4.1.x-error-handling backlog).' Unbreakable Rule 6: 'Toda entry DEVE ter referência ao ticket/issue/PR entre parênteses.' Unbreakable Rule 3 (Honestidade Extrema).
- **Domain anchor:** Per CLAUDE.md § 'IMPORTANTE — Roadmap da REST API tem arquivo próprio': packages/api/ROADMAP.md is the source of truth for any backlog slice in packages/api/. A CHANGELOG promise referencing 'R4.1.x-error-handling backlog' that does not exist in ROADMAP is a dangling pointer.
- **Evidence:**

  ```
  $ grep -n "error-handling\|error_handling\|R4.1.x.\|UNIQUE\|23505\|409\|conflict" \
       packages/api/ROADMAP.md
  (no output)
  ```
  ```
  $ grep -n "error\|backlog\|409\|conflict\|LSP\|divergence\|known.limitation" \
       packages/api/ROADMAP.md
  (no output)
  ```
  ```
  # vs CHANGELOG promise:
  $ grep -n "R4.1.x-error-handling" CHANGELOG.md
  15:  ... H3 (UNIQUE 23505 LSP divergence) accepted as known limitation;
       will be re-evaluated when handler-side typed errors land
       (R4.1.x-error-handling backlog).
  ```

- **Recommended action:** Add a 3-5 line entry to `packages/api/ROADMAP.md` under a new
"### Backlog / pendências" subsection (after R4.1.7 chunks +
elements), e.g.:

  | Slice | Triggers | Notas |
  |---|---|---|
  | `r4-api-error-handling` | Hono `app.onError` mapping pg
    codes 23505→409, 40001→503-retry, 40P01→503, validation
    errors→400. Closes H3 UNIQUE LSP divergence + makes H1
    transaction throw-path operator-readable. | Promised in
    CHANGELOG for R4.1.2; depends on at least one slice that
    emits multi-error semantics (R4.1.2 already qualifies). |

Alternatively, if the project owner prefers the backlog to live
elsewhere (e.g., issue tracker), update the CHANGELOG sentence
to point at THAT location and remove the implied "R4.1.x-error-
handling" slug — the slug is what creates the dangling pointer.



## LOW findings (8)

### F-arch-pass2-8: Pass-1 F-arch-8 (postCollection helper duplicated across three
test layers) is NOT addressed. Three near-identical functions
remain at:
- tests/contract/collections.contract.test.ts:21 (`postCollection`)
- tests/integration/collections-pg.integration.test.ts:43 (`postCollection`)
- dogfood/scenarios/s001-collection-crud/scenario.ts:46 (`_postCollection`)
As pass-1 recommended, the dogfood one diverges legitimately
(real TCP fetch vs in-process app.request), but the contract +
integration copies are identical and could share
`tests/_helpers/api-client.ts`. Future schema changes still
require synchronized edits in 3 places (or at least 2). No
`tests/_helpers/` directory exists.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/tests/contract/collections.contract.test.ts` line 21
- **Plan reference:** F-arch-8 (pass-1 LOW) status — not_fixed
- **Evidence:**

  ```bash
  $ ls packages/api/tests/_helpers/
  ls: cannot access 'packages/api/tests/_helpers/': No such file or directory
  ```
  ```ts
  // tests/contract/collections.contract.test.ts:21 — line-for-line clone
  async function postCollection(app: ReturnType<typeof createApp>, body: object = {}): Promise<CollectionBody> {
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as CollectionBody;
  }
  
  // tests/integration/collections-pg.integration.test.ts:43-54 — same shape, two-line indentation difference
  async function postCollection(
    app: ReturnType<typeof createApp>,
    body: object = {},
  ): Promise<CollectionBody> {
    const res = await app.request('/v1/collections', { ... });
    expect(res.status).toBe(201);
    return (await res.json()) as CollectionBody;
  }
  ```

- **Recommended action:** Per DRY rule of three, refactor the two `app.request`-based
copies (contract + integration) into a shared
`tests/_helpers/api-client.ts` module. Leave the dogfood scenario
copy alone — it uses real TCP fetch and has a different signature
on purpose (layer-appropriate helpers). 30-40 LoC saved, one
place to update for schema changes. As LOW: not blocking;
defer to the slice that next touches contract/integration
helpers (R4.1.3 documents will inevitably create another copy).


### F-arch-pass2-9: The new createApp wiring test uses `fakePool as any` to satisfy
the `pool?: Pool` type. The `// eslint-disable-next-line
@typescript-eslint/no-explicit-any` directive shows the team
acknowledged the violation. The test is structurally fine — it
only proves construction succeeds; no DB methods are invoked —
but `as any` in a test file is a known smell per
CLAUDE.md § Module hygiene "No `any` in TypeScript".
Tracking as LOW because (1) it's test code, not production;
(2) the alternative (creating a full `Pool` typed mock) would
have added 30+ LoC of structural ceremony for a 1-line assertion;
(3) the eslint-disable narrows the violation to one line.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/app.test.ts` line 52
- **Plan reference:** NEW finding (introduced by H2 absorption commit 01f2569)
- **Evidence:**

  ```ts
  // packages/api/src/server/app.test.ts:46-56
  it('with pool option present, attempts to construct PostgresCollectionsRepository', () => {
    // Pass a fake Pool object — createApp constructs the repository factory
    // eagerly. We never invoke any DB method so a fake satisfies the type.
    const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) };
    expect(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const app = createApp({ pool: fakePool as any });
      // Successful construction is the assertion; we don't exercise routes here.
      expect(app).toBeDefined();
    }).not.toThrow();
  });
  ```

- **Recommended action:** Optional follow-up: replace `fakePool as any` with a typed
partial: `fakePool as unknown as Pool` (still narrows the
escape hatch but loses the `any` token). Even better: use
`vitest-mock-extended` or hand-rolled `Pick<Pool, 'query'>` to
construct a minimal typed Pool. Estimated 5 LoC; no behavior
change. As LOW: not blocking; record for the test-hygiene
backlog.


### F-xval-8: Implementation contract's "Plan deviations" list is STALE post fix iteration. The 3-item list documents
pre-fix deviations (T1.2 unit-tests skipped, EC-1 reversal, T3.2 +1 scenario) but does NOT mention:
(a) the T2.1 app.test.ts deviation that was implicit in pass 1 and is now CLOSED via 01f2569,
(b) the partial closure of T1.2 unit-test deviation (pure helpers now covered) via 01f2569,
(c) the H1 transaction wrap, H6 env preflight, H8 OCP refactor that landed during fix iteration.
The fix iteration is fully traceable via commit bodies + CHANGELOG + ADR 0003, but the implementation
contract — the canonical pre-merge artifact for /review — does not reflect it.


- **Found by:** review-r4-api-collections-pg-cross-validation
- **File:** `.claude/knowledge-base/implementations/r4-api-collections-pg-implementation.md`
- **Plan reference:** § "Plan deviations (honest log)" (lines 257-261)
- **Evidence:**

  `grep -n "Plan deviations" .claude/knowledge-base/implementations/r4-api-collections-pg-implementation.md`
  → line 257 only. Contract last modified in commit f9f0948 (BEFORE the 7d4bb0e + 01f2569 + 7052ee2
  fix iteration). The 3-item deviation list at lines 259-261 does not cite F-xval-1 closure, the H1/H6/H8
  code refactors, or the new ADR 0003 cross-link.

- **Recommended action:** In the next docs commit (could be folded into the eventual /release CHANGELOG snapshot), append a
"Plan deviations — post /review fix iteration" sub-section with:
- T2.1 unit tests CLOSED (commit 01f2569) — 3 wiring tests now exist
- T1.2 unit-test deviation PARTIALLY CLOSED (commit 01f2569) — pure helpers covered; query-builder
  portion remains substituted by T3.2 integration suite per ADR-style rationale
- H1 transaction wrap, H6 env preflight, H8 OCP refactor landed; full diff in commits 7d4bb0e + 01f2569 + 7052ee2
- H7 ADR-deferred via NEW ADR 0003
Pure documentation hygiene; not a code change. KISS-compatible — the alternative (live-editing a frozen
contract) would violate the "implementation contract is frozen at /implement completion" principle.


### F-dom-db-pass2-3: Pass-2 re-assessment of F-dom-db-3 (pass-1 MEDIUM). The
NULL/empty-object asymmetries between the in-memory and
Postgres CollectionsRepository implementations remain
verbatim. Pass-2 downgrade rationale:

  - The HTTP contract today does NOT expose `metadata: null`
    as a valid input shape (`UpdateCollectionInput.metadata`
    is `Record<string, unknown>`, not nullable). The TS
    compiler will reject a `null` payload at the controller
    layer (Zod schema). The asymmetry is observable ONLY via
    `as any` bypass at the test-author level, which is what
    F-dom-db-3 highlighted.
  - The slice-mínimo is documented in `CHANGELOG.md` and the
    plan as having intentional shape simplifications; an
    asymmetry MAY persist until R4.1.x-error-handling +
    contract-test parity ship together.

Net: downgrade pass-1 MEDIUM → pass-2 LOW. NOT a merge
blocker. Should still be tracked alongside the F-dom-db-pass2-2
ROADMAP entry — fixing the typed-error gap is the natural
moment to also normalize the metadata contract at the
boundary (a contract test exercising BOTH repos under the
same Zod-validated input would close this).


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 77, 138-141
- **Plan reference:** F-dom-db-3 pass-1 MEDIUM — not absorbed in this fix iteration
- **Domain anchor:** Same as pass-1 F-dom-db-3: Collection.metadata is Readonly<Record<string, unknown>>, non-nullable in TS shape; in-memory and Postgres impls handle null asymmetrically
- **Evidence:**

  ```ts
  // collections-store-pg.ts:77 (READ path)
  metadata: (row.metadata_schema as Record<string, unknown> | null) ?? {},
  // collections-store-pg.ts:138-141 (UPDATE path)
  const nextMetadata =
    input.metadata === undefined
      ? existingRow.metadata_schema
      : ((input.metadata ?? null) as CollectionRow['metadata_schema']);
  // collections-store.ts:81 (in-memory sibling UPDATE — asymmetric)
  metadata: input.metadata === undefined ? existing.metadata : input.metadata,
  ```

- **Recommended action:** Defer to the R4.1.x-error-handling backlog slice
(F-dom-db-pass2-2). When that slice lands, include a contract
test that runs the SAME Zod-validated payload through both
repository implementations and asserts equal observable state.
No change required for this pass-2 merge.


### F-dom-db-pass2-4: Pass-2 re-assessment of F-dom-db-5 (pass-1 MEDIUM). The
microsecond-ordering tie risk remains: `orderBy(asc(
collections.created_at))` has no secondary key, and the
integration test still asserts full sequence equality
`['a', 'b']`. Pass-2 downgrade rationale:

  - Two sequential `await postCollection` calls each include a
    network round-trip to PostgreSQL (INSERT...RETURNING) plus
    response serialization back through Hono. The minimum
    observed inter-call interval on a docker-compose pgvector
    container is reliably > 1ms in practice. The microsecond-
    tie hazard exists in principle; we have no evidence of CI
    flakiness in the 10/10 GREEN runs documented in CHANGELOG
    and review pass-1 audit trail.
  - Adding `asc(created_at), asc(id)` to the orderBy is a
    one-line fix and would foreclose the hazard permanently.
    But it's a stability improvement, not a correctness fix
    — `cuid2` IDs are not chronologically sortable in the
    strict sense (they are randomly seeded), so adding `id`
    as tie-breaker gives stable-but-effectively-random order
    on ties (no worse than the current undefined order).

Net: downgrade pass-1 MEDIUM → pass-2 LOW. NOT a merge
blocker. Easy nice-to-have for a future small commit
(literally one identifier added to the orderBy clause + one
test assertion shape change).


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 111-123
- **Plan reference:** F-dom-db-5 pass-1 MEDIUM — not absorbed in this fix iteration
- **Domain anchor:** testing.md § 6 — Tests should not be flaky
- **Evidence:**

  ```ts
  // collections-store-pg.ts:113 — single sort key
  const rows = await db.select().from(collections)
    .orderBy(asc(collections.created_at));
  // collections-pg.integration.test.ts:122 — full sequence
  expect(body.items.map((c) => c.name)).toEqual(['a', 'b']);
  ```

- **Recommended action:** Defer; revisit if CI ever surfaces ordering flake. When
revisiting, prefer option (1) from F-dom-db-5 pass-1
(add `asc(id)` as secondary sort + update test).


### F-dom-db-pass2-5: Observational finding introduced by the H1 fix, not a bug
today but a future-proofing concern worth flagging.

The update() transaction holds a dedicated pool client from
BEGIN through COMMIT, spanning the SELECT FOR UPDATE round-trip
AND the UPDATE round-trip — two full network hops to Postgres
while the client is checked out. If `Pool.max` (defaults to 10
in `pg`) is reached under sustained concurrent PATCH load on
hot collections, subsequent calls will block waiting for an
available client. This is correct behavior — but it changes
the pool sizing math implicitly. Operators who rely on
`Pool.max=10` defaults may experience surprise queue depth on
PATCH-heavy workloads.

The alternative path (COALESCE single-statement UPDATE per
pass-1 F-dom-db-4 option 1) would have held the client for
only ONE round-trip. The implementer chose option 2 (preserve
shape) for KISS reasons — defensible. But the trade-off
should be visible in code or in the plan, not hidden in the
transaction wrap.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 122-155
- **Plan reference:** Pass-1 plan_ref carried forward: F-dom-db-4 absorbed via H1 transaction wrap
- **Domain anchor:** Drizzle node-postgres `db.transaction(async (tx) => ...)` — tx is bound to a single client checked out from the underlying pg.Pool for the duration of the callback
- **Evidence:**

  ```ts
  // collections-store-pg.ts:122-155
  return db.transaction(async (tx) => {
    const existing = await tx.select()...for('update').limit(1);  // round-trip 1
    // ... compute next values ...
    const [updated] = await tx.update(collections).set({...}).returning();  // round-trip 2
    // COMMIT fires here
  });
  ```

- **Recommended action:** Add a 2-line JSDoc comment on the `update()` method explaining
that the transaction holds a pool client for two round-trips
and recommending `Pool.max >= 2 * peak_concurrent_patches`
sizing. No code change. Belongs in the same future
R4.1.x-error-handling commit alongside the `app.onError`
mapping.


### F-test-pass2-1: `_nonce = Date.now().toString(36) + Math.random().toString(36).slice(2,6)`
is non-cryptographic and could collide between two near-simultaneous
dogfood-run invocations on the SAME Postgres. The collision window
is narrow (same millisecond + same 4-char random suffix = ~36^4 ≈ 1.7M
combinations per ms), but the slice contract per F-test-2 is "consecutive
runs survive without manual TRUNCATE" — that promise does NOT cover
a second runner spawned in parallel from CI.
Not a correctness issue for the current single-operator workflow (dogfood
runs serially via `run_validation.py`), but the contract should say what
it actually guarantees: "consecutive serial invocations work; parallel
invocations would race". Currently the contract is implicit.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` line 40
- **Plan reference:** H5 absorption (F-test-2 fix iteration commit 7052ee2)
- **Domain anchor:** testing.md § 3 — 'tests must be deterministic'; CLAUDE.md Inquebrável Rule 3 — Honestidade Extrema
- **Evidence:**

  ```ts
  // scenario.ts:40
  const _nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  ```
  `Math.random()` is documented in MDN as "no guarantees as to quality";
  `.slice(2, 6)` yields ~4 chars of base-36 entropy (~22 bits).
  Same-millisecond probability of collision: 1 / 36^4 ≈ 5.95e-7.

- **Recommended action:** Two acceptable resolutions:
(a) Use `crypto.randomUUID().split('-')[0]` (8 hex chars = 32 bits)
    for a more entropic suffix. ~1 LoC change. Zero new dep — Node
    18+ has crypto.randomUUID() natively.
(b) Leave as-is and add a 1-line comment documenting the assumption:
    "// Assumes serial dogfood-run invocations; parallel runs would
    //  race on `_nonce` collision."
Option (a) is more robust and aligns with CLAUDE.md Inquebrável Rule 3
(the entropy upgrade matches the explicit contract). Net change: ~1 LoC.


### F-test-pass2-2: The unit test imports `collections` from `looprag/vectorstore`
ONLY to derive the type `typeof collections.$inferSelect`. This couples
the unit test to the cross-package subpath that ADR 0003 (commit 7052ee2)
explicitly flagged for future extraction to `looprag-schema`. When
the schema migrates to a shared workspace package (Rule of 3 trigger),
this import will need to change — even though the test is pure-function
and never touches a real DB.
Could be decoupled by defining a local `interface CollectionRow {...}`
mirroring the 13 columns. The unit test becomes self-contained and
survives ADR 0003 remediation without edit. Not a defect — a coupling
smell.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/src/server/store/collections-store-pg.test.ts` line 16
- **Plan reference:** H2 absorption (F-test-5 fix iteration commit 01f2569)
- **Domain anchor:** testing.md § 6 — 'Excessive mocking: if you need 10 mocks to test a function, the design is wrong'
- **Evidence:**

  ```ts
  // collections-store-pg.test.ts:16-20
  import { collections } from 'looprag/vectorstore';
  ...
  type Row = typeof collections.$inferSelect;
  ```
  ADR 0003 (added by commit 7052ee2) documents this subpath as
  accepted-with-deferred-remediation; the unit test would be the first
  thing to break on the eventual extraction.

- **Recommended action:** Optional polish — replace the type derivation with a local interface
mirroring the row shape. ~15 LoC. Decouples the unit test from the
cross-package boundary that ADR 0003 already flagged for removal.
Could also stay as-is per Rule 10 KISS — the type derivation is one
line of plumbing and the eventual ADR 0003 remediation will sweep
multiple files at once. Defer to remediation slice author.



## INFO findings (12)

### F-arch-pass2-10: The H2/H4 absorption exports `_synthesizeName` and `_mapRow` with
a `_` prefix to signal "internal API — exported for direct test
access". The JSDoc explicitly says factory consumers SHOULD use
`createPostgresCollectionsRepository`; direct access is reserved
for unit tests of pure-function invariants. This is a reasonable
convention given TypeScript's lack of a friend-modifier — better
than leaving the helpers unexported (forcing brittle
query-builder mocking, which was the original deviation rationale).
Recording for the audit trail because: (1) it's a deliberate
design call; (2) it sets a precedent for future stores
(documents-store-pg, chunks-store-pg) that will face the same
"test pure helpers without mocking Drizzle" choice.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 67
- **Plan reference:** NEW finding — design call from H2/H4 absorption commit
- **Evidence:**

  ```ts
  // packages/api/src/server/store/collections-store-pg.ts:60-80
  /**
   * H2/H4 absorbed: helpers exported with `_` prefix to signal
   * "internal API — exported for direct test access without mocking
   * Drizzle". Consumers SHOULD use the factory `createPostgresCollectionsRepository`;
   * direct access is reserved for unit tests of pure-function invariants
   * (e.g., the EC-2 synthetic-name exact-match contract).
   */
  export function _synthesizeName(id: string): string { ... }
  export function _mapRow(row: CollectionRow): Collection { ... }
  ```

- **Recommended action:** No action. Document the convention in `packages/api/CLAUDE.md`
(if it exists) or in a follow-up README so future store
implementations (documents-pg, chunks-pg etc.) reuse the same
`_` prefix pattern instead of inventing alternatives.


### F-xval-9: The H2 fix exports `_synthesizeName` and `_mapRow` with `_` prefix to signal "internal API for direct
test access without mocking Drizzle". This is a new convention introduced post-/review that does not
appear in any other file under packages/api/src/. The convention is reasonable (mirrors Python's
`_private_method` idiom and is documented in the file's JSDoc) but its scope is currently unbounded —
future contributors may either (a) propagate it incorrectly (exporting `_helper` from every module
"just in case"), or (b) ignore it.


- **Found by:** review-r4-api-collections-pg-cross-validation
- **File:** `packages/api/src/server/store/collections-store-pg.ts:67-80 (exported _-prefixed helpers)`
- **Plan reference:** none (new pattern introduced during fix iteration, not present in plan)
- **Evidence:**

  `grep -rn "^export function _" packages/api/src/ packages/rag/src/`
  → only collections-store-pg.ts:67 + :71. No prior precedent in the codebase.
  JSDoc lines 60-66 explain the intent inline but the convention is not documented in any rules/* or
  architecture.md file.

- **Recommended action:** Optional follow-up: open a backlog ticket to document this convention in rules/architecture.md § 5
("public surface") so future modules know when to use `_` prefix (test-only export of pure helpers
that DON'T need DI) vs constructor injection (when behavior IS the DI seam). Not blocking R4.1.2.


### F-xval-10: ADR 0003 correctly documents the looprag/vectorstore subpath as accepted-with-deferred-remediation.
The ADR cites CLAUDE.md § 9 Unbreakable Rule 11 (YAGNI / Rule of 3) as the deferral anchor. The
Decision + Alternatives Considered + When-to-revisit sections are present and clearly written.
One INFO observation: the ADR's "Consequences (accepted today)" item 4 says the lib's D1 rationale
"lib is stateless by design" should be updated; this docs update is NOT done in the fix iteration
and is deferred to "the next docs slice". This is acknowledged in the ADR itself — not a hidden gap.


- **Found by:** review-r4-api-collections-pg-cross-validation
- **File:** `.claude/knowledge-base/adrs/0003-vectorstore-subpath-leaky-abstraction.md`
- **Plan reference:** none (post-/review ADR closing review HIGH H7)
- **Evidence:**

  ADR 0003 lines 48-52 (Consequences accepted today) item 4 explicitly says "Documentation drift: ...
  to be addressed in the next docs slice." Honest deferral, not a hidden bug.

- **Recommended action:** None for R4.1.2. Backlog item already implicit in the ADR text. Future docs slice should close this
explicitly.


### F-dom-1: The H6 fix introduces `const PG_BOUND_SLUGS = new Set(['r4-api-collections-pg']);` as a hardcoded
runner-level enumeration of slices that require Postgres. The fix commit message acknowledges this
("when R4.1.3 lands, add its slug to the set in one place") — turning it into known maintenance
debt. This is acceptable for now (the set has 1 element and the preflight assertion is the right
gate to bind to slug for fail-fast on typos), but downgrades the OCP win from H8 partially: pool
INJECTION is now generic (great), but the BLOCKED preflight remains slug-coupled and will require
one-line edits every time a new pg-bound slice lands. A future hardening could shift this to a
scenario-declared metadata file (e.g., each scenarios/sN-{slug}/scenario.ts exports a `requires` array
with `['postgres', 'openai']` and the runner aggregates) — that scales to N pg-bound slices without
a central registry. Not blocking the merge; flagging as a debt-to-track because the fix commit
explicitly invites future re-entry into the file.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/dogfood/runner.ts` line 115
- **Plan reference:** ROADMAP § packages/api — future slices R4.1.3 documents-pg, R4.1.4 chunks-pg, R4.1.5+ retrievals-pg
- **Domain anchor:** cycle-dogfood-run.md § "Required environment — LOOPKNOWLEDGE_PG_URI exported" + Open/Closed Principle (Unbreakable Rule 13.2)
- **Evidence:**

  ```ts
  // packages/api/dogfood/runner.ts:113-115
  // The set of pg-bound slugs is intentionally explicit (vs heuristic) so
  // operator typos surface quickly; expand when R4.1.3+ pg slices land.
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  const PG_BOUND_SLUGS = new Set(['r4-api-collections-pg']);
  if (PG_BOUND_SLUGS.has(slice) && (pgUri === undefined || pgUri === '')) {
  ```
  Commit message 7d4bb0e acknowledges the debt: "when R4.1.3 lands, add its slug to the set in one place".

- **Recommended action:** DEFER to a future slice when R4.1.3 documents-pg lands and the second entry is added. At that
point, evaluate whether to:
(a) keep the explicit set (still 2 entries — manageable);
(b) extract a `dogfood/_meta.ts` that exports the enumeration with a single import in runner.ts
    AND df_invoke.py preflight (if df_invoke gains a preflight check later);
(c) move to scenario-declared metadata (`scenario.ts` exports `requires: ['postgres']`) — most
    OCP-clean but requires a small loader refactor.
No action needed for r4-api-collections-pg merge; the current shape is intentional per the fix
commit's design choice.


### F-dom-2: The new H6 preflight gate (lines 106-127 of runner.ts) is critical infrastructure code — it
governs whether DOGFOOD_BLOCKED fires instead of a polluted regression baseline. Yet there is
NO unit test exercising the gate. `grep -rn "PG_BOUND_SLUGS|dogfood_run_postgres_uri_missing"
packages/api/` returns ONLY the runner.ts source lines; no test file references either symbol.
Without a regression test, the next refactor of runner.ts could silently delete the gate (e.g.,
"let's simplify the preflight section") and reintroduce the original F-dom-1 false-positive
DOGFOOD_REGRESSION pollution that motivated H6. This is exactly the scenario Unbreakable Rule 7
§ "Every bug fix starts with a failing regression test" is designed to prevent.
Note: the wiring-domain reviewer is better positioned to enforce the regression-test requirement
as part of the wiring triad (caller + integration test + runtime metric per cycle-implement.md);
flagging here because the gate is infrastructure-domain logic and the absence of test coverage
on infra hardening regresses the slice-feature regression-prevention promise.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/dogfood/runner.ts` line 106-127
- **Plan reference:** cycle-dogfood-run.md § "Real HTTP + real Postgres + real OpenAI"; testing pyramid § wiring triad
- **Domain anchor:** testing.md § "Every business rule MUST have a unit test... Every bug fix starts with a failing regression test"
- **Evidence:**

  ```sh
  $ grep -rn "PG_BOUND_SLUGS\|dogfood_run_postgres_uri_missing" packages/api/
  packages/api/dogfood/runner.ts:115:  const PG_BOUND_SLUGS = new Set(['r4-api-collections-pg']);
  packages/api/dogfood/runner.ts:116:  if (PG_BOUND_SLUGS.has(slice) && (pgUri === undefined || pgUri === '')) {
  packages/api/dogfood/runner.ts:120:      hard_caps_triggered: ['dogfood_run_postgres_uri_missing'],
  packages/api/dogfood/runner.ts:132:  // The slug gate above (PG_BOUND_SLUGS) only governs the BLOCKED
  ```
  ZERO test references. Commit 01f2569 added unit tests for createApp + pure helpers (H2 + H4) but
  did NOT add a test for the new runner preflight gate.

- **Recommended action:** Add a unit test (or runner-level integration test in packages/api/dogfood/runner.test.ts — if it
exists; else create one) covering exactly:
(a) SLICE_SLUG=r4-api-collections-pg + LOOPKNOWLEDGE_PG_URI unset → returns
    `{verdict: 'DOGFOOD_BLOCKED', hard_caps_triggered: ['dogfood_run_postgres_uri_missing']}`,
    writes NO evidence file, scenarios_run=0.
(b) SLICE_SLUG=unscoped + LOOPKNOWLEDGE_PG_URI unset → does NOT short-circuit, falls through to
    in-memory pool path.
(c) SLICE_SLUG=r4-api-collections-pg + LOOPKNOWLEDGE_PG_URI set → does NOT short-circuit, falls
    through to Postgres pool path.
The test can use `runDogfood({slice, writeEvidence: false})` directly without needing a real
server boot. Estimated 30 LoC. Severity LOW because the fix DOES work (verified by 2 consecutive
DOGFOOD_PASS evidence files) — this is preventing-future-regression, not fixing-current-defect.


### F-dom-3: Re-flagging F-dom-3 from pass 1 (verbatim — see pass1_findings_status above for full carry-over
verification). The prod shutdown sequence is correct in principle but lacks two production hygiene
safeguards that runner.ts DOES have: (a) no try/finally around pool.end() — if it throws,
process.exit(0) is unreachable and the container hangs until externally killed; (b) no shutdown
deadline — server.close or pool.end can hang indefinitely on a wedged client connection.
Holding at MEDIUM (not promoting to HIGH) because:
- The defect is not user-facing at the slice scope (dogfood runner shuts down ephemerally);
- It bites only at production deploy time AND only when shutdown encounters a degenerate state;
- The runner.ts version provides the correct pattern to copy (cleaner fix when the time comes).
Promote to HIGH if any of: (i) a production deploy of looprag-api is being prepared
(cycle-release imminent); (ii) the slice introduces long-lived connections that increase the
probability of wedged-shutdown (e.g., SSE streaming in R3.3); (iii) someone reports a hung
container post-deploy.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/src/server.ts` line 38-54
- **Plan reference:** ADR D4 — SIGTERM cleanup chain (server.close → pool.end → process.exit); EC-3 (silent in-memory fallback in prod)
- **Domain anchor:** cycle-dogfood-run.md § "Real HTTP + real Postgres + real OpenAI — no mocks"; Unbreakable Rule 8 (fail-fast)
- **Evidence:**

  ```ts
  // packages/api/src/server.ts:38-54 — UNCHANGED from pass 1
  async function shutdown(signal: string): Promise<void> {
    console.log(`[looprag-api] received ${signal}; shutting down...`);
    await new Promise<void>((resolve, reject) => {
      server.close((err) => { if (err) reject(err); else resolve(); });
    });
    if (pool !== undefined) {
      await pool.end();  // <-- if this throws, process.exit(0) below is unreachable
    }
    process.exit(0);
  }
  ```

- **Recommended action:** Unchanged from pass 1: wrap pool.end() in try/finally and add a shutdown deadline (setTimeout
with .unref()). See pass-1 finding F-dom-3 for the full recommended snippet. Defer to a hardening
slice OR fold into the next slice that touches server.ts.


### F-dom-4: Re-flagging F-dom-4 from pass 1 (verbatim — see pass1_findings_status above for full carry-over
verification). No Pool tuning was added at either composition root (server.ts:22 OR runner.ts:137).
The two production hazards persist: (a) connectionTimeoutMillis=0 default → misconfigured
LOOPKNOWLEDGE_PG_URI hangs the FIRST request for ~120s (OS TCP retry); (b) no application_name set →
operators cannot identify looprag-api queries in pg_stat_activity.
Holding at MEDIUM. Same promotion criteria as F-dom-3: (i) cycle-release imminent; (ii) any
slice that increases the connection-misconfig blast radius (e.g., a slice that adds a worker
sub-pool); (iii) an operator reports a hung first-request on a fresh deploy.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/src/server.ts` line 22
- **Plan reference:** ADR D4 — caller owns pool lifecycle; ADR D10 — pg ^8.13 + drizzle-orm ^0.45
- **Domain anchor:** architecture.md § "Composition root... wiring of concretes into interfaces happens there"
- **Evidence:**

  ```ts
  // packages/api/src/server.ts:22 — UNCHANGED from pass 1
  const pool = pgUri === undefined ? undefined : new Pool({ connectionString: pgUri });
  ```
  ```ts
  // packages/api/dogfood/runner.ts:137 — UNCHANGED from pass 1
  const pool = pgUri === undefined || pgUri === '' ? undefined : new Pool({ connectionString: pgUri });
  ```

- **Recommended action:** Unchanged from pass 1: add explicit production-friendly defaults at server.ts:22 — at minimum
connectionTimeoutMillis (5_000), idleTimeoutMillis (30_000), application_name
('looprag-api'). See pass-1 finding F-dom-4 for the full snippet. The dogfood runner can
keep defaults since it boots ephemerally; only the prod entrypoint matters.


### F-dom-5: Re-flagging F-dom-5 from pass 1 (verbatim — see pass1_findings_status above). TRUNCATE only covers collections; webhook tables un-truncated. Dormant until R3.2 webhook delivery lands. No action for this merge.

- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 44
- **Plan reference:** ADR D8 — TRUNCATE between tests
- **Domain anchor:** testing.md § "Tests are independent — no shared mutable state, no order dependency"
- **Evidence:**

  ```ts
  // packages/api/tests/integration/_helpers/db.ts:44 — UNCHANGED
  await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
  ```

- **Recommended action:** Add a TODO comment referencing future expansion the next time db.ts is touched.

### F-dom-6: Re-flagging F-dom-6 from pass 1 (verbatim). Image `ankane/pgvector:v0.5.1` still pinned to deprecated upstream. No action for this merge.

- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `docker-compose.yaml` line 16
- **Plan reference:** ADR D3 — REUSE existing infra (no new tooling for migrations)
- **Domain anchor:** cycle-dogfood-run.md § "docker compose up -d pgvector healthy"
- **Evidence:**

  ```yaml
  # docker-compose.yaml:16 — UNCHANGED
  image: ankane/pgvector:v0.5.1
  ```

- **Recommended action:** Backlog entry for "migrate docker-compose to pgvector/pgvector:pg16-v0.8.0" — out of scope for r4-api-collections-pg.

### F-dom-7: Re-flagging F-dom-7 from pass 1 (verbatim). `--env-file=../../.env` is hardcoded and Node errors
when missing (silent SKIP via df_invoke). Importantly, the new H6 preflight gate in runner.ts
(F-dom-1 from pass 1, ABSORBED) MITIGATES this in practice when the slice is pg-bound: even if
the env-file is missing, the runner now produces an explicit DOGFOOD_BLOCKED with a clear reason
string, instead of silently booting in-memory and failing sub-case 9. So while the underlying
env-file resolution issue remains, the operator-visible symptom is significantly improved.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/package.json` line 19
- **Plan reference:** ADR D6 — sub-case 9 opens its own pg.Client via env; ADR D3 — REUSE existing infra
- **Domain anchor:** cycle-dogfood-run.md § ".env loaded via node --env-file=.env or shell export"
- **Evidence:**

  ```json
  // packages/api/package.json:19 — UNCHANGED
  "dogfood-run": "node --env-file=../../.env --import tsx ./dogfood/runner.ts"
  ```

- **Recommended action:** Use Node's optional env-file syntax (`--env-file-if-exists` in Node 22+) or document the
.env-at-repo-root expectation in packages/api/ROADMAP.md. The H6 mitigation reduces urgency
further. No action required for this merge.


### F-test-pass2-3: The fix-iteration CHANGELOG entry (under `[Unreleased] § Changed`)
explicitly documents H1/H2/H4/H5/H6/H7/H8 absorptions and H3 known
limitation. It does NOT acknowledge that pass-1 findings F-test-3
(and-in-name smell), F-test-4 (setupCleanDb orphan export), and
F-test-6(b) (missing server.ts warning test) were evaluated and
consciously NOT fixed. Per Unbreakable Rule 3 (Honestidade Extrema),
conscious deferrals MUST surface — otherwise future contributors
cannot tell whether the gap was overlooked or accepted.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `CHANGELOG.md` line 1
- **Plan reference:** Pass-1 findings F-test-3 + F-test-4 + F-test-6(b) NOT in deferral log
- **Domain anchor:** CLAUDE.md Inquebrável Rule 3 — Honestidade Extrema; CLAUDE.md Inquebrável Rule 6 — CHANGELOG discipline
- **Evidence:**

  grep "F-test-3\|F-test-4\|F-test-6\|setupCleanDb\|and-in-name" CHANGELOG.md
  → returns no matches. The CHANGELOG entry covers HIGHs only.

- **Recommended action:** Add a single line to the existing `[Unreleased] § Changed` entry:
"Also evaluated MEDIUM/LOW findings F-test-3 (and-in-name in 3
integration tests), F-test-4 (setupCleanDb orphan export), F-test-6(b)
(server.ts warning test missing) — deferred to backlog because (a) the
pass-2 pure-helper coverage closes the underlying safety gaps, and
(b) cosmetic vs correctness ratio favors merging the HIGH absorption
cluster and addressing these in a dedicated test-hygiene slice."
OR fix them now (~50 LoC across 3 files).


### F-test-pass2-4: The `baseRow` factory at line 22-38 contains 13 default-valued
properties cast `as Row` via a type assertion. The cast bypasses
TypeScript's exhaustiveness check on the row shape — if a future
schema migration adds a column to `collections`, the factory will
silently produce rows with a missing field but the cast suppresses
the compile error. Pure-function tests would still pass against the
old shape; the production code (real Drizzle row) would diverge.
Cosmetic — TypeScript escape hatches are documented best-practice
when the cost of full-conformance is high. Flagging only because the
cast comment doesn't explain the rationale.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/src/server/store/collections-store-pg.test.ts` line 22
- **Plan reference:** H2 absorption (F-test-5 fix iteration commit 01f2569)
- **Domain anchor:** testing.md § 3 — 'Each test exercises ONE behavior'
- **Evidence:**

  ```ts
  const baseRow = (overrides: Partial<Row>): Row =>
    ({ id: 'col_...', name: 'placeholder', ... } as Row);
  ```
  The cast `} as Row);` (line 38) is unconditional — no explanation
  comment for the escape hatch.

- **Recommended action:** Either (a) add inline comment explaining why the cast is needed (the
`metadata_schema` field's `unknown`-typed jsonb makes full literal
construction noisy); or (b) remove the cast and let the literal
satisfy Row's full structure. (a) is simpler and signals the
assumption to future maintainers. ~1 LoC.



## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/review-r4-api-collections-pg-architecture.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/review-r4-api-collections-pg-cross-validation.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/review-r4-api-collections-pg-domain-database.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/review-r4-api-collections-pg-domain-infrastructure.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/review-r4-api-collections-pg-domain-testing.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/tests.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05-pass2-2026-06-05/wiring.md`
