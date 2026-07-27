# Blueprint: Excising a public capability — prior art on removal, not construction

**Slug:** `v9-m2-graphrag-excision` · **Milestone:** `M2` (`ROADMAP-v9.md:197`) · **Date:** 2026-07-26
**Source plan:** `.claude/knowledge-base/discoveries/plans/v9-m2-graphrag-excision-plan.md` (v1.1)
**Edge-case review:** `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-edge-cases-2026-07-26.md` (4 MUST-FIX absorbed)
**Plan-gate:** `SHIPPABLE_WITH_CAVEATS` (89.0) — `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-discover-plan-confidence-2026-07-26.json`
**`/discover-confidence` verdict:** **SHIPPABLE_WITH_CAVEATS (89.0)** — 29/29 citations verified, 0 fabricated, 4/4 corners, 6 ADRs, zero hard caps.

## Context

ROADMAP-v9 M2 removes the GraphRAG substrate from theo-rag: module directories, 6 database tables, 3 runtime dependencies, and 2 values of a published retrieval-strategy enum. Every prior discovery in this repo asked *how do mature projects build X*. This one inverts to **how do they remove X** — without breaking consumers, and without losing the ability to bring it back.

Three facts made the discovery necessary. **First**, the reversal contradicts a 12-day-old accepted decision: `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:69` records **CONDITIONAL GO**, and its revisability clause (lines 123-125) fires only *"if M8's answer-quality measurement at scale CONTRADICTS the proxy"*. M8 did not contradict — it returned **`NORTH_STAR_INCONCLUSIVE`** and named *"a definitive answer-quality-at-scale eval"* as **the v9 follow-up** (`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3,17`). **Second**, the deletion is entangled with live product: the OKF wiki's always-on link-graph feed writes through `graph-store` into the same tables. **Third**, the blast radius crosses a published surface: the strategy enum is declared in 12 places across 4 packages.

Project rules that bind this blueprint: `.claude/rules/testing.md` § 4.1 (a negative-case test asserts the *specific typed error and message*, not merely "it throws"), `.claude/rules/error-handling.md` § 2 (errors explicit and typed; never a magic-value fallback), `.claude/rules/architecture.md` § 6 (leaky abstractions), `.claude/rules/cycle-discover.md` (chain + hard gates).

## Objective

Enable `/to-plan` to decide the four removal mechanics of M2 — (a) what a client sending `strategy:'graph'` gets after removal, (b) how the DROP of 6 tables is sequenced and what "verified rollback" can honestly mean, (c) what makes the deletion recoverable, (d) what a superseding ADR must contain to be honest rather than procedural — each grounded in peer evidence, plus the measured repo-side blast radius the plan cannot be written without.

## Corpus coverage statement (ADR D3)

Deep-read: `stripe-node`, `openai-node`, `anthropic-sdk`, `llama-index`, `pg-boss`, `nango`, `r2r`, `graphrag`, `composio`, `lightrag`, `hipporag` (11 of 18).

Verified negatives — searched and found empty, so "the field does not do this" is a measured claim, not an assumption:

- `rg -ril "superseded|supersedes:|Status: Superseded"` across **all 18** references → **zero hits**. No peer uses MADR-style supersession.
- `lightrag/` and `hipporag/` carry **no CHANGELOG and no migration artifact of any kind** (`lightrag`: README×3 + `SECURITY.md`/`AGENTS.md`/`CLAUDE.md`; `hipporag`: `README.md`/`CONTRIBUTING.md` only). Two GraphRAG-family peers keep no removal record whatsoever.
- `rg -n "PandasQueryEngine|JSONalyzeQueryEngine" --glob '*test*' llama-index/` → **empty**.
- `rg -n "deprecat|removed" --glob '*test*'` in `anthropic-sdk/tests/` and `openai-node/tests/` → no test asserting a removed option is *rejected*.

Not covered (surveyed, no removal-mechanic evidence; absence means "not covered", never "they do not do it"): `bullmq`, `cocoindex`, `inngest-js`, `langgraph`, `mcp-typescript-sdk`, `superglue`, `anythingllm`.

**Method constraint (honest limitation):** every reference is a `--depth 1` shallow clone (`rev-list --count HEAD` = 1, `.git/shallow` present). All peer findings are **snapshot claims at one commit** — this blueprint can say "at HEAD, peer P does Y" but never "peer P changed its policy over time".

## Coverage Corner 1 — Integration Tests

**Q1 — how do peers test that a retired API surface is actually rejected?**

| Peer | Evidence | Asserts type? | Asserts message? | Nature |
|---|---|---|---|---|
| llama-index — the three retired query engines | shims at `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/indices/struct_store/pandas.py:16`, `.../query_engine/pandas/pandas_query_engine.py:24`, `.../query_engine/jsonalyze/jsonalyze_query_engine.py:24` — each `raise DeprecationWarning(...)` unconditionally in `__init__` | — | — | **Zero test coverage.** The hardest rejection in the corpus is untested. |
| llama-index — nearest tested analogue | `.claude/knowledge-base/references/llama-index/llama-index-integrations/vector_stores/llama-index-vector-stores-couchbase/tests/test_couchbase_search_vector_stores.py:415-427` | Yes (`pytest.warns(DeprecationWarning)`) | No (only `len(warnings_raised) >= 1`) | Soft warning; construction still succeeds |
| llama-index | `.claude/knowledge-base/references/llama-index/llama-index-integrations/llms/llama-index-llms-nvidia/tests/test_mode_switch.py:37-76` | Yes | No | Soft warning |
| anthropic-sdk | `.claude/knowledge-base/references/anthropic-sdk/tests/api-resources/messages/messages.test.ts:155-170` | No (it is `console.warn`, not an exception) | **Yes** — exact string via `toHaveBeenCalledWith` | Deprecated model **warns**; request succeeds |
| anthropic-sdk | `.claude/knowledge-base/references/anthropic-sdk/tests/lib/parser.test.ts:295-315` | No | Yes | Same pattern |
| openai-node | no test found | — | — | Removal is a compile-time type change only |

**Finding:** a *typed error with a specific message*, enforced by a test, for a **removed** API surface **does not exist anywhere in this corpus**. What exists is a soft-warning pattern that lets the call succeed, tested at best for warning type (llama-index) **or** message text (anthropic-sdk) — never both.

The error hierarchy that a typed client-side rejection *would* extend, if theo-rag builds one: `.claude/knowledge-base/references/anthropic-sdk/src/core/error.ts` — `AnthropicError extends Error`; `APIError extends AnthropicError` with a static `.generate()` mapping HTTP status → subclass; `BadRequestError` (400, line 146), `UnprocessableEntityError` (422, line 156), `RateLimitError` (429, line 158), plus `APIUserAbortError` (110), `APIConnectionError` (116), `APIConnectionTimeoutError` (125), `RetryableError` (137).

**Q2 — how do peers test a destructive migration and its rollback?**

| Peer | Evidence | Real DB? | Down-path executed & asserted? | What "verified" means there |
|---|---|---|---|---|
| pg-boss | `.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:359-394` — "identical schema after rollback and forward migration": `contractor.rollback(v)` then `contractor.migrate(v)`, both really executed | Yes — real Postgres via `.claude/knowledge-base/references/pg-boss/test/testHelper.ts:16-40` + `.claude/knowledge-base/references/pg-boss/test/hooks.ts:35-37` | Yes | **Schema structure only** — deep-equal of columns/indexes/constraints/functions. No data rows inserted or checked. |
| pg-boss | `.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:223-263` — a forced SQL error mid-migration; asserts `schemaVersion()` unchanged | Yes | Auto-rollback on error, not a user-invoked rollback | Version number reverted |
| pg-boss | `.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:144-189` — the ONLY test that carries real job **data** through a down+up round-trip | Yes | **No — `it.skip(...)` at line 144.** Disabled. | The one data-preservation proof in the corpus is switched off |
| nango | `.claude/knowledge-base/references/nango/packages/database/lib/migrateSlackConnectionId.integration.test.ts:116-181` (up) vs `:183-185` (down) | Yes | **No** — the down test body is literally `// Rollback is intentionally a no-op` with no assertion | up = real row-level checks; down = nothing |
| nango | `.claude/knowledge-base/references/nango/packages/database/lib/db.integration.test.ts:1-11` | Yes | No — `await multipleMigrations(); expect(true).toBe(true)` | A tautological assertion |
| r2r | `rg -n "migrat\|downgrade" -i r2r/py/tests/` → only unrelated user-permission hits | — | — | **Zero migration tests**, despite 6 real Alembic revisions |

**Finding (decisive for the M2 DoD):** **no peer in this corpus proves a destructive down-migration preserves data.** pg-boss gets closest — real Postgres, real rollback+forward, schema deep-equal — and even it skips the data test. The DoD's phrase *"plano de rollback declarado e execução verificada contra um Postgres real"* (`ROADMAP-v9.md:205`) is achievable in the pg-boss sense (structure verified against a live DB) and **not** achievable in the naive sense (drop then restore the data), because a `DROP TABLE` destroys rows no down-migration can recreate.

## Coverage Corner 2 — Dependencies

**Q3 — when a peer removes the last consumer of a runtime dependency, does the dependency leave the manifest?** (snapshot method — history is unavailable per the shallow-clone constraint)

| Peer | Removal entry | Dep | Still in manifest at HEAD? | Still imported? | Verdict |
|---|---|---|---|---|---|
| graphrag | `.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` — "Remove NetworkX dependency from graph utilities" | `networkx` | **YES** — `.claude/knowledge-base/references/graphrag/packages/graphrag/pyproject.toml:48` (`"networkx~=3.4"`) | **YES** — `.../graphrag/index/operations/snapshot_graphml.py:6`, `.../graphrag/query/structured_search/drift_search/state.py:11` | **LINGERS.** The changelog claims a removal that the manifest and the import graph both contradict. |
| graphrag | `.claude/knowledge-base/references/graphrag/CHANGELOG.md:219-220` — "Remove DataShaper (first steps)" + "Remove old pipeline runner" | `datashaper` | **NO** — absent from all 10 `pyproject.toml` | **NO** — only hit is `graphrag/dictionary.txt` (spellcheck list) | **FULLY REMOVED** |
| llama-index | `.claude/knowledge-base/references/llama-index/docs/src/content/docs/framework/changes/deprecated_terms.md:51-53` | `llama-index-legacy` | NO | NO | FULLY REMOVED |
| llama-index | `.claude/knowledge-base/references/llama-index/CHANGELOG.md:10206` — "Remove sentence-transformers dependency from HuggingFace utils package (#14204)" | `sentence-transformers` | NO | NO | FULLY REMOVED |
| openai-node | `.claude/knowledge-base/references/openai-node/MIGRATION.md:446-448`, `:472-474` | n/a | n/a — `package.json` declares **zero runtime `dependencies`** | code confirmed gone | N/A — namespace move, not a dep removal |

**Finding:** dependency removal is the mechanic peers most often get *wrong*, and the peer that got it wrong is **graphrag itself** — a changelog line claiming NetworkX removal while the pin and two importers survive. This is the exact failure mode M2's DoD guards against (`ROADMAP-v9.md:204`: *"`pnpm install` + build + suíte completa verdes sem eles"*). Measured on theo-rag: `graphology`, `graphology-communities-louvain` and `seedrandom` are declared only at `packages/core/package.json:166-167,174` and imported **only** from `packages/core/src/domain/graph-store/community-detection.ts:15,16-17,18` — a genuinely clean single-consumer removal, unlike graphrag's.

**Supply-chain posture:** `pnpm-workspace.yaml:8,10` sets `minimumReleaseAge: 10080` and `trustPolicy: no-downgrade`. Removal only *shrinks* the dependency set, so neither setting is disturbed — but a removal that touches `pnpm-lock.yaml` must be re-locked in the same commit as the manifest edit, or the lockfile advertises packages the manifest no longer declares.

## Coverage Corner 3 — Tools

**Q4 — what tooling surface does a peer expose for rolling a schema back?**

| Peer | Entry point | Public? Documented? | Concurrency guard | Coverage |
|---|---|---|---|---|
| pg-boss | `Contractor.rollbackPlans(schema, version)` — `.claude/knowledge-base/references/pg-boss/src/contractor.ts:18-20`; instance `rollback(version)` at `:93-96`; core `rollback()` at `.claude/knowledge-base/references/pg-boss/src/migrationStore.ts:12-20` | **Yes both** — re-exported as `getRollbackPlans()` at `.claude/knowledge-base/references/pg-boss/src/index.ts:32-34`; documented at `.claude/knowledge-base/references/pg-boss/docs/api/utils.md:20-26` ("Returns the SQL commands required to manually roll back the specified version to the previous version") | **Yes** — `flatten()` (`migrationStore.ts:5-10`) wraps commands in `plans.locked()` (`.claude/knowledge-base/references/pg-boss/src/plans.ts:1431-1442`) → `pg_advisory_xact_lock` (`:1444-1448`), with `SET LOCAL lock_timeout` | **5/5 schema versions (100%)** have both `install` and `uninstall`; all 5 uninstall bodies contain real DDL |
| nango | Knex `exports.down` per migration file | Not an API. **Policy documented** at `.claude/knowledge-base/references/nango/.agents/skills/creating-database-migrations/SKILL.md:28-30` — "Ask the user whether rollback logic should be included or `exports.down` should be left empty" | none at file level | 253/253 files *declare* `exports.down`, but **71 are literal empty no-ops** → ~182/253 (72%) real |
| r2r | Alembic `def downgrade()` | Not an API; `alembic downgrade` CLI | none observed | **6/6 (100%)** have real `op.*` bodies |

**Finding:** the mature pattern is a **first-class, documented, lock-guarded rollback API with 100% version coverage** (pg-boss) — not a per-file convention with a 28% no-op rate (nango). theo-rag uses drizzle SQL migrations (`packages/core/src/infrastructure/db/migrations/`) with no down-path convention today; M2 is the first destructive migration, so it *sets* the precedent.

**Q5 — how do peers communicate a breaking removal at release time?**

| Peer | Evidence | Category / marker | Semver level | Notes |
|---|---|---|---|---|
| stripe-node | `.claude/knowledge-base/references/stripe-node/CHANGELOG.md:547` — "⚠️ Remove support for values 'saturday' and 'sunday' from enums `Account.settings.payouts.schedule.weekly_payout_days`, …" | `⚠️` marker, per-enum-value line item | **major**, pinned to a server API version | The closest peer analogue to removing `graph`/`global` from an enum |
| stripe-node | `.claude/knowledge-base/references/stripe-node/README.md:164` | policy prose | — | Asymmetric contract: *adding* a response enum value is explicitly **not** breaking; removals always wait for a major |
| openai-node | `.claude/knowledge-base/references/openai-node/MIGRATION.md:446-474` — "### Beta chat namespace removed", "### Removed deprecated `.runFunctions` methods" | dedicated MIGRATION.md section per removal, with before/after code | major | No runtime shim; the guide *is* the transition aid |
| graphrag | `.claude/knowledge-base/references/graphrag/CHANGELOG.md:219-220` | one-line entries | **`minor:`** — for deleting DataShaper and the whole old pipeline runner | **Counter-example.** Semver level does not match blast radius; a whole subsystem left in a minor |

**Finding:** the disciplined pattern is *per-item* removal lines with a visual marker, in a major, paired with a migration document. theo-rag's `CHANGELOG.md` already follows Keep-a-Changelog; the `§ Removed` requirement in the DoD (`ROADMAP-v9.md:208`) matches stripe-node's practice — and graphrag shows the failure mode to avoid.

## Coverage Corner 4 — Techniques

**Q6 — removing a value from a public enum: hard-remove, deprecate-then-remove, or keep-and-reject?**

| Mechanic | Peer evidence | Consumer cost | Fit for the M2 DoD |
|---|---|---|---|
| **Hard-remove in a major** | stripe-node `.claude/knowledge-base/references/stripe-node/CHANGELOG.md:547`; openai-node `.claude/knowledge-base/references/openai-node/MIGRATION.md:446-474` | TS: compile error at build (good). **Runtime with a string from a config file/DB: the value simply fails the schema** — cost depends entirely on what the validator does with an unknown value | Matches the DoD **only if** the validator rejects. With a Zod `z.enum`, an unlisted value already fails parse → a 4xx, not a silent fallback. |
| **Keep the token, reject at runtime with a message naming the replacement** | llama-index `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/indices/struct_store/pandas.py:10-22` — symbol still importable, `__init__` raises with the replacement package named | Explicit, self-explaining failure; but the symbol lingers forever and (per Q1) is untested | The only corpus precedent for a *purposeful* rejection. Its weakness is measured: zero tests. |
| **Deprecate-then-remove across two majors** | llama-index `.claude/knowledge-base/references/llama-index/docs/src/content/docs/framework/changes/deprecated_terms.md:1-98` (package-granularity) | Longest runway; costs a release cycle of dead code | Not applicable — see the publication finding below |
| **Let the wire reject it** | anthropic-sdk `.claude/knowledge-base/references/anthropic-sdk/src/core/error.ts:146,156` (`BadRequestError` 400 / `UnprocessableEntityError` 422) | The SDK does no client-side enum validation; the server 4xx is the error | theo-rag already validates server-side with Zod — this is effectively its default behavior |

**Recommendation shape:** theo-rag's canonical enum is a Zod `z.enum` (`packages/core/src/contract/retrieval/strategy.ts:8`). Simply deleting `'graph'`/`'global'` from it produces a **typed validation rejection automatically** — Zod's parse failure, surfaced by the existing error middleware, is a 4xx with a field-level message. The DoD's *"erro de validação tipado, não um fallback silencioso"* is therefore satisfied by the hard-remove, **provided** the fallback path is also removed: today `packages/api/src/server/providers/retriever-selection.ts:149,152` dispatches on `strategy === 'graph'` / `=== 'global'`, and any residual `else → vector` branch after the enum change would reintroduce exactly the silent fallback the DoD forbids. Adding a *message naming the removal* (llama-index's contribution) makes the 4xx self-explaining rather than a bare "invalid enum value"; per `.claude/rules/testing.md` § 4.1, the negative-case test must assert that specific message, not merely that it throws — a discipline **no peer in the corpus actually applies** (Q1).

**Q7 — how is a DROP of live tables sequenced, and what can "verified rollback" honestly mean?**

| Pattern | Peer evidence | What the down path actually restores |
|---|---|---|
| Symmetric install/uninstall + lock-guarded rollback API | `.claude/knowledge-base/references/pg-boss/src/migrationStore.ts:12-20,58-146` (v26 `DROP INDEX`, v27 `DROP TABLE ... bam` + `ALTER TABLE ... DROP COLUMN`, v29 `DROP TABLE ... warning`) | **Structure only.** Recreates the schema; the rows are gone. |
| Explicit irreversibility, stated out loud | `.claude/knowledge-base/references/nango/packages/database/lib/migrations/20240628193211_legacy_records_drop.cjs:1-16` — `dropTableIfExists(...)` with `exports.down` empty and the comment **`// there is no coming back from this`**; same shape without the comment at `.claude/knowledge-base/references/nango/packages/database/lib/migrations/20251031182500_drop_accounts_usage_table.cjs:1-13` | Nothing — and the code says so, rather than pretending a no-op `down()` is a rollback. |
| Expand/contract: copy → count → drop, with an idempotency guard | `.claude/knowledge-base/references/r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:34-63` (`check_if_upgrade_needed()` via `inspector.has_table`), `:151-163` (`INSERT INTO ... SELECT`), `:166-169` (row-count check), `:172-174` (`DROP TABLE IF EXISTS`), `:177-199` (`downgrade()` recreating tables/indices) | Structure + whatever the copy preserved. **Caveat:** the row-count step at `:166-169` only SELECTs counts — it never asserts equality or raises. Labelled **aspirational — no enforcement** per the plan's EC-6 checkpoint. |
| Guarded drop | `dropTableIfExists` (nango, both files above) and `DROP TABLE IF EXISTS` (r2r `:172-174`) | Idempotency, so re-running the migration is safe |

**Finding — the honest definition:** for an irreversible `DROP`, "verified rollback" can mean exactly two things in peer practice, and neither is data recovery:
1. **Structural reversibility verified against a live Postgres** — the down path recreates the schema and a real round-trip proves it (pg-boss `test/migrationTest.ts:359-394`).
2. **A pre-drop data-preservation step outside the migration** — a row-count taken and recorded, and/or a dump, before the DROP (r2r's shape, minus its missing enforcement).

Anything stronger is a claim, not a mechanism. `ROADMAP-v9.md:214`'s own risk 3 already anticipates this (*"a migration de drop é irreversível na prática se houver dados de grafo em produção — verificar contagem de linhas antes"*), which matches the corpus.

**Q8 — reversibility of a deletion, and superseding a decision record**

*(a) Reversibility.* The corpus is genuinely poor here — a measured negative, not an unsearched gap. No attic/graveyard directory, no archived-branch convention, no "why we removed X and what would bring it back" document exists in any of the 18 references (`find -iregex '.*(adr|decision.record|attic|graveyard|archive).*'` returned only unrelated product features). graphrag records subsystem removals as one-line changelog entries only (`.claude/knowledge-base/references/graphrag/CHANGELOG.md:219-220`), so recoverability lives entirely in git history plus the referenced PR. The single most explicit reversibility artifact found in the whole corpus is nango's inline comment `// there is no coming back from this` (`.claude/knowledge-base/references/nango/packages/database/lib/migrations/20240628193211_legacy_records_drop.cjs:14-16`) — irreversibility recorded *at the point of deletion*.

*(b) Supersession.* `rg -ril "superseded|supersedes:|Status: Superseded"` across all 18 → **zero hits**. The corpus's only decision-record convention is composio's: `.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:1-45` defines a `## Decision / ## Context / ## Consequences / ## Verification` template and an **"Updating Existing Decisions"** procedure at `:37-44` that says *"Patch the decision or add a dated note"* + update the index — i.e. **in-place amendment, never a new record with a backlink**. The index at `.claude/knowledge-base/references/composio/docs/decisions/README.md:1-11` carries the closest thing to a soft supersede marker, annotating one entry "historical cookbook revamp tracker" (line 10) in prose rather than structured metadata.

Note the one element composio's template contributes that a bare supersede lacks: a mandatory **`## Verification`** section — what evidence would show the decision is working. Applied to M2, that is exactly the *reopen condition*.

*(c) The two unwritten proposals (EC-4).* `ROADMAP-v9.md:206` instructs retiring `0008-indice-de-grafo-derivado-best-effort.md` and `0011-criterio-de-kill-do-graphrag.md`. **Neither file exists.** They are ADR *suggestions* from the audit's proposal table (`.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`). The honest discharge is a one-line **declination inside the superseding ADR** ("proposals TRD-2 / TRD-15 are moot — the substrate they would govern is removed"), not a file deletion. The superseding ADR must also take the next free number: **`0009`** — `0008` is already occupied by `0008-boot-refuses-without-postgres.md`.

## Measured blast radius

> **These citations are repo-side (`packages/**:line`, `.github/**`), NOT `.claude/knowledge-base/references/` citations.** They are a measurement of this codebase (plan ADR D5), deliberately excluded from the reference-citation gate. Every corner section above carries its own reference citations independently.

**Module sizes — verified, non-test LOC matches the roadmap exactly:** `domain/extraction` 5 files / 571 · `domain/graph-store` 5 / 1084 · `domain/query-classifier` 5 / 258 · `domain/rerankers` 4 / 176. Including tests the four dirs total 3044 lines across 30 files; the roadmap's "~2700" is the non-test figure plus rounding.

**The deletion set is larger than the four directories (ADR D6).** Three further components:

| Component | Evidence | Note |
|---|---|---|
| `packages/core/src/domain/retrievers/graph-retriever.ts` (147 LOC) + `global-retriever.ts` (163 LOC) | re-exported at `packages/core/src/domain/retrievers/index.ts:22-23`; raw SQL against the graph tables at `graph-retriever.ts:79,89,98` and `global-retriever.ts:77` | The **actual** `graph`/`global` retrievers. 310 LOC outside the "~2700". Orphaned by the excision → `/code-quality` `dead_code_unallowlisted_typescript` (FAIL_HARD) if left. |
| `packages/api/src/server/handlers/graph.ts` | `graphRouteDefs:51`, `registerGraphRoutes:92`; mounted at `packages/api/src/server/app.ts:705-711` | **A public, OpenAPI-registered, `rag:read`-scoped REST surface**: `GET /v1/collections/{id}/graph`, `GET /v1/collections/{id}/communities`. Absent from the M2 DoD. |
| `packages/api/src/graph-token-cap.ts` | imported by `app.ts:70` and `worker.ts:846-850` | `THEORAG_GRAPH_*_TOKEN_CAP` fail-fast parser + `isEnvFlagTrue` |

**The milestone's premise needs one correction.** `ROADMAP-v9.md:199,97` asserts the substrate "não executa em ambiente nenhum". True of the retrieval strategies; **false of the graph read surface**. `registerGraphRoutes` is mounted whenever a pool exists (`app.ts:707`), and `listGraph` (`packages/core/src/domain/graph-store/graph-store.ts:256-318`) filters **only** on `workspace_id`/`collection_id` — there is **no `type` filter** — while the always-on wiki feed writes `type='wiki_page'` / `description='wiki_link'` rows into the same tables. Therefore `GET /v1/collections/{id}/graph` **returns real data in any deployment using the OKF wiki**. This is a live, data-bearing, publicly documented endpoint — removing it is a public-API deletion with its own release note and OpenAPI diff, not dead-code cleanup.

**Strategy enum — 12 declaration sites, 3 of them hand-duplicated outside the contract module:**

| Site | Note |
|---|---|
| `packages/core/src/contract/retrieval/strategy.ts:8` | canonical `z.enum(['vector','keyword','hybrid','graph','global'])` |
| `packages/core/src/contract/retrieval/retrieve-params.ts:37`, `packages/core/src/contract/answer/create-answer-params.ts:21` | reuse the schema |
| `packages/api/src/server/handlers/retrievals.ts:78` (reuse) + `:134` (OpenAPI `oz.enum` **duplicate**) | |
| `packages/api/src/server/handlers/answers.ts:73` (reuse) + `:150` (OpenAPI duplicate) | |
| `packages/api/src/server/handlers/answers-stream.ts:93` (OpenAPI duplicate) | |
| `packages/mcp/src/tools.ts:125,151` | independent `z.enum` in the MCP `retrieve` and `ask` tools |
| `packages/sdk/src/types.ts:29` | independent hand-written TS union, **not** imported from core |

No `'auto'` value exists — auto-selection happens by omitting `strategy`. There is no static OpenAPI file; the spec is generated at runtime from the inline `oz.*` registrations. There is no UI/dashboard package in this repo (`packages/` = api, core, mcp, sdk).

**Dispatch + router:** `packages/api/src/server/providers/retriever-selection.ts:149,152`; `packages/core/src/domain/query-classifier/router-policy.ts:17-18` maps `global_sensemaking → 'global'`, `multi_hop → 'graph'`.

**Importers of the four doomed dirs.** `query-classifier` and `rerankers` are **public npm subpath exports** (`packages/core/package.json:88-90,96-99`) consumed by 14 files in `packages/api` — but note they are *not* GraphRAG-only: reranking and query routing are live features. `extraction` and `graph-store` have no public subpath; they leak only via the `pipeline` barrel. Core-internal importers: `pipeline/types.ts:21,23,27`, `pipeline/index.ts:117-127`, `stages/extract-stage.ts:16-17`, `stages/wiki-link-stage.ts:19`, `stages/communities-stage.ts:20`, `stages/community-reports-stage.ts:23`, `wiki/okf-producer.ts:20`, `retrievers/graph-retriever.ts:16`, plus 27 core test/eval files.

**Barrel (`packages/core/src/domain/pipeline/index.ts:114-127`)** re-exports `createGraphStore`/`GraphStore` (117), `createCommunityStore`/`CommunityStore` (119), and the extraction factories (120-127). The `wiki` re-export the DoD preserves is separate.

**Env flags:** `packages/api/src/worker.ts:828` (`THEORAG_GRAPH_EXTRACTION`), `:837` (`_LLM`), `:838` (`_COMMUNITIES`), `:842` (`_COMMUNITY_REPORTS`), plus `:846` `_REPORTS_TOKEN_CAP`, `:849-850` `_EXTRACTION_TOKEN_CAP`, `:854` `_EXTRACTION_GLEANINGS` — **7 flags, not 4**. Parser at `packages/api/src/graph-token-cap.ts:1-25`. Dogfood harness reads them at `packages/api/dogfood/runner.ts:286,289,292`. No occurrence in `docker-compose.yaml` / `docker-compose.deploy.yml` / `docs/`. `.env.example` could not be read in this session — **unverified**.

**Schema (6 tables, not 4 families):** `packages/core/src/infrastructure/db/schema.ts:369` `graph_entities` · `:395` `graph_edges` · `:437` `graph_communities` · `:476` `graph_community_members` · `:504` `graph_community_reports` · `:537` `graph_extraction_cache`. Migrations: `0018_graph_store.sql`, `0019_fat_albert_cleary.sql`, `0020_nostalgic_screwball.sql`, `0021_nostalgic_true_believers.sql`, `0022_fresh_susan_delgado.sql`, `0026_add_community_report_sha.sql` (all under `packages/core/src/infrastructure/db/migrations/`). **FK safety: no surviving table outside the cluster references any of the six** — the only inbound references are intra-cluster or to `workspaces.id`.

**Tests/evals/dogfood referencing the removed strategies:** contract tests `retrievals-strategy.test.ts:11,27`, `answers-strategy.test.ts:14,36,45,52,54`, `answers-stream-strategy.test.ts:56,67,77`; `packages/api/tests/contract/router-observability.contract.test.ts:131,158,175,195,218,264,383,416`; `packages/mcp/src/tools.test.ts:230,235`; `packages/sdk/src/resources/answers.test.ts:93-94,104-105`; dogfood scenarios **s015, s016, s017, s018, s019, s021**; eval harness `packages/core/eval/run-v8-m1-hypothesis.ts`, `run-v8-m2-scale-law.ts`, `run-v8-m5-hierarchical.ts`, `run-v8-scale-eval.ts`.

**CI exposure — the roadmap's claim confirmed, with one nuance.** `.github/workflows/ci.yml:76` (`pnpm -r test`) runs contract tests that exercise `strategy:'graph'`/`'global'` **with stub retrievers only** — no graph-store, no Postgres, no Louvain. `.github/workflows/integration.yml:85` runs only the *api* package's integration suite; the core package's `test:integration` (which holds every GraphRAG integration + eval-gate test) is **invoked by no workflow**. No CI job executes the real GraphRAG runtime path.

**Publication status — measured today (2026-07-26).** `https://registry.npmjs.org/@usetheo/rag`, `…/rag-api`, `…/rag-mcp`, `…/rag-sdk` all return **HTTP 404**. All four are at version `0.0.0-rc.0`; `packages/api` is `private: true`, the other three `private: false` but **never published**.

## Cross-cutting Comparison

| Mechanic | stripe-node | openai-node | anthropic-sdk | llama-index | pg-boss | nango | r2r | graphrag | composio |
|---|---|---|---|---|---|---|---|---|---|
| Enum-value removal | ⚠️-marked, per-value, major | outright, MIGRATION.md | — (wire 4xx) | keep-token + runtime raise | — | — | — | — | — |
| Test proves rejection | — | no | warns only (message asserted) | **no test on its own shims** | — | — | — | — | — |
| Destructive-drop pattern | — | — | — | — | symmetric install/uninstall | `dropTableIfExists`, empty `down` | copy→count→drop, `IF EXISTS` | — | — |
| Rollback API | — | — | — | — | **public + documented + advisory-lock, 5/5** | per-file convention, 182/253 real | Alembic, 6/6 real | — | — |
| Down-path tested with data | — | — | — | — | **`it.skip`** | no-op stub | none | — | — |
| Dep leaves with the code | — | n/a | — | yes (2/2) | — | — | — | **no — networkx lingers** | — |
| Removal semver level | major | major | — | package-level | — | — | — | **minor (subsystem!)** | — |
| Decision records | — | — | — | — | — | — | — | — | in-place amendment, `## Verification` |
| MADR supersede | — | — | — | — | — | — | — | — | **none (0/18 corpus-wide)** |

## ADRs

### D1 — Hard-remove `graph`/`global` from the Zod enum; do NOT keep the token

**Decision:** delete both values from `packages/core/src/contract/retrieval/strategy.ts:8` and from all 11 duplicate declaration sites. Do not retain the tokens as rejected-with-a-custom-error members.

**Rationale:** the Zod `z.enum` already produces a typed, field-level validation rejection for an unlisted value, surfaced as a 4xx by the existing error middleware — the DoD's *"erro de validação tipado, não um fallback silencioso"* is satisfied **by construction**, with no new code (parsimony ladder rung 3, `.claude/rules/parsimony-ladder.md` — use the platform feature already present). The keep-the-token alternative has exactly one precedent (llama-index `.../struct_store/pandas.py:10-22`) and that precedent is measurably unmaintained (zero tests, Q1). **Alternatives considered:** (a) keep the token with a bespoke `RemovedStrategyError` — rejected: it adds a permanent special case to the contract module for an unmeasured consumer base, and no peer sustains the pattern; (b) deprecate across two majors (stripe-node's discipline) — rejected as inapplicable per D2; (c) let the enum stay and no-op — rejected, that is the silent fallback the DoD forbids and the status quo the milestone exists to end.

**Consequences:** the mechanism is free, but two obligations follow. **(i)** the dispatch branches at `packages/api/src/server/providers/retriever-selection.ts:149,152` must be removed together with any residual `else → vector`, or the silent fallback returns through the back door. **(ii)** the error *message* should name the removal ("strategy 'graph' was removed in vX; use 'vector' or 'hybrid'") and, per `.claude/rules/testing.md` § 4.1, the negative-case test must assert **that specific message**, not merely that it rejects — a discipline no corpus peer applies, so theo-rag is setting it, not copying it.

### D2 — Treat the packages as unpublished: the semver-major framing is about the *contract*, not about consumers

**Decision:** proceed with a major-shaped release note and a `§ Removed` CHANGELOG entry, but record in the ADR that **the breakage is structural, not measured**, because all four packages return HTTP 404 on npm and sit at `0.0.0-rc.0`.

**Rationale:** ROADMAP-v9 M2's top-risk 1 requires the milestone to *"tentar medir (download stats do npm) antes de publicar"*. Measured 2026-07-26: `@usetheo/rag`, `@usetheo/rag-api`, `@usetheo/rag-mcp`, `@usetheo/rag-sdk` → **404, nothing published**. There is therefore **no external consumer to break** through the npm channel, and the deprecate-then-remove window question (Q6) is moot: a deprecation window protects installed consumers, and there are none. What is *not* moot is the **edge-exposed HTTP contract** — theo-rag is a live Level-2 capability behind `/v1/rag/*` (`CLAUDE.md § Edge integration status`), so a client with `strategy:'graph'` in a stored config is a real risk even with zero npm installs. **Alternatives:** (a) claim a measured semver-major — rejected as unsupportable (Rule 3); (b) call it non-breaking because nothing is published — rejected, it breaks the HTTP surface regardless of the npm channel.

**Consequences:** the release note names the removal and the version discipline is honored, while the ADR states plainly that the blast radius through npm is *zero measured* and through the edge is *unmeasured*. If download stats ever become available they should be re-checked before the next public-surface removal.

### D3 — The superseding ADR's basis is carrying cost, NOT falsification

**Decision:** ADR **0009** (next free number — `0008` is taken by `0008-boot-refuses-without-postgres.md`) supersedes ADR 0006 on the explicit ground that **the CONDITIONAL GO's thin path was built and never operationalized**, not on the ground that the evidence falsified GraphRAG.

**Rationale:** this is the honesty crux of M2 and it must not be fudged. ADR 0006's own revisability clause (`.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:123-125`) downgrades the verdict *"if M8's answer-quality measurement at scale CONTRADICTS the proxy"*. **M8 did not contradict it** — `.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3` records `NORTH_STAR_INCONCLUSIVE`, and line 17 explicitly names *"a definitive answer-quality-at-scale eval"* as **the v9 follow-up** — the measurement M2 is deleting the substrate *instead of* running. Writing "the evidence falsified GraphRAG" would be a fabrication (Unbreakable Rule 3). The defensible basis is different and is fully supported: four roadmaps after the substrate was built it executes in **zero deployments and zero CI jobs** (measured above), it carries 7 env flags, 6 tables, 3 dependencies, and ~3000 LOC of maintenance surface, and the only answer-shaped metric ever taken still favors vector (`recall_at_k` 0.7167 vs 0.3667, ADR 0006 Disconfirming #2). The decision is that the **option value no longer justifies the carrying cost** — which is a legitimate, and different, argument. **Alternatives:** (a) claim falsification — rejected, fabrication; (b) run the answer-quality eval first, then decide — a genuinely defensible alternative that the ADR must record as *considered and rejected*, with the reason (it re-invests in a substrate nothing consumes) so a future reader can weigh it; (c) leave 0006 Accepted and delete silently — rejected, it breaks the audit trail, which is precisely what the DoD forbids.

**Consequences:** the ADR must carry (i) bidirectional links (0006 gets `Superseded by 0009`; 0009 declares `Supersedes 0006`) — a mechanic **no corpus peer implements** (0/18), so it comes from the MADR spec, not from prior art; (ii) a composio-style **`## Verification` / reopen-condition** section stating the concrete measurement that would justify rebuilding; (iii) a one-line **declination** of the two never-written proposals TRD-2 / TRD-15; (iv) an explicit note that the v8-M8-recommended eval is being **declined, not completed**.

### D4 — Sequence the DROP as expand/contract with a pre-drop row-count gate; define "verified" as structural

**Decision:** (1) count rows in all six tables and record the counts in the release log **before** the migration; (2) drop with `DROP TABLE IF EXISTS`; (3) ship a declared down-migration that recreates the schema (not the data) and prove it by a real rollback→forward round-trip against a live Postgres; (4) state in the ADR that the data loss is **irreversible**, in the artifact itself.

**Rationale:** every element has peer backing, and the honest limits are peer-measured too. Guarded drops: `.claude/knowledge-base/references/nango/packages/database/lib/migrations/20240628193211_legacy_records_drop.cjs:1-16` and `.claude/knowledge-base/references/r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:172-174`. Structural round-trip verification against a real DB: `.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:359-394`. Pre-drop counting: r2r `:166-169` — adopted **with** the assertion r2r omits (its count is unenforced). Stating irreversibility at the point of deletion: nango's `// there is no coming back from this` (`:14-16`). **Alternatives:** (a) claim data-recoverable rollback — rejected, no peer achieves it and pg-boss's own data round-trip test is `it.skip`'d (`.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:144`); (b) two-release window keeping the tables — **worth considering** for the wiki rows specifically (D5), rejected for the GraphRAG-only tables because nothing reads them; (c) no down-migration at all (nango's 28%-no-op norm) — rejected, it forfeits the only verification that is actually available.

**Consequences:** the DoD's *"execução verificada contra um Postgres real"* is met in the pg-boss sense (structure) and explicitly **not** in the data sense. `ROADMAP-v9.md:214` risk 3 already anticipates this; the ADR should quote the measured row counts so the decision is auditable.

### D5 — The wiki feed must be migrated to its own store BEFORE the graph tables drop

**Decision:** M2 cannot delete `graph-store` wholesale. Either (a) migrate the wiki link-graph feed to wiki-owned tables and a narrow store first, then drop everything GraphRAG; or (b) retain a minimal graph-store subset in place. Option (a) is recommended.

**Rationale:** measured coupling. `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:67,87` calls `GraphStore.upsertEntities`/`upsertEdges`; `packages/api/src/worker-stage-executor.ts:301-319` invokes that stage for every `source_type='wiki'` document and is **not** gated on `graphExtraction` (the comment at `:302` says so); `packages/api/src/worker.ts:882` wires `createGraphStore(pool)` **unconditionally** for exactly that reason. The wiki has **no tables of its own** — its `type='wiki_page'` nodes and `description='wiki_link'` edges live in the same `graph_entities`/`graph_edges` as the LLM extractor's rows, discriminated only by column values. Two distinct failure modes follow: deleting the *module* breaks the build of `@usetheo/rag/pipeline`, which `worker-stage-executor.ts`, `worker.ts` and `server/app.ts` all import → **ingest stops entirely, for everything**, not just the wiki; deleting only the *tables* makes every wiki ingest throw `GraphStoreError`, swallowed non-fatally at `worker-stage-executor.ts:307-318` and visible only as a log line → the link graph silently stops being populated forever. This is the leaky-abstraction case `.claude/rules/architecture.md` § 6 names, and the silent-degradation case `.claude/rules/error-handling.md` § 5 names. **Alternatives:** (a) keep the minimal subset — viable: the wiki uses only `createGraphStore`, `upsertEntities`, `upsertEdges` and their types, never `countByWorkspace`/`listGraph`/`getCachedExtraction`/`putCachedExtraction`, and never touches `community-store.ts` (425), `community-detection.ts` (156) or `community-report.ts` (142); that subset is roughly 150-160 of `graph-store.ts`'s 321 lines, ~15% of the module. Rejected as the *recommendation* because it leaves the wiki permanently coupled to a module named for a deleted feature, on tables named `graph_*` — deferring the boundary problem rather than closing it. (b) delete the wiki feed too — rejected, ROADMAP.md M24-M26 is live product.

**Consequences:** M2 grows a prerequisite task (wiki store extraction + a data migration moving existing `wiki_page`/`wiki_link` rows) that the DoD currently states only as an option (`ROADMAP-v9.md:205`: *"migrado para um store próprio ou removido junto"*). This is the single largest scope item the discovery surfaced, and it is a strong candidate for the two-release window rejected in D4(b): move the wiki rows out in release N, drop the graph tables in release N+1.

### D6 — Decide the `/v1/graph` endpoints explicitly; they are live, not dead

**Decision:** `GET /v1/collections/{id}/graph` and `GET /v1/collections/{id}/communities` must get an explicit verdict in the plan — removed (public-API deletion, its own release note + OpenAPI diff) or repointed at the wiki-owned store from D5.

**Rationale:** they are registered in the public OpenAPI document, `rag:read` scope-gated, and mounted whenever a pool exists (`packages/api/src/server/app.ts:705-711`). Because `listGraph` (`packages/core/src/domain/graph-store/graph-store.ts:256-318`) applies **no `type` filter**, and the wiki feed is always-on, `GET /v1/collections/{id}/graph` **returns real data in any wiki-using deployment**. Deleting the tables under a live endpoint yields a 500 on a documented route. **Alternatives:** (a) treat them as dead code covered by the module deletion — rejected on the measurement above; (b) leave them mounted against dropped tables — rejected, it ships a guaranteed 500.

**Consequences:** if the wiki store is extracted (D5), repointing `/v1/collections/{id}/graph` at it preserves a genuinely useful wiki-graph explorer and turns a deletion into a narrowing. Either way the OpenAPI diff belongs in the release note.

## Recommendations

Ordered by the risk each retires. Every one carries peer evidence or a repo measurement.

1. **Migrate the wiki link-graph feed to its own store before dropping anything (D5).** *Evidence:* `wiki-link-stage.ts:67,87` + unconditional wiring at `worker.ts:882` + `listGraph`'s missing type filter. This is a **hard prerequisite**, not a sub-task: without it the excision either fails the build or silently breaks live product. Recommend the two-release window — move wiki rows in release N, drop graph tables in N+1 — the shape r2r uses (`.claude/knowledge-base/references/r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:151-174`).
2. **Hard-remove the enum values and delete the dispatch branches in the same change (D1).** *Evidence:* stripe-node's per-value major removal (`.claude/knowledge-base/references/stripe-node/CHANGELOG.md:547`). Zod gives the typed rejection for free; the risk is not the enum, it is a leftover `else → vector` at `packages/api/src/server/providers/retriever-selection.ts:149,152` reintroducing the silent fallback. Add the removal-naming message (llama-index `.../struct_store/pandas.py:10-22`) and a negative-case test asserting **that message** per `.claude/rules/testing.md` § 4.1 — no peer does this, so it is theo-rag's own bar.
3. **Write ADR 0009 on carrying cost, and say plainly that the v8-M8 eval is being declined (D3).** *Evidence:* `.claude/knowledge-base/adrs/0006-...:123-125` vs `.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3,17`. Include bidirectional supersede links (MADR — **not** in the corpus, 0/18), a composio-style `## Verification` section as the reopen condition (`.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:1-45`), and the one-line declination of the unwritten TRD-2/TRD-15 proposals.
4. **Sequence the DROP as count → guarded drop → structural down-migration, and define "verified" as structural (D4).** *Evidence:* pg-boss's symmetric uninstall + lock-guarded rollback (`.claude/knowledge-base/references/pg-boss/src/migrationStore.ts:12-20`, `.claude/knowledge-base/references/pg-boss/src/contractor.ts:18-20,93-96`, `.claude/knowledge-base/references/pg-boss/docs/api/utils.md:20-26`) and its real-DB round-trip test (`.claude/knowledge-base/references/pg-boss/test/migrationTest.ts:359-394`); nango's honesty about irreversibility (`.../20240628193211_legacy_records_drop.cjs:14-16`). Enforce the row-count assertion r2r omits.
5. **Verify the dependency actually leaves — do not trust the changelog line (Q3).** *Evidence:* graphrag claims NetworkX removal at `.claude/knowledge-base/references/graphrag/CHANGELOG.md:62` while `.claude/knowledge-base/references/graphrag/packages/graphrag/pyproject.toml:48` still pins it and two modules still import it. theo-rag's case is clean (single consumer at `community-detection.ts:15-18`), so the DoD's "build + suite green without them" is achievable — but re-lock `pnpm-lock.yaml` in the same commit as the manifest edit, given `pnpm-workspace.yaml:8,10`'s `minimumReleaseAge` / `trustPolicy: no-downgrade`.
6. **Extend the deletion set to the three components outside the four directories, and give `/v1/graph` an explicit verdict (D6).** *Evidence:* `retrievers/graph-retriever.ts` + `global-retriever.ts` (310 LOC, `retrievers/index.ts:22-23`), `handlers/graph.ts:51,92` mounted at `app.ts:705-711`, `graph-token-cap.ts`. Also correct the flag count: **7**, not 4 (`worker.ts:828,837,838,842,846,849-850,854`).

## Unresolved Questions

1. **MADR-conformant supersession** — not derivable from this corpus (0/18 peers use it; ADR D4 of the plan). Consult the MADR spec directly during `/to-plan`. What the corpus *does* contribute is composio's requirement that an updated decision carry a `## Verification` section.
2. **Do any deployments hold GraphRAG-extracted rows** (as opposed to wiki-fed rows) in `graph_entities`/`graph_edges`? Requires a production row count filtered by `type`. This is D4's step (1) and is a `/to-plan` task, not answerable from the repo.
3. **`.env.example`** could not be read in this session (permission), so whether the 7 `THEORAG_GRAPH_*` flags are documented there is **unverified**.
4. **Edge-side consumers of `strategy:'graph'`** — the npm channel is provably empty (404×4), but stored client configs hitting `/v1/rag/*` are unmeasured. D2 records this as the real, unquantified risk.

## Blocked questions

None. All 8 research questions were answered; Q8's lightrag/hipporag arm closed as a **verified negative** (both repos carry no changelog or migration artifact of any kind) rather than as a block.

## Confidence

**SHIPPABLE_WITH_CAVEATS — 89.0** (weighted_avg 94.5). research_coverage 100 (4/4 corners) · reference_citations 100 (**29/29 verified, 0 fabricated**) · blueprint_completeness 100 (10/10 sections, 6 ADRs) · structural_risk 63 (15 smell hits).

Zero hard caps. The single cap entry `soft_floor_citation_density_low` is a SOFT floor (0.80 citations/200w over 7258 words), diluted by the deliberately repo-side `## Measured blast radius` section per plan ADR D5. `/discover-improve` not required.

Reports: `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-discover-confidence-2026-07-26.{json,md}`.
