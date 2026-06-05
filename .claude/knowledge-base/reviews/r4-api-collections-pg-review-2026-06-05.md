# Review: r4-api-collections-pg

**Date:** 2026-06-05
**Verdict:** NEEDS_FIXES
**Reviewers (spawned agents):** 7 (review-r4-api-collections-pg-architecture, cross-validation, review-r4-api-collections-pg-domain-database, review-r4-api-collections-pg-domain-infrastructure, review-r4-api-collections-pg-domain-testing, tests, review-r4-api-collections-pg-wiring)
**Total findings:** 38

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 9 |
| MEDIUM | 15 |
| LOW | 11 |
| INFO | 3 |

## HIGH findings (9)

### F-arch-1: `looprag/vectorstore` subpath export leaks raw Drizzle table
definitions across the lib→api architectural boundary, violating
architecture.md § 6 ("leaky abstractions") and § 3 ("public API is
the contract — minimize it").


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/rag/package.json` line 72
- **Plan reference:** T1.1 + ADR D10 (deps) + EC-4 absorbed
- **Evidence:**

  ```json
  // packages/rag/package.json:72-75
  "./vectorstore": {
    "types": "./src/vectorstore/index.ts",
    "default": "./src/vectorstore/index.ts"
  }
  ```
  Consumer code (packages/api/src/server/store/collections-store-pg.ts:47)
  imports the raw Drizzle table:
  ```ts
  import { collections } from 'looprag/vectorstore';
  ```
  `collections` is a `pgTable(...)` returning a Drizzle internal
  object whose shape changes with every Drizzle major. This now
  couples `looprag-api` to:
    - the exact `drizzle-orm` version used by `looprag`
    - the exact column layout of the `collections` table (metadata_schema
      + 10 other columns), even though api uses only 4
    - the lib's persistence layer (lib is documented as "stateless by
      design" in ADR D1's rationale — directly contradicted)

- **Recommended action:** Add an ADR (e.g., D11) recording the trade-off. Options to consider
for a follow-up slice:
(a) Move the Drizzle schema to a shared workspace package
    (e.g., `looprag-schema`) that both lib and api depend on,
    letting `looprag` keep its "lib is stateless" identity.
(b) Inline the api's own minimal Drizzle table (4 columns) inside
    `packages/api/src/server/store/` — api owns its own slice-mínimo
    schema; the lib's richer schema stays internal to lib.
(c) Expose a stable narrowed type (`CollectionSchemaRef`) instead of
    the raw `pgTable` so api consumers don't depend on Drizzle's
    internal table shape.
For this PR: at minimum document the coupling explicitly in the rag
package README and pin both packages to the same Drizzle major in
pnpm-workspace constraints so accidental drift is caught at install.


### F-arch-2: Dogfood runner hard-codes the slice slug `'r4-api-collections-pg'`
to decide whether to inject a `pg.Pool`. This violates OCP: every
future slice that needs Postgres (documents, chunks, retrievals…)
must edit `runner.ts` to add its slug. The plan's ADR D6 envisioned
the env-gate as scenario-local, not runner-local.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/dogfood/runner.ts` line 113
- **Plan reference:** T4.2 + ADR D6
- **Evidence:**

  ```ts
  // packages/api/dogfood/runner.ts:113-115
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  const usesPg = slice === 'r4-api-collections-pg' && pgUri !== undefined && pgUri !== '';
  const pool = usesPg ? new Pool({ connectionString: pgUri }) : undefined;
  ```
  The runner is a generic scenario executor — it should not know
  which slug needs which dependency. Coupling to a specific slug
  means R4.1.3 (documents) cannot reuse the runner unchanged; the
  runner becomes a switch-case that grows linearly with the catalog.
  Additionally `scenario.ts:223` also hard-codes the same slug,
  so the slug-detection logic is duplicated in two places (DRY
  violation that compounds the OCP issue — fixing slugs requires
  synchronized edits).

- **Recommended action:** Invert the dependency: have scenarios declare what they need, not
have the runner know about scenarios. Concretely:
(a) Read `LOOPKNOWLEDGE_PG_URI` unconditionally — if set, build the pool.
    Inject it into `createApp` regardless of slug. Scenarios that
    don't touch Postgres simply don't observe it; the in-memory
    path is dead code at boot but harmless.
(b) OR: introduce a `scenarios/{slug}/setup.ts` optional file that
    the runner imports if present; setup returns `{ createAppOptions }`
    per scenario. Composition root stays in the runner, but the
    policy lives next to the scenario.
Either way: remove the hard-coded slug from both runner.ts and
scenario.ts; track via an ADR before the next slice lands.


### F-arch-3: Plan T1.2 explicitly required `collections-store-pg.test.ts` with
≥ 7 unit tests (RED-GREEN-REFACTOR enumerated 7 specific tests),
and T2.1 required `app.test.ts` with 2-3 wiring tests. Neither
file exists. The implementation log § "Plan deviations" admits
this as a pragmatic skip, but no ADR was filed and `/plan-improve`
was not re-run with the reduced scope. cycle-implement.md § Hard
gates requires "the failing test FIRST" (TDD RED); skipping unit
tests bypasses that gate.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 1
- **Plan reference:** T1.2 Acceptance Criteria — "Unit tests (7+ via fake-pool) all PASS"
- **Evidence:**

  ```bash
  $ find packages/api -name "collections-store-pg.test.ts" -o -name "app.test.ts"
  # (empty)
  ```
  Implementation log line 259 (`.claude/knowledge-base/implementations/r4-api-collections-pg-implementation.md`):
  ```
  1. **T1.2 unit tests skipped**: plan called for 9 unit tests via
     fake-pool mocks. Pragmatic deviation — drizzle internals are too
     brittle to mock without re-implementing the query builder; T3.2's
     10 integration scenarios against real Postgres provide superior
     coverage with less maintenance burden.
  ```
  Architectural consequence: the DIP boundary has NO test that runs
  without Postgres. Contract tests cover the in-memory branch; only
  integration tests (gated on `LOOPKNOWLEDGE_PG_URI`) cover the pg branch.
  In CI without docker-compose, the pg branch is uncovered — the
  adapter's row mapping (`mapRow`, `synthesizeName` reversal) has
  no fast unit feedback. EC-2's "exact-match reversal" invariant is
  only exercised in the integration suite.

- **Recommended action:** Two acceptable paths:
(a) File an ADR ratifying the deviation: "we test the pg adapter
    only via real-Postgres integration tests; consequence is the
    adapter is uncovered in CI when pgvector is unavailable". The
    ADR should specify how CI ensures pgvector is always available
    (currently the integration suite is `describe.skipIf`!).
(b) Add minimal unit tests targeting the pure functions:
    `synthesizeName(id)` and `mapRow(row)` — these are
    drizzle-independent, deterministic, and capture the EC-2
    invariant in milliseconds. ~30 LoC, no fake-pool needed.
Recommended: (b). It restores the TDD red-green gate the plan
promised without paying the drizzle-mocking tax.


### F-dom-db-1: `PostgresCollectionsRepository` has ZERO unit tests. The companion file
`collections-store-pg.test.ts` prescribed by plan T1.2 was never created.
`app.test.ts` (plan T2.1) was also never created. The implementation log
(line 259) acknowledges the deviation citing "drizzle internals are too
brittle to mock" and substitutes the 10 integration scenarios. The
pragmatic substitution is defensible IF the integration tests cover all
branches — but they do not. Branches uncovered by integration:
  - `mapRow` reverse-mapping for a legitimately-named `unnamed-foo` row
    (different from row.id.slice(-8)) — EC-2 invariant
  - `mapRow` jsonb→`{}` coercion when DB column is genuinely NULL
  - `update` early-return path when row not found (`return undefined`
    before the UPDATE SQL fires) — line 117
  - PG `23505` duplicate-name error path (in-memory accepts dups; PG
    throws — see F-dom-db-2)


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 84-96
- **Plan reference:** Plan T1.2 acceptance criteria: 'Unit tests (7+ via fake-pool) all PASS'; implementation log line 259 documents the SKIP
- **Domain anchor:** Plan T1.2 RED list (9 named unit tests including test_create_inserts_row_with_metadata_alias_to_metadata_schema_column, test_mapRow_reverses_synthetic_only_when_exact_match_to_id_suffix, test_mapRow_returns_empty_obj_when_metadata_schema_is_null) + testing.md § 3 'Every business rule MUST have a unit test'
- **Evidence:**

  ```
  $ find packages/api -name '*pg*.test.ts' -not -path '*/node_modules/*'
  packages/api/tests/integration/collections-pg.integration.test.ts
  # No collections-store-pg.test.ts. No app.test.ts.
  ```
  Implementation log § "Deviations / pragmatic adjustments":
    "T1.2 unit tests skipped: plan called for 9 unit tests via fake-pool
     mocks. Pragmatic deviation..."

- **Recommended action:** Either (a) add the EC-2 reverse-mapping unit test and the
`mapRow` NULL→`{}` coercion test against a hand-rolled CollectionRow
object (no fake-pool needed — `mapRow` is a pure function), OR (b)
strengthen the integration suite by adding two scenarios: (i) a row
INSERTed with `name='unnamed-foo'` (legitimate, NOT matching
`unnamed-${id.slice(-8)}`) that survives mapRow as `"unnamed-foo"`
verbatim; (ii) a row whose `metadata_schema` is set to SQL NULL via raw
pool.query then read via `repo.get` returns `metadata: {}`. The first
option is preferable — these are pure functions and need no
infrastructure to test.


### F-dom-db-2: `collections.name` has a UNIQUE constraint at the schema level. The
`create` method does NOT translate a Postgres `error.code === '23505'
unique_violation` into a domain error — the raw pg error bubbles up to
the Hono handler, which has no `.onError` for it (see
handlers/collections.ts), so duplicate names produce a 500 response
with stack-trace exposure. The in-memory sibling silently accepts
duplicates. This is an OBSERVABLE behavior divergence between the two
repo implementations under the same `CollectionsRepository` interface
— violating the DIP/LSP intent that they be interchangeable. A
consumer running contract tests against in-memory and dogfooding
against PG would observe wildly different semantics for a
collision-y workload.

Concrete repro: POST `{name: "docs"}` twice. In-memory returns 201
both times. PG returns 201 then 500 (untyped error).


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 84-91
- **Plan reference:** Plan ADR D9 — synthetic name reconciles schema notNull().unique() with slice-mínimo accept-null contract; UNIQUE constraint NOT addressed by repo
- **Domain anchor:** schema R0.2 packages/rag/src/vectorstore/schema.ts:42 — `name: text('name').notNull().unique()`
- **Evidence:**

  ```ts
  // collections-store-pg.ts:84
  const [row] = await db
    .insert(collections)
    .values({ id, name: nameOrSynthetic, metadata_schema: ... })
    .returning();
  // No try/catch. PG raises 23505 unique_violation when name dups.
  ```
  Handler (handlers/collections.ts:47-51) just `await repository.create(body)`
  with no error trap, and there is no `app.onError` wired in `app.ts`.

- **Recommended action:** Three options, ranked by effort:
  1. (preferred for v0.0.0-rc.10) Document the divergence loudly in the
     PostgresCollectionsRepository JSDoc and add a TODO referencing a
     follow-up slice that will introduce a typed
     `CollectionAlreadyExistsError` translated to HTTP 409 by the
     handler. The two repos remain non-LSP-equivalent but the
     expectation is recorded.
  2. Catch the `23505` in `create`, throw a domain
     `CollectionNameConflictError`, and have the handler map it to
     409. Keeps DIP contract honest.
  3. Drop the UNIQUE constraint at the schema level (would require an
     R0.2 schema change — invasive; do NOT do this in R4.1.2).
Whichever is picked, surface in the CHANGELOG so consumers do not
accidentally rely on duplicate-name acceptance.


### F-dom-1: The /implement halt-loop run for r4-api-collections-pg surfaced a dogfood_run WARN because the
runner's persistence_roundtrip_pg sub-case reported "SLICE_SLUG=r4-api-collections-pg but
LOOPKNOWLEDGE_PG_URI is not set" (evidence file 2026-06-05-164706-r4-api-collections-pg/run.json
verdict: DOGFOOD_REGRESSION; prior 2026-06-05-164249-r4-api-collections-pg verdict: DOGFOOD_PASS).
Root cause: df_invoke.py does `os.environ.copy()` + adds only SLICE_SLUG. The runner script
relies on `node --env-file=../../.env` (packages/api/package.json:19) as the SOLE source of
LOOPKNOWLEDGE_PG_URI for the spawned Node process when invoked via pnpm by df_invoke. If the .env
file is absent (e.g., CI without secret materialization), gitignored (so a fresh clone never
has it), or located at a different working-tree depth (the path is relative to packages/api/
cwd), the env var is NOT propagated and the persistence sub-case fails — producing a spurious
DOGFOOD_REGRESSION evidence file that is preserved in audit trail forever, polluting the
regression baseline (next run compares against this red baseline).


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `.claude/skills/dogfood-run/scripts/df_invoke.py` line 59-67
- **Plan reference:** Plan v1.1 Final Phase Integration Validation; cycle-dogfood-run.md § preconditions; dogfood-run-golden-rule § 3 hard cap
- **Domain anchor:** cycle-dogfood-run.md § "Required environment — LOOPKNOWLEDGE_PG_URI exported AND docker compose up -d pgvector healthy"
- **Evidence:**

  ```python
  # .claude/skills/dogfood-run/scripts/df_invoke.py:63-67
  env = os.environ.copy()
  if plan_slug:
      env.setdefault("SLICE_SLUG", plan_slug)
  if not write_evidence:
      env["DOGFOOD_WRITE_EVIDENCE"] = "0"
  # NO explicit forwarding of LOOPKNOWLEDGE_PG_URI / DOGFOOD_USD_CAP / other dogfood prereqs
  ```
  ```json
  // .claude/knowledge-base/dogfood/evidence/2026-06-05-164706-r4-api-collections-pg/run.json
  "verdict": "DOGFOOD_REGRESSION",
  "errors": [ "persistence_roundtrip_pg: SLICE_SLUG=r4-api-collections-pg but LOOPKNOWLEDGE_PG_URI is not set" ]
  ```

- **Recommended action:** Two complementary fixes (both small, both within slice scope):
1. In df_invoke.py, explicitly propagate the documented dogfood-run prereq envs even if not
   present in os.environ — emit a clear SKIP/BLOCKED reason rather than silently running
   and failing the persistence sub-case. Concretely: if SLICE_SLUG triggers a pg-slice (the
   set is small enough to enumerate or detect via runner's own logic), pre-check that
   LOOPKNOWLEDGE_PG_URI is set in env before invoking pnpm; on absence, return a synthesized
   DOGFOOD_BLOCKED dict with reason='LOOPKNOWLEDGE_PG_URI not propagated to df_invoke env' so the
   operator sees the gap and no false-positive REGRESSION evidence file is written.
2. In runner.ts, when SLICE_SLUG identifies a pg-bound slice (currently hardcoded
   'r4-api-collections-pg' at line 114) AND LOOPKNOWLEDGE_PG_URI is unset, emit DOGFOOD_BLOCKED
   (hard cap #3 per golden rule) BEFORE the scenarios run — not after sub-case 9 fails.
   Currently the runner happily boots in in-memory mode, sub-case 9 returns failed result,
   regression detector promotes it to DOGFOOD_REGRESSION. The correct hard-cap behavior is
   BLOCKED at preflight, which writes no failure evidence and does not pollute baseline.


### F-test-1: EC-2 invariant test asymmetrically covers only ONE direction. Test 9b
("EC-2 invariant") verifies null→synthesize→reverse, but does NOT verify
the OPPOSITE — that a legitimate POST with name="unnamed-foo" survives
the round-trip without being clobbered to null. The whole point of EC-2's
exact-match fix (`row.name === 'unnamed-' + row.id.slice(-8)`) is precisely
to prevent that data-corruption case. A prefix-based regression
(e.g., a future "fix" that re-introduces `startsWith('unnamed-')`) would
be 100% green against the current test suite.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 204
- **Plan reference:** Absorbed EC-2 (T1.2 mapRow + ADR D9) + implementation-contract RED checkpoint: 'test_mapRow_reverses_synthetic_only_when_exact_match_to_id_suffix (EC-2 — `unnamed-foo` MUST preserve as "unnamed-foo")'
- **Domain anchor:** testing.md § 3 — 'Every bug fix starts with a failing regression test'; testing.md § 4 — 'Test ... edge cases'
- **Evidence:**

  ```ts
  // 9b — synthetic name (EC-2 invariant): POST with null name persists synthetic in DB but reads back null via API
  it('persistence_roundtrip with null name — synthetic stored in DB, mapRow reverses for HTTP', async () => {
    const pool = await getPool();
    const app = createApp({ pool });
    const created = await postCollection(app);            // <-- only null path
    expect(created.name).toBeNull();
    ...
  });
  ```
  No matching `it('preserves legitimate "unnamed-foo" name through SELECT', ...)` in the suite.
  collections-store-pg.ts line 39 explicitly says "This keeps legitimate names
  like `unnamed-foo` intact" — but no test pins that invariant.

- **Recommended action:** Add a third integration scenario: `it('EC-2 — legitimate "unnamed-foo" name
preserved through Postgres roundtrip', async () => { ... postCollection({
name: "unnamed-foo" }) → expect SELECT shows "unnamed-foo" → expect HTTP
GET returns "unnamed-foo" (NOT null) })`. Also test the boundary case
where a user happens to name a collection `unnamed-${someOtherId.slice(-8)}` —
cuid2 randomness means the test can use a contrived 8-char suffix that
cannot collide with the cuid2 generated id.


### F-test-2: Dogfood scenario uses fixed names (`dogfood-s001`, `list-target`,
`getbyid-target`, `patch-original`, `patch-renamed`, `delete-target`,
`pg-roundtrip`) but the dogfood runner does NOT truncate the
`collections` table between runs (`grep TRUNCATE` on dogfood/ returns
empty). Schema declares `name notNull().unique()`. Second invocation
of `SLICE_SLUG=r4-api-collections-pg pnpm dogfood-run` against the SAME
Postgres without manual TRUNCATE will get UNIQUE violation 23505 from
sub-cases 2, 5, 6, 7, 8, AND 9. The handler has no try/catch on
`repository.create()` (handlers/collections.ts:49), so the violation
propagates as an uncaught exception → 500 → sub-case fails.
Integration test suite escapes this because vitest's `beforeEach(truncateAll)`
runs every test. Dogfood-run does not. This is a latent flakiness
bomb that will surface the SECOND time anyone re-runs dogfood after
a regression investigation.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` line 60
- **Plan reference:** ADR D6 + D8 (dogfood scenario evolution + TRUNCATE pattern). Schema R0.2: collections.name notNull().unique()
- **Domain anchor:** testing.md § 3 — 'Tests must be deterministic. If a test fails intermittently (flaky), it is a bug'
- **Evidence:**

  ```bash
  $ grep -rn "TRUNCATE\|truncateAll" packages/api/dogfood/
  # (no output)
  ```
  Sub-case 9 uses literal `pg-roundtrip`:
  ```ts
  const created = (await (await _postCollection(ctx, { name: 'pg-roundtrip' })).json())
  ```
  Schema: `name: text('name').notNull().unique()` (packages/rag/src/vectorstore/schema.ts:42).
  No catch handler: collections.ts handler.post → `await repository.create(body)`
  → Drizzle propagates pg unique-violation as PostgresError 23505 → uncaught.

- **Recommended action:** Pick one: (a) make each sub-case randomize its name (e.g.,
`name: \`pg-roundtrip-${Date.now()}\``) so each run is unique;
(b) add a pre-run TRUNCATE step in runner.ts under a new env flag
`DOGFOOD_TRUNCATE_BEFORE_RUN=1`; (c) document the manual cleanup
requirement in expected.md and ensure CI always starts from a fresh
container (current `docker compose up -d` does NOT recreate volume —
data persists across CI runs).
Option (a) is most KISS and aligns with how integration tests handle
it (per-test isolation rather than per-suite cleanup).


### F-wire-2: `update()` performs read-modify-write across TWO separate Drizzle queries with no
transaction or row lock between them. Concurrent PATCH/PATCH or DELETE/PATCH on the
same row will silently lose updates (the second writer reads stale state at step 1,
then overwrites the first writer's changes at step 3).


- **Found by:** review-r4-api-collections-pg-wiring
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 110
- **Plan reference:** T1.2 / ADR D5 (Drizzle query patterns); no plan ADR addresses concurrency
- **Evidence:**

  Lines 111-115: SELECT row.
  Lines 119-128: build merged values from existing row + input.
  Lines 130-138: UPDATE with merged values.
  No db.transaction() wrapper; no SELECT FOR UPDATE; no optimistic version column.
  The slice-mínimo handler at packages/api/src/server/handlers/collections.ts:64-70
  passes the full PATCH body to update(); two operators racing on the same id under
  Postgres mode will produce last-writer-wins with no concurrency detection.
  The in-memory sibling has the same shape (collections-store.ts:71-85) but is
  single-process, so the race window is effectively zero — Postgres opens a real one.

- **Recommended action:** For slice-mínimo (R4.1.2 only collection records): wrap the SELECT + UPDATE in a single
`db.transaction(async tx => { ... })`. Cheapest fix that closes the race; trivial Drizzle
API. Document the choice in an ADR addendum to D5 so the next slice (R4.1.3
documents/chunks) inherits the convention. As an explicit non-goal, do NOT introduce an
optimistic-locking version column in this slice — that's a schema change owned by a later
ADR. The race is currently unobservable by any test (sub-case 9 only POSTs; integration
tests are serial within Promise.all of distinct ids), which is why neither /implement nor
/code-quality flagged it — but `/review` is the contracted gate for system-correctness
hazards that pass type+lint+gates.



## MEDIUM findings (15)

### F-arch-4: `update()` performs SELECT-then-UPDATE without a transaction or
row lock, creating a TOCTOU race. Concurrent DELETE between the
two queries surfaces as "not found" to the caller even though the
original row existed when the SELECT returned. Diagnoses become
harder because the failure mode is indistinguishable from "id was
never valid". Also: two round-trips where one DML statement would
suffice (drizzle supports `.returning()` on UPDATE).


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 110
- **Plan reference:** T1.2 — update() impl
- **Evidence:**

  ```ts
  // packages/api/src/server/store/collections-store-pg.ts:110-138
  async update(id: string, input: UpdateCollectionInput): Promise<Collection | undefined> {
    const existing = await db
      .select()
      .from(collections)
      .where(eq(collections.id, id))
      .limit(1);
    const existingRow = existing[0];
    if (existingRow === undefined) return undefined;
    // ... compute nextName/nextMetadata from existingRow
    const [updated] = await db
      .update(collections)
      .set({ name: nextName, metadata_schema: nextMetadata, updated_at: new Date() })
      .where(eq(collections.id, id))
      .returning();
    if (updated === undefined) return undefined; // TOCTOU branch
    return mapRow(updated);
  }
  ```
  The function reads to compute the partial-update values, then
  writes. If two HTTP PATCH calls race (or PATCH races with DELETE),
  the second one will either lose its update silently (overwriting
  concurrent edits) or return `undefined` despite the operator
  knowing the id was valid 50 ms ago.

- **Recommended action:** Either:
(a) Wrap SELECT + UPDATE in a transaction with `SELECT ... FOR UPDATE`
    so concurrent writers serialize.
(b) Eliminate the SELECT by issuing a single UPDATE that uses SQL
    COALESCE for partial fields, leveraging `.returning()` to detect
    row existence — one round trip, no race window.
Option (b) is simpler and matches the slice-mínimo budget. The
synthetic-name reversal in mapRow still works (it reads the row
that was actually written). Add a regression test under integration
that races two PATCH calls and asserts both UPDATEs are observable
(no lost write).


### F-arch-5: Handler's default parameter
`repository: CollectionsRepository = createInMemoryCollectionsRepository()`
creates a hidden DIP bypass: any caller that invokes
`registerCollectionsRoutes(app)` without a repository gets an
isolated, undiscoverable in-memory store. The composition root
(`app.ts`) is no longer the single place that resolves the
repository — the handler also instantiates one. Per
architecture.md § 1: "Composition root is at the top … never deep
inside business code."


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/handlers/collections.ts` line 45
- **Plan reference:** T2.1 — handler unchanged claim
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
  Plan said "Handler `packages/api/src/server/handlers/collections.ts`
  NÃO MUDA" (T2.1 line 36) but the diff shows the handler was
  modified: all `repository.*()` calls became `await repository.*()`
  (necessary for the async interface). That's a legitimate change
  and small in scope, but the unchanged-default-param pattern was
  a prior choice; this slice is the right moment to revisit it
  because the composition story is now multi-implementation.

- **Recommended action:** Make the repository parameter REQUIRED. The single caller is
`app.ts` which always passes one. Drop the default. Add a unit
test asserting `registerCollectionsRoutes(app)` is a compile
error (or runtime throw). This restores "composition root at the
top" — the handler becomes purely a route binder; repository
lifecycle is owned by `app.ts` only. Update the F-dom-1 comment
to point at `app.ts` instead of being a self-defense in the
handler.


### F-arch-6: Doc/code drift inside the same slice. expected.md heading says
"Sub-cases (9 — …)" but its "Concurrency safety" section at line
68 still asserts "All 8 sub-cases are executed via Promise.all".
Scenario code at scenario.ts:292-302 runs 9 sub-cases via
Promise.all. The doc is half-updated.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` line 9
- **Plan reference:** T4.1 Acceptance Criteria — expected.md updated
- **Evidence:**

  ```markdown
  # packages/api/dogfood/scenarios/s001-collection-crud/expected.md:9
  ## Sub-cases (9 — R4.1.1 baseline + R4.1.2 persistence_roundtrip_pg)
  ...
  # line 68
  ## Concurrency safety
  All 8 sub-cases are executed via `Promise.all` because each one
  creates its OWN collection (no cross-sub-case dependency). …
  ```
  ```ts
  // packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts:292-302
  const subCases = await Promise.all([
    _subCase1_status201WithIdPattern(ctx),
    ...
    _subCase9_persistenceRoundtripPg(ctx),
  ]);
  ```
  Beyond the count mismatch, sub-case 9 opens its own pg.Client
  and runs concurrently with the other 8 HTTP calls — this is a
  different invariant than "no cross-sub-case dependency" because
  sub-case 9 reads what sub-case 5 wrote (both observe the same
  `collections` table). The doc should make the cross-layer
  Promise.all safety claim explicit.

- **Recommended action:** Update line 68 to read "All 9 sub-cases run via Promise.all"
AND explain why sub-case 9's raw pg.Client SELECT is safe under
concurrency with HTTP-driven INSERTs (it queries only its own
`created.id`, so other sub-cases' rows are invisible to its
WHERE clause). One paragraph. Adds < 10 LoC of prose.


### F-arch-7: The `lint` script masks all failures with `|| true`:
`"lint": "eslint 'src/**/*.ts' --no-error-on-unmatched-pattern || true"`.
Plan Global DoD says "Zero lint warnings: `pnpm --filter
looprag-api lint` exit 0", and the implementation log line 267
records "`lint` → exit 0 (eslint not installed; script `|| true`)" —
i.e., the gate passes by definition, not by enforcement. Code
quality regressions slip through silently. This was inherited from
a prior slice but the api package is now non-trivial (3 stores,
6 handlers, integration helpers); the masking is now actively
dangerous.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/package.json` line 13
- **Plan reference:** T1.1 + Global DoD — lint exit 0
- **Evidence:**

  ```json
  // packages/api/package.json:13
  "lint": "eslint 'src/**/*.ts' --no-error-on-unmatched-pattern || true",
  ```
  Implementation log line 267:
  ```
  - [x] `pnpm --filter looprag-api lint` → exit 0 (eslint not
        installed; script `|| true`)
  ```
  Compare to packages/rag/package.json:90 which uses
  `"lint": "eslint 'src/**/*.ts' --no-error-on-unmatched-pattern"`
  — same pattern WITHOUT the `|| true`. The api is the outlier.

- **Recommended action:** Either install eslint as a devDep in packages/api (mirroring
packages/rag) and remove `|| true`, or remove the lint script
entirely from package.json. A script that always exits 0 is
worse than no script — it lies to the gate. If installing eslint
now is out of scope for this slice, file a follow-up task and
remove `|| true` so the script fails fast with a clear "eslint
not installed" message.


### F-dom-db-3: Three subtle NULL/empty-object asymmetries between the in-memory
and Postgres implementations of `CollectionsRepository`:

  (a) READ — `mapRow` coerces NULL `metadata_schema` to `{}` (line 70).
      The in-memory sibling stores whatever you give it (including
      `null`, even though the TS type forbids it — `Record` is non-
      nullable but the runtime does not check). After a roundtrip via
      PG, `metadata` is ALWAYS `{}` if the input was `null` or
      `undefined`. After the in-memory roundtrip, it is whatever you
      inserted.
  (b) UPDATE — line 128: `(input.metadata ?? null)`. Passing
      `metadata: null` to PATCH stores SQL NULL (then GET returns
      `{}`). Passing `metadata: null` to PATCH against in-memory
      stores literal `null` (then GET returns `null` — see
      collections-store.ts:81). Different observable HTTP behaviors
      for the same input under the same interface.
  (c) CREATE — empty `{}` is passed through unchanged to jsonb (good),
      but `undefined` → NULL in DB → `{}` on read. The in-memory
      sibling line 56 defaults to `{}` and stores it. Both produce
      `{}` on read for this happy path, but the underlying DB state
      differs (NULL vs `'{}'::jsonb`), which matters for subsequent
      queries that filter on `metadata_schema IS NOT NULL`.

Net effect: the two repos are not Liskov-substitutable under the
`CollectionsRepository` contract. The integration suite hides this
because it only ever tests one implementation at a time.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 70 and 125-128
- **Plan reference:** Plan ADR D5 — slice-mínimo Collection shape preserved bidirectionally
- **Domain anchor:** Collection.metadata is Readonly<Record<string, unknown>> (collections-store.ts:18) — not nullable in TypeScript shape
- **Evidence:**

  ```ts
  // collections-store-pg.ts:70
  metadata: (row.metadata_schema as Record<string, unknown> | null) ?? {},
  // line 125-128
  const nextMetadata =
    input.metadata === undefined
      ? existingRow.metadata_schema
      : ((input.metadata ?? null) as CollectionRow['metadata_schema']);
  ```
  ```ts
  // collections-store.ts:81 (in-memory sibling)
  metadata: input.metadata === undefined ? existing.metadata : input.metadata,
  ```

- **Recommended action:** Normalize at the boundary in BOTH directions consistently. Pick one
semantics — most likely "metadata is always an object; NULL is not
representable in this contract" — and enforce it in both repos:
  - In-memory: coerce `input.metadata ?? {}` on create + update.
  - Postgres: keep current read coercion; on update, write `{}` (not
    NULL) when `input.metadata === null` to keep DB rows
    NULL-free.
Add a contract test (runs against both repos) asserting metadata is
never `null` after any operation. This closes the DIP/LSP gap
F-dom-db-2 also touches.


### F-dom-db-4: `update` does two non-atomic statements via the SAME `drizzle(pool)`
instance: a SELECT (line 111-115) to fetch the existing row, then an
UPDATE (line 130-138). These are two separate connection
acquisitions from the pool with no transaction wrapper. Between the
two, a concurrent DELETE on the same id can fire, causing the SELECT
to find the row, the UPDATE to find nothing, and `update` to return
`undefined` correctly — but the intermediate state is non-isolated.
Worse: a concurrent UPDATE between the two statements would have its
changes silently OVERWRITTEN because the second UPDATE re-applies
the `existingRow.name` if `input.name === undefined` (line 121:
`existingRow.name`).

Concrete data-loss scenario: client A sends PATCH `{metadata: {a:1}}`
and client B simultaneously sends PATCH `{name: "renamed"}`. If A's
SELECT lands first, B's UPDATE commits, then A's UPDATE re-applies
A's old observed name — B's rename is lost. No locking, no
`FOR UPDATE`, no optimistic concurrency token.

The slice-mínimo currently has zero documented multi-writer
expectations, so this is real-but-low-probability today, but it will
bite at the first multi-tenant load.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 110-142
- **Plan reference:** testing.md § 6 — Tests should not be flaky; testing.md § 3 — Every business rule MUST have a unit test
- **Domain anchor:** Drizzle/pg connection-per-query model; no explicit transaction wrapping
- **Evidence:**

  ```ts
  // collections-store-pg.ts:110-138
  async update(id, input) {
    const existing = await db.select().from(collections)
      .where(eq(collections.id, id)).limit(1);  // <-- statement 1
    const existingRow = existing[0];
    if (existingRow === undefined) return undefined;
    const nextName = input.name === undefined
      ? existingRow.name   // <-- read may be stale
      : ...;
    const [updated] = await db.update(collections)
      .set({ name: nextName, ... })
      .where(eq(collections.id, id)).returning();  // <-- statement 2
    ...
  }
  ```

- **Recommended action:** Two options:
  1. (Preferred — KISS) Collapse to ONE statement: UPDATE ... SET
     name = COALESCE($1, name), metadata_schema = COALESCE($2,
     metadata_schema) WHERE id = $3 RETURNING *. Use sentinel SQL
     defaults so undefined inputs preserve current values. One round
     trip, atomic. Slightly trickier for the EC-2 synthetic-name
     rewrite — but solvable with a CASE.
  2. Wrap in `db.transaction(async (tx) => { ... })` so SELECT +
     UPDATE share a connection with SERIALIZABLE or
     SELECT ... FOR UPDATE. Adds one network hop's worth of latency
     but preserves the current shape.
Add a unit/integration test reproducing the lost-update scenario
with Promise.all on the same id.


### F-dom-db-5: Test 5 (`GET /v1/collections returns items previously POSTed in
stable order`) asserts `body.items.map(c => c.name) === ['a', 'b']`.
The two POSTs may execute within the same microsecond on fast
hardware, in which case Postgres returns them in implementation-
defined order — the test is then flaky. Postgres `timestamp with
time zone` has microsecond precision (6 digits); modern systems can
easily fire two INSERTs within the same microsecond when no I/O
barrier separates them. testing.md § 6 forbids flaky tests as bugs.

The integration test enforces TRUNCATE between tests but does not
between sub-cases within ONE test. The two POSTs happen
sequentially via `await`, so they cannot overlap, but Node's event
loop scheduling + cuid2 in the same tick may still yield identical
`created_at` timestamps.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 111-123
- **Plan reference:** Plan T3.2 § 'GET list returns rows in created_at ASC order'
- **Domain anchor:** collections-store-pg.ts:106 — orderBy(asc(collections.created_at))
- **Evidence:**

  ```ts
  // collections-pg.integration.test.ts:115-122
  await postCollection(app, { name: 'a' });
  await postCollection(app, { name: 'b' });
  
  const res = await app.request('/v1/collections');
  ...
  expect(body.items.map((c) => c.name)).toEqual(['a', 'b']);
  ```
  ```ts
  // collections-store-pg.ts:106
  const rows = await db.select().from(collections)
    .orderBy(asc(collections.created_at));  // <-- ties => undefined order
  ```

- **Recommended action:** Two options:
  1. (Preferred) Add a secondary sort key: `orderBy(asc(created_at),
     asc(id))`. cuid2 IDs sort lexicographically in roughly
     chronological order, so this gives a stable total ordering
     even under microsecond ties. Update integration test to expect
     the deterministic ordering.
  2. Weaken the test assertion to a set-equality:
     `expect(new Set(body.items.map(c => c.name))).toEqual(new Set(['a','b']))`.
     Loses ordering coverage but matches what the impl actually
     promises.


### F-dom-2: The runner hardcodes the slice slug for pg-mode triggering: `usesPg = slice === 'r4-api-collections-pg' && pgUri !== undefined && pgUri !== ''`. This couples generic infrastructure (the runner) to a specific slice name and will not scale — the next pg-bound slice (R4.1.3 documents-pg, R4.1.4 chunks-pg per ROADMAP) will silently boot in-memory until somebody remembers to add another `|| slice === 'r4-api-documents-pg'` clause. The contract should be inverted: "use pool when LOOPKNOWLEDGE_PG_URI is set, regardless of slice slug; the in-memory fallback exists only for the slug-less / no-env case the runner already supports". The current SLICE_SLUG gate is appropriate for the SCENARIO sub-case 9 (which is slice-specific), not for the POOL injection (which is generic infrastructure).


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/dogfood/runner.ts` line 113-115
- **Plan reference:** ADR D4 — pool ownership at runner top + lifecycle in finally; ADR D6 — env-gated sub-case 9
- **Domain anchor:** architecture.md § "Composition root is at the top... All wiring of concretes into interfaces happens there"
- **Evidence:**

  ```ts
  // packages/api/dogfood/runner.ts:113-115
  const pgUri = process.env['LOOPKNOWLEDGE_PG_URI'];
  const usesPg = slice === 'r4-api-collections-pg' && pgUri !== undefined && pgUri !== '';
  const pool = usesPg ? new Pool({ connectionString: pgUri }) : undefined;
  ```

- **Recommended action:** Change the predicate to `const usesPg = pgUri !== undefined && pgUri !== ''`. The scenario-side
env gate (SLICE_SLUG !== 'r4-api-collections-pg' → skip sub-case 9) remains in scenario.ts and
continues to do its job. The runner's only responsibility is "if Postgres is reachable, wire
it; else in-memory". This also makes the runner's behavior align with src/server.ts (which
already inverts the dependency correctly — `pool = pgUri === undefined ? undefined : new Pool(...)`
at server.ts:22, without any slug coupling).


### F-dom-3: The prod entrypoint shutdown sequence is correct in principle (server.close → pool.end → process.exit) but lacks two production hygiene safeguards that the runner.ts version DOES have:
(a) No try/finally around pool.end() — if pool.end() throws (e.g., connection already broken, in-flight queries error), process.exit(0) is never reached and the container hangs until killed externally (Docker kills after timeout, costing 10-30s on every deploy). The runner uses `await closePool();` inside a finally block (runner.ts:183-186) — same pattern should apply here.
(b) No timeout safety net — both server.close and pool.end can hang indefinitely if a client connection is wedged. Production deployments need a worst-case shutdown deadline (e.g., `setTimeout(() => process.exit(1), 30_000).unref()` at the top of shutdown()) to guarantee the container exits even when graceful drain fails.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/src/server.ts` line 50-54
- **Plan reference:** ADR D4 — SIGTERM cleanup chain (server.close → pool.end → process.exit); EC-3 (silent in-memory fallback in prod)
- **Domain anchor:** cycle-dogfood-run.md § "Real HTTP + real Postgres + real OpenAI — no mocks"; Unbreakable Rule 8 (fail-fast)
- **Evidence:**

  ```ts
  // packages/api/src/server.ts:38-54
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

- **Recommended action:** Wrap the pool.end() in try/finally and add a shutdown deadline:
```ts
async function shutdown(signal: string): Promise<void> {
  console.log(`[looprag-api] received ${signal}; shutting down...`);
  const deadline = setTimeout(() => {
    console.error('[looprag-api] graceful shutdown timeout; force exit');
    process.exit(1);
  }, 30_000);
  deadline.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => { if (err) reject(err); else resolve(); });
    });
  } finally {
    if (pool !== undefined) {
      try { await pool.end(); }
      catch (err) { console.error('[looprag-api] pool.end failed:', err); }
    }
    process.exit(0);
  }
}
```


### F-dom-4: The Postgres repository factory takes a `Pool` directly. There is no pool tuning anywhere in the new code (server.ts:22 also passes only `{connectionString: pgUri}`). Default node-postgres Pool settings are: max=10, idleTimeoutMillis=10000, connectionTimeoutMillis=0 (infinite). For a slice-mínimo this is acceptable, but two of these defaults bite in production:
(a) connectionTimeoutMillis=0 — a misconfigured / firewalled LOOPKNOWLEDGE_PG_URI causes the FIRST request to hang INDEFINITELY (until the OS-level TCP retry timeout, typically ~120s). The healthz endpoint would not catch this since healthz currently doesn't probe the pool. Operators will discover the misconfig only via end-user-facing timeouts.
(b) statement_timeout not set on the connection / pool — a hung query holds a pool slot until killed manually. For collections CRUD this is unlikely, but the pattern lands here for all future R4.1.x slices to inherit.
Per ADR D4 the operator owns lifecycle; per the same ADR the pool is created at the COMPOSITION ROOT. That makes server.ts the right place to tune — but no tuning exists there either. The repository factory is opinion-free, which is correct; the gap is in the composition root.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 75-152
- **Plan reference:** ADR D4 — caller owns pool lifecycle; ADR D10 — pg ^8.13 + drizzle-orm ^0.45
- **Domain anchor:** architecture.md § "Composition root... wiring of concretes into interfaces happens there" / "Adapters implement domain interfaces"
- **Evidence:**

  ```ts
  // packages/api/src/server.ts:22
  const pool = pgUri === undefined ? undefined : new Pool({ connectionString: pgUri });
  // No max, idleTimeoutMillis, connectionTimeoutMillis, statement_timeout, application_name
  ```
  ```ts
  // packages/api/dogfood/runner.ts:115
  const pool = usesPg ? new Pool({ connectionString: pgUri }) : undefined;
  // Same — defaults only
  ```

- **Recommended action:** Add explicit production-friendly defaults at the composition root (server.ts) — at minimum a connectionTimeoutMillis (5_000 ms is reasonable to fail-fast on misconfig) and an application_name (helps Postgres-side query identification in pg_stat_activity). Example:
```ts
const pool = pgUri === undefined ? undefined : new Pool({
  connectionString: pgUri,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  application_name: 'looprag-api',
});
```
Document the choice in a brief comment referencing ADR D4. The dogfood runner can keep defaults since it boots ephemerally; only the prod entrypoint matters.


### F-test-3: Three integration tests merge two behaviors per `it()` block, against
the explicit testing.md rule. The contract test suite (which was
reviewed earlier in rc.9) keeps them split. This is a regression in
test-naming discipline:
  - Test 6: "returns 200 for existing + 404 for unknown"
  - Test 7: "renames + 404 for unknown id"
  - Test 8: "removes + 404 on second delete (non-idempotent at HTTP layer per slice-mínimo)"
When test 6 fails, the operator cannot tell from the test name whether
it is the happy-path (200) or the missing-path (404) — they have to
open the file and grep the assertion that failed. Splitting also reveals
coverage gaps faster (e.g., the metadata-roundtrip test 4 has no inverse
"PATCH metadata roundtrips" — should that be tested independently?).


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 126
- **Plan reference:** T3.2 — 9 scenarios listed (each named for one behavior)
- **Domain anchor:** testing.md § 3 — 'Each test exercises ONE behavior. "and" in the test name is a smell.'
- **Evidence:**

  ```ts
  // 6
  it('GET /v1/collections/:id returns 200 for existing + 404 for unknown', ...
  // 7
  it('PATCH /v1/collections/:id renames + 404 for unknown id', ...
  // 8
  it('DELETE /v1/collections/:id removes + 404 on second delete ...', ...
  ```
  Contract tests do NOT combine: separate `it('returns 200 ...')` and
  `it('returns 404 on unknown id')` per CRUD verb
  (packages/api/tests/contract/collections.contract.test.ts).

- **Recommended action:** Split each merged `it()` into two `it()` blocks matching the contract
suite's discipline. Net cost is ~30 LoC; benefit is clarity on which
half regressed. Optional refactor — does not block merge — but a
consistent house style across contract/integration is worth the change.


### F-test-4: `setupCleanDb` helper is defined (mirror of packages/rag) but NEVER
consumed. The integration test inlines `beforeEach(truncateAll)` +
`afterAll(closePool)` directly instead of calling the documented helper.
Result: orphan dead-code in the test infra (`grep setupCleanDb
packages/api/tests/` returns only the helper definition itself; no
consumer). All 12 packages/rag integration tests DO use the helper.
Either delete the helper (YAGNI) OR use it (DRY parity with rag).
The mismatch creates a maintenance footgun: future authors will copy
the inlined pattern, drift further from rag, and the rag/api test
conventions diverge.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 59
- **Plan reference:** ADR D8 — 'mirror packages/rag setupCleanDb pattern'
- **Domain anchor:** testing.md § 5 — test pairing convention; testing.md § 3 — fixture quality; Unbreakable Rule 12 (DRY) — one canonical representation
- **Evidence:**

  ```bash
  $ grep -rn "setupCleanDb" packages/api/tests/
  packages/api/tests/integration/_helpers/db.ts:59:export function setupCleanDb(hooks: {
  # (no consumer in packages/api)
  ```
  Compare packages/rag — 12 tests consume the helper:
  ```bash
  $ grep -rl "setupCleanDb" packages/rag/tests/integration/ | wc -l
  12
  ```
  The integration test inlines instead:
  ```ts
  // collections-pg.integration.test.ts:56-63
  describeIntegration('PostgresCollectionsRepository ...', () => {
    beforeEach(async () => { await truncateAll(); });
    afterAll(async () => { await closePool(); });
  ```

- **Recommended action:** Replace lines 57-63 with `setupCleanDb({ beforeEach, afterAll });`.
Three lines deleted, helper invoked as designed. Pattern parity with
packages/rag — future R4.1.3 documents integration test author will
find consistent convention.


### F-test-5: Plan-deviation evaluation per assignment brief. The implementer skipped
the 9 T1.2 unit tests and replaced them with 10 integration scenarios in
T3.2. The justification ("drizzle internals are too brittle to mock
without re-implementing the query builder") is honest and aligned with
testing.md § 6 anti-pattern ("Excessive mocking ... the design is wrong").
Verdict: ACCEPTABLE WITH ONE CAVEAT.
The deviation makes sense for the Drizzle query layer (a thin adapter
where unit tests would mock-test the mock). What WAS NOT acceptably
replaced is the unit test for `mapRow` + `synthesizeName` — pure
functions with NO I/O. These could (and SHOULD) have been unit-tested
because they are exactly the kind of "pure business logic" testing.md §
2 places at the BASE of the pyramid. Unit-testing them would also
directly close F-test-1 (the EC-2 inverse-direction gap) at zero I/O cost.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 1
- **Plan reference:** T1.2 implementation contract — 9 unit tests via fake-pool; honestly logged as deviation in implementation.md § 'Plan deviations (honest log)' item 1
- **Domain anchor:** testing.md § 2 (pyramid: unit at base) + testing.md § 6 ('Excessive mocking: if you need 10 mocks to test a function, the design is wrong')
- **Evidence:**

  Pure functions in collections-store-pg.ts:60-73 — no I/O, deterministic,
  perfect unit-test targets:
  ```ts
  function synthesizeName(id: string): string {
    return `unnamed-${id.slice(-8)}`;
  }
  function mapRow(row: CollectionRow): Collection {
    const syntheticForId = synthesizeName(row.id);
    return {
      id: row.id,
      name: row.name === syntheticForId ? null : row.name,
      ...
    };
  }
  ```
  Implementation contract checkpoints (skipped):
  - test_mapRow_reverses_synthetic_only_when_exact_match_to_id_suffix (EC-2)
  - test_mapRow_returns_empty_obj_when_metadata_schema_is_null
  No `collections-store-pg.test.ts` file exists.

- **Recommended action:** Add a SMALL unit test file `packages/api/src/server/store/collections-store-pg.test.ts`
with 3-5 unit tests targeting ONLY the pure helpers (`synthesizeName`,
`mapRow`). These do not need any pg mock — they take a plain object
shaped like `CollectionRow` and assert the shape transformation.
Roughly ~40 LoC for 5 tests. This restores pyramid balance AND closes
F-test-1 cheaply. Exports may need to be promoted from module-private
to `export` for testability (acceptable per ISP — `_mapRow` / `_synthesizeName`
naming convention for internal helpers).


### F-test-6: Two test files declared in implementation contract were never written:
  - `packages/api/src/server/app.test.ts` (T2.1 — wiring conditional)
  - test for `src/server.ts` EC-3 warning (T2.1 — 'test_server_warns
    when_LOOPKNOWLEDGE_PG_URI_absent')
The first is a pure DIP-wiring test (no DB needed — verifies that
`createApp({pool})` instantiates `createPostgresCollectionsRepository`
and `createApp({})` instantiates the in-memory one). It's a 10-line
test using a Pool stub.
The second covers the EC-3 absorbed honesty contract — the warning
that warns operators they're running on in-memory store. This is
LITERALLY the rule that says "data loss in prod must NOT be silent",
yet there's no test pinning the warning side-effect. A future refactor
that drops the `console.warn` would silently re-introduce the EC-3
bug with no test catching it.
The deviation log only documents T1.2 unit-test skip; it does NOT
acknowledge T2.1's two missing tests.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/src/server/app.ts` line 1
- **Plan reference:** T2.1 implementation contract — 'app.test.ts (NEW) 2 unit tests verifying wiring' + 'test_server_warns_when_LOOPKNOWLEDGE_PG_URI_absent (EC-3 honesty)'
- **Domain anchor:** testing.md § 3 — 'every business rule MUST have a unit test'; testing.md § 2 — pyramid
- **Evidence:**

  ```bash
  $ find packages/api -name 'app.test.ts' -o -name 'server.test.ts'
  # (no output)
  $ find packages/api -name '*.test.ts'
  packages/api/dogfood/runner.test.ts
  packages/api/tests/integration/collections-pg.integration.test.ts
  packages/api/tests/contract/collections.contract.test.ts
  ```
  Implementation contract T2.1 § "TDD checkpoints":
  - RED: test_createApp_without_pool_uses_in_memory_repo (POST → GET via in-memory)
  - RED: test_createApp_with_pool_constructs_postgres_repo (stub pool injected; verify repo factory called)
  - RED: test_server_warns_when_LOOPKNOWLEDGE_PG_URI_absent (EC-3 honesty)
  None of these checkpoints are checked off, and the deviation log doesn't
  mention them.

- **Recommended action:** Add ~30 LoC across two files:
(1) `packages/api/src/server/app.test.ts` — two tests: pool-undefined
    path returns in-memory-backed repo; pool-defined path returns
    postgres-backed repo. Use `vi.mock('./store/collections-store-pg.js')`
    to spy on factory call, no real DB.
(2) `packages/api/src/server.test.ts` — test that the warn is emitted
    when `LOOPKNOWLEDGE_PG_URI` is undefined. Use `vi.spyOn(console, 'warn')`
    + dynamic import.
Either add these OR explicitly add them to the deviations log with
justification (e.g., "warning side-effect tested by code inspection
only; documented as accepted risk per implementer's risk budget").
The current state is silent omission of declared TDD checkpoints.


### F-wire-1: `setupCleanDb` is exported from packages/api/tests/integration/_helpers/db.ts but has
ZERO in-project callers — collections-pg.integration.test.ts inline-pastes the
`beforeEach(truncateAll)` + `afterAll(closePool)` pattern instead. Dead export.


- **Found by:** review-r4-api-collections-pg-wiring
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 59
- **Plan reference:** T3.1 (Phase 3 / vitest.integration config + helpers)
- **Evidence:**

  grep -rn 'setupCleanDb' packages/api/ -> single hit at the export site itself.
  grep -rn 'setupCleanDb' packages/rag/ shows the rag package DOES consume its own sibling
  helper (rag/tests/integration/_helpers/db.ts is used by webhook.test.ts:8 and
  schema-introspection.test.ts:6), confirming the pattern was meant to be the convention.
  The api copy is therefore dead — the test file deliberately avoided it.

- **Recommended action:** Either (a) refactor collections-pg.integration.test.ts:57-63 to use `setupCleanDb({beforeEach, afterAll})`
restoring the rag-style convention, OR (b) drop the unused `setupCleanDb` export from
packages/api/tests/integration/_helpers/db.ts. Option (a) preferred — it harmonises with
the rag-side pattern + makes future integration test files cheaper to write.



## LOW findings (11)

### F-arch-8: `postCollection` helper duplicated across three test layers:
`tests/contract/collections.contract.test.ts:21`,
`tests/integration/collections-pg.integration.test.ts:43`, and
`dogfood/scenarios/s001-collection-crud/scenario.ts:31` (named
`_postCollection` there). The helpers diverge in subtle ways
(integration uses `app.request()`, scenario uses fetch over TCP,
contract uses `app.request()`). Future schema changes to POST
shape require synchronized edits in three places.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 43
- **Plan reference:** testing.md § 6 anti-patterns + DRY
- **Evidence:**

  ```ts
  // tests/contract/collections.contract.test.ts:21
  async function postCollection(app: ReturnType<typeof createApp>, body: object = {}): Promise<CollectionBody> { ... }
  
  // tests/integration/collections-pg.integration.test.ts:43
  async function postCollection(app: ReturnType<typeof createApp>, body: object = {}): Promise<CollectionBody> { ... }
  
  // dogfood/scenarios/s001-collection-crud/scenario.ts:31
  async function _postCollection(ctx: ScenarioCtx, body: unknown, contentType: string | null = 'application/json'): Promise<Response> { ... }
  ```

- **Recommended action:** Per DRY rule of three, refactor the two `app.request`-based copies
(contract + integration) into a shared `tests/_helpers/api-client.ts`
module. Leave the dogfood scenario copy alone — it uses real TCP
fetch and has a different signature on purpose (rule 9: layer-
appropriate helpers). 30-40 LoC saved, one place to update for
schema changes.


### F-arch-9: `src/server.ts` correctly absorbs EC-3 (warns when
`LOOPKNOWLEDGE_PG_URI` is unset) but the warning goes to `console.warn`
with no structured-logger hook. When this slice is wired into an
observability stack (e.g., Pino / OpenTelemetry), the warning
will be invisible to log aggregators that filter by level field.
Slice-mínimo acceptable, but `console.warn` is technical debt
that should be tracked.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server.ts` line 24
- **Plan reference:** EC-3 absorbed
- **Evidence:**

  ```ts
  // packages/api/src/server.ts:24-29
  if (pool === undefined) {
    // eslint-disable-next-line no-console
    console.warn(
      '[looprag-api] LOOPKNOWLEDGE_PG_URI not set — using in-memory store (data will NOT persist across restarts).',
    );
  }
  ```
  The `// eslint-disable-next-line no-console` shows the team
  already flagged it as a lint-rule exception. Three call sites
  total in server.ts (warn + log + log on shutdown).

- **Recommended action:** Add a follow-up task to introduce a project-wide logger
abstraction (DIP) for the api package. Until then, keep the
console calls — they are the simplest tool that works (KISS).
No action this slice.


### F-dom-db-6: `createPostgresCollectionsRepository(pool)` creates a `drizzle(pool)`
instance once in the factory closure (line 76) and reuses it across
all 5 method calls. This is the recommended Drizzle pattern. But
`vector-retriever.ts` (R1.4) uses raw `pool.query` directly, NOT
Drizzle. The slice introduces a DIFFERENT data-access style in the
api package than the lib uses — without an ADR documenting the
divergence. Future maintainers will face two patterns: raw pool in
lib, Drizzle in api. Either is fine; the choice should be
explicit. Plan ADR D5 mentions Drizzle but never explains why api
uses Drizzle while lib uses raw pool.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/src/server/store/collections-store-pg.ts` line 75-76
- **Plan reference:** Plan ADR D4 — Pool lifecycle externally owned (caller owns)
- **Domain anchor:** rag pattern at packages/rag/src/retrievers/vector-retriever.ts:131 uses pool.query directly; collections-store-pg uses drizzle(pool) instead
- **Evidence:**

  ```ts
  // collections-store-pg.ts:75-76
  export function createPostgresCollectionsRepository(pool: Pool): ... {
    const db = drizzle(pool);  // <-- Drizzle ORM
  ```
  ```ts
  // packages/rag/src/retrievers/vector-retriever.ts:131
  const result = await pool.query<RawRetrievalRow>(sql, builder.getParams());
  // <-- raw pg.Pool
  ```

- **Recommended action:** Either (a) add a 3-line ADR D11 to the plan noting the api-uses-
Drizzle / lib-uses-raw choice and why (api needs ORM ergonomics for
richer schemas; lib retriever is hot-path with hand-written SQL),
OR (b) standardize on one pattern across the monorepo in the next
slice. The current ambiguity is harmless today but compounds with
every new repo.


### F-dom-db-7: `truncateAll()` runs `TRUNCATE TABLE collections RESTART IDENTITY
CASCADE`. The CASCADE keyword will recursively truncate
`documents`, `chunks`, and `embeddings` (FK ON DELETE CASCADE
chain) when those tables contain rows referencing collections. For
this slice that is fine because no one inserts into those tables.
But the helper's comment claims the slice-mínimo scope is
"collections only" — yet the CASCADE silently widens that scope
whenever an integration test (now or in R4.1.3+) leaves data in
documents/chunks/embeddings. A future test writer may be surprised
that their `documents` rows vanish when collections-pg integration
runs first.

Compare to the rag helper (packages/rag/tests/integration/_helpers/
db.ts:34-39) which explicitly enumerates all tables in dependency
order — making the intent visible.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 42-45
- **Plan reference:** Plan ADR D8 — TRUNCATE TABLE collections RESTART IDENTITY CASCADE
- **Domain anchor:** documents.collection_id FK ON DELETE CASCADE (schema.ts:69); chunks → documents ON DELETE CASCADE (schema.ts:103); embeddings → chunks (schema.ts:124)
- **Evidence:**

  ```ts
  // packages/api/tests/integration/_helpers/db.ts:42-44
  export async function truncateAll(): Promise<void> {
    const pool = await getPool();
    await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
  }
  ```
  ```ts
  // packages/rag/tests/integration/_helpers/db.ts:34-39
  await pool.query(
    'TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE',
  );
  ```

- **Recommended action:** When R4.1.3 (documents) lands, mirror the rag helper exactly:
enumerate all tables explicitly in cascade-safe order. For
R4.1.2 today, add a TODO comment in db.ts:42 referencing
packages/rag's helper as the canonical pattern to expand to.


### F-dom-db-8: The EC-1 absorbed text in the plan asserts:
  "Validação determinística do schema (grep "metadata"
   packages/rag/src/vectorstore/schema.ts) revela DUAS colunas
   distintas em collections table"
This is FACTUALLY WRONG. The `collections` table (schema.ts:38-61)
has only `metadata_schema` — there is NO `metadata` column. The two
columns appear in `documents` (line 79) and `chunks` (line 107),
NOT collections. The EC-1 outcome (use `metadata_schema` as the
target column in collections) is correct, but the rationale text is
misleading. Anyone reading the plan to understand the schema would
conclude collections has both columns, which is false.

Net impact today: zero — the code is correct. Future impact: a
reader following EC-1 may assume future slices for documents/chunks
need similar disambiguation when in fact those tables have a real
`metadata` column and don't need it.


- **Found by:** review-r4-api-collections-pg-domain-database
- **File:** `.claude/knowledge-base/plans/r4-api-collections-pg-plan.md` line 743-749 (EC-1 absorbed section)
- **Plan reference:** EC-1 absorbed note claims 'collections table has BOTH metadata and metadata_schema columns'
- **Domain anchor:** packages/rag/src/vectorstore/schema.ts:38-61 — collections table has ONLY metadata_schema; NO metadata column
- **Evidence:**

  ```
  $ grep -n metadata packages/rag/src/vectorstore/schema.ts
  46:    metadata_schema: jsonb('metadata_schema'),
  79:    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  107:    metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  157:  payload: jsonb('payload').notNull(),
  ```
  Lines 38-61 (collections block) contain ONLY metadata_schema.

- **Recommended action:** Editorial fix to the plan in a follow-up commit: update EC-1
narrative to say "collections table has metadata_schema (jsonb,
nullable); slice-mínimo `metadata` field aliases pragmatically to
it until a future slice adds a real `metadata` column OR removes
`metadata` from the HTTP contract." The plan archive (post-merge)
will then accurately reflect the schema.


### F-dom-5: The api package's truncateAll() does `TRUNCATE TABLE collections RESTART IDENTITY CASCADE`. CASCADE correctly propagates to documents (FK ON DELETE CASCADE) → chunks → embeddings. However, the rag package's equivalent helper (packages/rag/tests/integration/_helpers/db.ts:34-38) lists ALL tables explicitly: `TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE`. The api's narrower scope leaves webhook_endpoints / webhook_deliveries un-truncated; if a future slice (R3.2 webhook delivery) inserts webhook rows in api integration tests, they will leak across runs. The plan's ADR D8 already anticipates this ("when R4.1.3 documents/chunks/embeddings entrarem, truncateAll() expande para cobrir cascade order") but is silent on the unrelated webhook tables. Minor today; will become a regression when webhook handler tests land.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 42-45
- **Plan reference:** ADR D8 — TRUNCATE between tests
- **Domain anchor:** testing.md § "Tests are independent — no shared mutable state, no order dependency"
- **Evidence:**

  ```ts
  // packages/api/tests/integration/_helpers/db.ts:44
  await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
  ```
  ```ts
  // packages/rag/tests/integration/_helpers/db.ts:36-37
  await pool.query(
    'TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE',
  );
  ```

- **Recommended action:** For the slice-mínimo this is fine — flag it as a deferred-fix to be addressed when the first non-cascade-reachable table (webhook_endpoints) enters api integration test scope. Add a TODO comment in db.ts:42 referencing the future expansion to keep the next reviewer/implementer aware. No urgent change for r4-api-collections-pg merge.


### F-dom-6: docker-compose pins `ankane/pgvector:v0.5.1`. The ankane/pgvector image was deprecated in late 2024 — the upstream now lives at `pgvector/pgvector`. The version v0.5.1 is also two minor versions behind current upstream (latest stable is 0.8.x as of 2026-06). This is fine for slice-mínimo today (the api uses no pgvector-specific features beyond the extension presence check) but: (a) the deprecated image will eventually stop receiving security patches; (b) the rag package's R1.4 HNSW retriever DOES depend on pgvector features and would benefit from newer versions. Plan ADR D3 says "reuse what works" — but cycle-deps-audit is supposed to catch image / dependency drift. This was not flagged in deps-audit because the audit only scans package.json manifests, not docker-compose.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `docker-compose.yaml` line 16
- **Plan reference:** ADR D3 — REUSE existing infra (no new tooling for migrations)
- **Domain anchor:** cycle-dogfood-run.md § "OPENAI_API_KEY exported AND LOOPKNOWLEDGE_PG_URI exported AND docker compose up -d pgvector healthy"
- **Evidence:**

  ```yaml
  # docker-compose.yaml:16
  image: ankane/pgvector:v0.5.1
  ```

- **Recommended action:** Defer to a separate slice (not r4-api-collections-pg scope) but raise as a follow-up: open a backlog entry for "migrate docker-compose to pgvector/pgvector:pg16-v0.8.0 (or current stable)". Validate via the existing api + rag integration suites — both should pass since the extension API is backward-compatible. No action needed for this PR merge.


### F-dom-7: The `dogfood-run` script is hardcoded to `node --env-file=../../.env`. Two infrastructure consequences:
(a) The path `../../.env` is relative to the pnpm-filter-resolved cwd (packages/api/). If anyone invokes the script from a different cwd or via a Docker context where the .env is mounted elsewhere, the env-file silently misses. Node 20+ will FAIL the process if the env-file is missing (per Node CLI docs: `--env-file` errors when the file doesn't exist). That's actually a good failure mode (loud, not silent), BUT it conflicts with the WARN-only invariant — the runner exits NON-ZERO if --env-file fails, which df_invoke.py:84 treats as `returncode != 0` → returns None → check_dogfood_run reports SKIP, not the intended BLOCKED. The infra fails the wrong way: silent (SKIP) instead of loud (BLOCKED with explicit reason).
(b) The .env file is gitignored (.gitignore:18) so a fresh clone never has it. The .env.example template documents what env vars are expected (LOOPKNOWLEDGE_PG_URI is referenced in README); the path coupling means a developer who copies .env.example to packages/api/.env (a natural instinct) would not have the script find it. The only valid location is the repo root.


- **Found by:** review-r4-api-collections-pg-domain-infrastructure
- **File:** `packages/api/package.json` line 19
- **Plan reference:** ADR D6 — sub-case 9 opens its own pg.Client via env; ADR D3 — REUSE existing infra
- **Domain anchor:** cycle-dogfood-run.md § "OPENAI_API_KEY exported... loaded via `node --env-file=.env` or shell export"; Unbreakable Rule 3 (extreme honesty)
- **Evidence:**

  ```json
  // packages/api/package.json:19
  "dogfood-run": "node --env-file=../../.env --import tsx ./dogfood/runner.ts"
  ```
  `.gitignore:18` lists `.env` as gitignored. The path `../../.env` resolves only from packages/api/ as cwd.

- **Recommended action:** Two small mitigations:
1. Use Node's optional env-file syntax: `node --env-file-if-exists=../../.env --import tsx ...` (Node 22+) OR fall back to a wrapper that pre-checks existence. This converts the silent-miss into an explicit log.
2. Document the expected .env location (repo root, NOT packages/api/) in a HOW-TO section of packages/api/ROADMAP.md or a new packages/api/README.md. The README absence is itself a smell — operators have no entrypoint to "how do I run this?" beyond reading pnpm scripts.
Neither is blocking for the slice; both reduce operator friction on first-run.


### F-test-7: Every test calls `const pool = await getPool();` + `const app =
createApp({ pool });` at the top. This boilerplate could be lifted
to a `beforeEach` (or extracted into a helper `getApp()`). The test
pattern is correct (each `createApp` makes a fresh repo per the
F-dom-1 fix in eec8c98) but the duplication is now 10x. The pure
`setupCleanDb()` helper (see F-test-4) could be expanded to also
hand the test the pre-built `{ pool, app }` tuple so individual
tests express only what they assert.
Not a defect — a low-priority polish. Flag for code-quality auditor's
attention if they're already doing a DRY sweep.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 67
- **Plan reference:** ADR D8 — 'TRUNCATE entre tests'
- **Domain anchor:** testing.md § 3 — 'tests must be independent. The order of execution cannot matter'
- **Evidence:**

  ```ts
  // Repeated in tests 1, 2, 3, 4, 5, 6, 7, 8, 9, 9b — 10 times:
  const pool = await getPool();
  const app = createApp({ pool });
  ```

- **Recommended action:** Optional refactor — extract `let app: ReturnType<typeof createApp>;
beforeEach(async () => { app = createApp({ pool: await getPool() }); });`.
Or do nothing — KISS may prefer the inlined version since each test is
self-documenting. The duplication does not actually cost maintenance
because `createApp({ pool })` will not gain shape over the slice's
lifetime.


### F-test-8: EC-5 (SHOULD TEST tier in edge-cases) called out: "T3.2 não testa
explicitamente `metadata` column NOT NULL constraint contra empty `{}`
POST". The implementation reconciliation correctly identified that
collections table only has `metadata_schema` (NULLABLE) — so the
NOT-NULL concern from EC-5 does not literally apply. However, the
INVERSE invariant DOES apply and is also untested: when POST sends
no metadata, the HTTP response returns `metadata: {}` (per slice-mínimo
contract test 'returns ... default metadata' at integration line 75 —
`expect(body.metadata).toEqual({})`). Internally, the DB row's
`metadata_schema` column is NULL (column is nullable, repo writes
`null` when input is absent), and `mapRow` then converts that NULL
to `{}`. No integration test verifies "DB column is NULL, but API
response is {}" — the NULL→{} bidirectional mapping is exercised but
not asserted at the DB layer. Test 1 only asserts the HTTP shape.
A future refactor that has mapRow return `null` (e.g., to align with
docs/chunks schema which DOES have default `{}`) would be invisible
to the suite.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/tests/integration/collections-pg.integration.test.ts` line 1
- **Plan reference:** T3.2 — 9 scenarios; absorbed EC-5 SHOULD TEST
- **Domain anchor:** testing.md § 4 — 'test ... edge cases'; EC-5 (DOCUMENT level): 'metadata column NOT NULL default'
- **Evidence:**

  ```ts
  // Test 1 asserts HTTP shape only:
  expect(body.metadata).toEqual({});  // line 75 — HTTP
  // No `pool.query('SELECT metadata_schema FROM ...')` to confirm DB is NULL
  ```
  Repo behavior: `metadata_schema: (input.metadata ?? null)` (collections-store-pg.ts:82)

- **Recommended action:** Add one focused assertion to test 1 (or a new test 1b): after the
no-body POST, do a raw `pool.query('SELECT metadata_schema FROM
collections WHERE id = $1', [body.id])` and assert that the column
is NULL (proves no synthesis on the write side) AND that the HTTP
API still returned `{}` (proves the read-side mapping). Cost: 5 LoC.


### F-wire-3: Sub-case 9 returns `passed: true` (skipped-as-passed) when SLICE_SLUG !== 'r4-api-collections-pg'.
This is intentional per ADR D6, but it hides a class of regression: if a future slice
removes the SLICE_SLUG check or breaks the persistence path while keeping SLICE_SLUG
unset, the dogfood gate still reports 9/9 PASS. The dogfood-run evidence
2026-06-05-164706-r4-api-collections-pg/run.json correctly caught a related issue
(SLICE_SLUG=r4-api-collections-pg but LOOPKNOWLEDGE_PG_URI unset -> DOGFOOD_REGRESSION),
proving the inverse direction works. The under-gating is asymmetric.


- **Found by:** review-r4-api-collections-pg-wiring
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` line 222
- **Plan reference:** T4.1 / ADR D6 (sub-case 9 env-gated by SLICE_SLUG)
- **Evidence:**

  scenario.ts:223-225 short-circuits with `passed: true` on any SLICE_SLUG mismatch.
  For r4-api-collections-pg slice, the gate is real and the run.json file
  .claude/knowledge-base/dogfood/evidence/2026-06-05-164249-r4-api-collections-pg/run.json
  reports 9/9 PASS with the raw SELECT verifying persistence.
  For OTHER slices, the sub-case is silently green even when the persistence code is
  broken — there is no test that ASSERTS the sub-case actually ran when expected.

- **Recommended action:** Optional follow-up (not blocking R4.1.2): in the next persistence-touching slice (R4.1.3),
add a sentinel field to SubCaseResult — `{ name, passed, skipped?: boolean }` — and have
the evidence summary count `skipped` distinctly from `passed`. Then a regression that
flips passed->skipped is observable. Out of scope for R4.1.2; logging here so the next
slice author sees the convention need.



## INFO findings (3)

### F-arch-10: Interface promotion from sync to async is a legitimate LSP-
neutral change (sync `T` substitutable into `Promise<T>` via
`Promise.resolve` is FALSE direction — `Promise<T>` is NOT
substitutable into `T`). The promotion to async made the
in-memory branch wrap synchronous Map ops in resolved Promises
and the handler `await` all repo calls. This is the correct
direction (async-up, never sync-down), and the in-memory
branch's perf cost is negligible (microtask queue). LSP holds
because both implementations satisfy the new async signature.
Filing as INFO to record the design call explicitly.


- **Found by:** review-r4-api-collections-pg-architecture
- **File:** `packages/api/src/server/store/collections-store.ts` line 32
- **Plan reference:** T1.2 — async interface promotion
- **Evidence:**

  ```ts
  // packages/api/src/server/store/collections-store.ts:40-46
  export interface CollectionsRepository {
    create(input: CreateCollectionInput): Promise<Collection>;
    get(id: string): Promise<Collection | undefined>;
    list(): Promise<Collection[]>;
    update(id: string, input: UpdateCollectionInput): Promise<Collection | undefined>;
    delete(id: string): Promise<boolean>;
  }
  ```
  No regression to the contract HTTP shape — handler `await`s all
  calls. 14/14 contract tests still GREEN per final validation
  log.

- **Recommended action:** No action. The interface change is correct and the docstring
already justifies it ("The interface became async in R4.1.2…").
Recording for the audit trail.


### F-test-9: Sub-case 9 returns `{passed: true}` when SLICE_SLUG !== 'r4-api-collections-pg',
labelled "skipped-as-passed". The dogfood ScenarioResult interface
has no native "skipped" outcome (only pass/partial/fail), so the
result is INDISTINGUISHABLE from a true PASS in evidence files and
regression detectors. A future regression that genuinely passes 9/9
in r4-api-collections-pg but FAILS sub-case 9 in r4-api-documents
slice would be detected ONLY if the regression detector filters by
same-slice — which it does (per dogfood-golden-rule § 5). So the
semantics work, but the evidence audit trail conflates "skipped" with
"passed" forever. This is a small honesty smell, not a defect.
The `expected.md` file at line 39 acknowledges this explicitly
("sub-case 9 always present in array; skipped-as-passed when env-gated
off — preserves regression detector signal"), so the team is aware.
Flagging for posterity in case a future SubCaseResult schema gets a
proper `skipped` outcome — sub-case 9 should be the first to migrate.


- **Found by:** review-r4-api-collections-pg-domain-testing
- **File:** `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` line 222
- **Plan reference:** ADR D6 — env-gated sub-case; T4.1
- **Domain anchor:** testing.md § 6 — 'Commented-out or permanently @skip\'d tests — invisible technical debt'
- **Evidence:**

  ```ts
  if (process.env['SLICE_SLUG'] !== 'r4-api-collections-pg') {
    return { name: 'persistence_roundtrip_pg', passed: true };  // <-- skipped-as-passed
  }
  ```
  Evidence file written by runner captures `passed: 9` indistinguishable
  from a genuine 9-pass run.

- **Recommended action:** No action required for this slice. Documentation level: when the
ScenarioResult schema is extended (e.g., R4.1.3 slice) consider
adding `skipped: true` as a tri-state alongside `passed: bool` so
evidence files capture intent. Until then, keep current convention.


### F-wire-4: The /implement validation report logs `wiring_triad — SKIP` with reason "no progress
file found — implement may not have been invoked". This means the wiring check did NOT
run during /implement; the triad columns in the implementation log task table are
hand-asserted by the author, not machine-verified. Re-ran check_wiring.py manually here:
pillar (a) PASS for createPostgresCollectionsRepository (2 callers) and resolveRepository
(1 caller); pillar (b) reports FAIL only because check_wiring.py looks at top-level
tests/integration/ which does not exist in this monorepo — the actual integration tests
live under packages/api/tests/integration/. This is a tool/repo-layout mismatch, NOT a
real wiring gap; the integration tests verifiably exercise the symbols transitively
through createApp({pool}).


- **Found by:** review-r4-api-collections-pg-wiring
- **File:** `.claude/knowledge-base/reviews/r4-api-collections-pg-implement-validate-2026-06-05.md` line 24
- **Plan reference:** Global DoD (wiring triad), .claude/rules/cycle-implement.md § Wiring triad
- **Evidence:**

  python3 .claude/skills/implement/scripts/check_wiring.py --symbol createPostgresCollectionsRepository
    -> pillar_a PASS (2 callers); pillar_b FAIL (looks for tests/integration/ at repo root).
  Same false negative for resolveRepository, runDogfood, and any other monorepo-deep symbol.
  The implementation log handles this honestly (T1.2 row: "ADR-defer (a) until T2.1 commit"
  and "ADR-defer (b) until T3.2 commit") and the validation report's SKIP is propagated, not
  hidden. No deception found.

- **Recommended action:** Toolchain follow-up — out of scope for R4.1.2 review verdict but worth a backlog ticket:
teach .claude/skills/implement/scripts/check_wiring.py to discover monorepo workspace
tests/integration/ dirs (e.g., glob packages/*/tests/integration/) so future pnpm-workspace
slices get honest pillar (b) results instead of false-negative SKIPs masked by ADR-defer
markers. The risk: a real wiring gap could hide behind the same SKIP next slice.



## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-collections-pg-2026-06-05/review-r4-api-collections-pg-architecture.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/cross-validation.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/review-r4-api-collections-pg-domain-database.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/review-r4-api-collections-pg-domain-infrastructure.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/review-r4-api-collections-pg-domain-testing.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/tests.md`
- `.claude/agents/review-r4-api-collections-pg-2026-06-05/review-r4-api-collections-pg-wiring.md`
