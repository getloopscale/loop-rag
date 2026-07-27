# Discovery Plan: Excising a public capability — prior art on removal, not construction

> **Version 1.1** — MUST-FIX items EC-1..EC-4 from `.claude/knowledge-base/reviews/v9-m2-graphrag-excision-edge-cases-2026-07-26.md` absorbed (Q3 method rewritten for shallow clones; Q8's lightrag/hipporag arm re-pointed at the only artifacts those repos have; the deletion set corrected to include the two retrievers, the `/v1/graph` REST surface and `graph-token-cap.ts`; the two "ADR drafts" reclassified as unwritten proposals). ROADMAP-v9 M2 deletes the GraphRAG substrate: 4 module families, 6 database tables, 3 runtime dependencies, and 2 values of a published retrieval-strategy enum. Every prior milestone in this repo asked "how do mature projects *build* X"; this one inverts the question to **"how do they *remove* X without breaking consumers and without losing the ability to bring it back"**. This plan scopes a deep read of the 18 peer projects cloned under `.claude/knowledge-base/references/` on four removal mechanics: enum-value retirement, destructive schema migration, deletion reversibility, and superseding a still-recent decision record. The blueprint it produces is the prior-art input to `/to-plan` for M2.

**Slug:** `v9-m2-graphrag-excision`
**Owner:** theo-rag maintainers
**Created:** 2026-07-26
**Milestone:** `M2` (`ROADMAP-v9.md:197`)
**Time budget:** 8h (per-project breakdown in ADR D1)

## Context

ROADMAP-v9 is a **remediation** roadmap derived from a Staff-level system-design audit executed 2026-07-25 over `packages/` (48 modules, 981 files, ~38k production LOC), which produced 106 evidence-backed findings and a weighted score of 3.15/5 — with **Deletion scoring lowest at 2.0/5** (`.claude/knowledge-base/audits/2026-07-25-system-design.md`). The audit's fifth headline is the one M2 answers: *"o codebase sabe somar e nunca demonstrou que sabe subtrair"* (`ROADMAP-v9.md:97`) — zero `@deprecated` annotations across 981 files and 8 roadmap generations, ~2700 LOC of GraphRAG that executes in no deployment and no CI job, and two of five public retrieval strategies that are silent no-ops.

Three facts make this discovery necessary rather than optional:

1. **The reversal contradicts a 12-day-old accepted decision.** `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md:69` records **CONDITIONAL GO** for GraphRAG. Its own revisability clause (line 123-125) fires only *"if M8's answer-quality measurement at scale CONTRADICTS the proxy"*. M8 did not contradict — it returned **NORTH_STAR_INCONCLUSIVE** and explicitly named *"a definitive answer-quality-at-scale eval"* as **the v9 follow-up** (`.claude/knowledge-base/audits/v8-m8-northstar-2026-07-15.md:3,17`). M2 deletes the substrate *instead of* running that eval. The superseding ADR therefore cannot lean on "the evidence falsified GraphRAG" — it must argue a different, honest basis (carrying cost vs option value). Getting that argument's *shape* right is a research question, not a drafting detail (Unbreakable Rule 3 — Honestidade Extrema).
2. **The deletion is entangled with live product.** `packages/core/src/domain/pipeline/stages/wiki-link-stage.ts:67,87` calls `GraphStore.upsertEntities`/`upsertEdges`, wired **unconditionally** at the composition root (`packages/api/src/worker.ts:882`) so the always-on OKF-wiki link-graph feed runs even when GraphRAG extraction is off. The wiki (ROADMAP.md M24-M26) is live product and shares the *same* `graph_entities`/`graph_edges` tables, discriminated only by column values. A naive delete is not a degradation — it is a build failure of the whole api/worker package.
3. **The blast radius crosses a published surface.** `packages/core/src/contract/retrieval/strategy.ts:8` is the canonical enum; it is hand-duplicated in 11 further declaration sites across `api`, `mcp` and `sdk`. `@usetheo/rag` is Apache-2.0 and `private: false`.

Project rules that bind this discovery: `.claude/rules/cycle-discover.md` (the chain and its hard gates), `.claude/rules/testing.md` § 4.1 (a negative-case test must assert the *specific typed error*, not merely "it throws" — directly relevant to the DoD's "typed validation error, not a silent fallback"), `.claude/rules/error-handling.md` § 2 (errors explicit and typed), and `.claude/rules/architecture.md` § 6 (leaky abstractions — the shared-table coupling between wiki and GraphRAG is exactly that).

## Objective

Produce a blueprint that lets `/to-plan` decide **the four removal mechanics of M2** — (a) what happens to a client that sends `strategy:'graph'` after removal, (b) how the DROP of 6 tables is sequenced and what "verified rollback" can honestly mean, (c) what makes the deletion recoverable, and (d) what a superseding ADR must contain to be honest rather than merely procedural — each grounded in peer evidence rather than invention.

Measurable success criteria:

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] The blueprint states explicitly, for each of the 4 mechanics, whether peer practice **supports or contradicts** the DoD as written in `ROADMAP-v9.md:203-217`
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/stripe-node/` | `CHANGELOG.md`, `README.md` | The corpus's most disciplined public-API deprecation policy; ships `⚠️`-marked enum-value removals tied to pinned API versions |
| `.claude/knowledge-base/references/openai-node/` | `MIGRATION.md`, `CHANGELOG.md` | Generated SDK with a written breaking-change migration guide; removes namespaces/methods outright |
| `.claude/knowledge-base/references/anthropic-sdk/` | `src/core/error.ts`, `MIGRATION.md` | Typed-error hierarchy — the shape a "typed rejection" would take in a TS SDK |
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/indices/struct_store/`, `.../query_engine/`, `docs/src/content/docs/framework/changes/` | The only peer found that **keeps the symbol and rejects it at runtime with a message naming the replacement** — the closest analog to the DoD's typed-rejection requirement |
| `.claude/knowledge-base/references/pg-boss/` | `src/migrationStore.ts`, `src/contractor.ts`, `docs/api/` | Symmetric install/uninstall per schema version + a first-class `rollback()` API; Postgres, same stack as theo-rag |
| `.claude/knowledge-base/references/nango/` | `packages/database/lib/migrations/`, `.agents/skills/creating-database-migrations/` | Real production `DROP TABLE` migrations with an *empty* `down()` and a team policy that says so out loud |
| `.claude/knowledge-base/references/r2r/` | `py/migrations/versions/` | Expand/contract with copy → count-check → drop; a RAG peer, so the table shapes are comparable |
| `.claude/knowledge-base/references/graphrag/` | `CHANGELOG.md`, `docs/` | The upstream project whose approach theo-rag borrowed; has itself removed whole subsystems (DataShaper, old pipeline runner) |
| `.claude/knowledge-base/references/composio/` | `docs/decisions/`, `.agents/skills/docs-decisions/` | The corpus's only decision-record convention, including an "Updating Existing Decisions" procedure |
| `.claude/knowledge-base/references/lightrag/`, `.../hipporag/` | repo root + `README.md` + CHANGELOG-equivalents | GraphRAG-family peers — used only to check whether either retired a graph subsystem and how it recorded it |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/*/node_modules/`, `dist/`, `build/`, `.venv/`, `target/` | Build artifacts and vendored trees — not source of truth |
| `.claude/knowledge-base/references/{bullmq,cocoindex,inngest-js,langgraph,mcp-typescript-sdk,superglue,anythingllm}/` | Surveyed and found to yield nothing on the four removal mechanics; excluded to protect the time budget (ADR D3). Their absence from the blueprint means "not covered", never "they do not do it" |
| `.claude/knowledge-base/references/graphrag/` source tree (`graphrag/**/*.py`) | Only its CHANGELOG/docs are in scope — we are studying how it *records* removals, not how it implements GraphRAG |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |
| The web (WebSearch/WebFetch) | ADR D4 — deferred, with the named gap |
| `packages/**`, `.github/**`, and every migration file in this repo | Discovery produces a document. The excision itself is `/implement`'s job under `/to-plan` |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index 1.5h · pg-boss 1.5h · nango 1h · stripe-node 1h · r2r 1h · graphrag 0.5h · composio 0.5h · openai-node + anthropic-sdk 0.5h combined · lightrag + hipporag 0.5h combined. Total 8h.

**Rationale:** budget follows evidence density measured during a pre-flight sweep, not project fame. llama-index and pg-boss each hold a *unique* mechanic the rest of the corpus lacks (runtime typed rejection of a retired symbol; symmetric down-migrations with a public `rollback()` API), so they get the deepest dives. nango and r2r are the honest counter-examples on irreversibility. lightrag/hipporag get a timeboxed negative check — if they have not retired a graph subsystem, that absence is itself a finding worth 30 minutes and no more.

**Alternatives considered:** (a) equal split across all 18 references — rejected, it would spend 6h on projects a pre-flight sweep already showed yield nothing on removal mechanics, violating KISS (Unbreakable Rule 10) and starving the two projects that carry the decisive evidence; (b) single deep dive on llama-index — rejected, it would leave the destructive-migration corner (the highest-risk, irreversible part of M2) with zero peer evidence; (c) no time budget — rejected, `cycle-discover.md § Stop conditions` requires one and an unbounded loop on 18 repos will exhaust its iteration budget before the migration corner is reached.

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next. Do NOT pad with unrelated hotspots from a different question's scope.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project BLOCKED with reason "budget exhausted" and continue with the next project. If every remaining project is in the same state (every question either `done` or honestly `blocked`), emit `<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest blocked-questions report. Never emit `BLUEPRINT_COMPLETE` from a state with blocked questions.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Unbreakable Rule 3).

**Consequences:** the blueprint will be deep on enum-retirement and destructive-migration mechanics and deliberately thin on the reversibility corner, where the corpus is genuinely poor (D4 records the gap). Blocked questions surface in `## Blocked questions (if any)` and become next-discovery seed.

### D2 — Study removal artifacts, not feature source

**Decision:** For every in-scope project, the primary evidence is **CHANGELOG / MIGRATION / UPGRADING docs, migration files, and deprecation shims** — read end-to-end. Feature source code is read only when a doc claims a removal and we need to see the mechanism (e.g., the `raise` in a deprecation shim, the `uninstall` array in a migration store).

**Rationale:** the question is inverted from every prior discovery in this repo. Reading `llama-index`'s retrieval implementation teaches nothing about how llama-index *retires* a retrieval class; the `deprecated_terms.md` doc and the shim's `__init__` do. Alternatives: (a) read feature source and infer the removal policy — rejected, inference is exactly the post-rationalization the `plan-confidence` golden rule warns about (`.claude/rules/plan-confidence-golden-rule.md § Why this rule exists`); (b) read only docs, never code — rejected, a documented deprecation policy that the code does not implement is a claim, not evidence, and the blueprint must be able to tell the two apart.

**Consequences:** citations will skew toward `CHANGELOG.md:{line}` and migration files. Every *policy* claim must be paired with a *code* citation showing the policy enforced, or be labelled "documented but unverified in code".

### D3 — Pre-flight negative sweep before the deep read

**Decision:** Before spending the per-project budget, run one broad sweep across **all 18** references for removal signals (`grep -ril` on `BREAKING`, `Removed`, `deprecat`, `DROP TABLE`, `superseded`, `UPGRADING`, `MIGRATION`). Projects with zero hits are recorded as **not covered** in the blueprint's out-of-scope table with the exact command that returned empty, and skipped.

**Rationale:** the DoD needs to know where prior art is *absent* as much as where it exists — "no peer in an 18-project corpus keeps a retired enum token and rejects it with a purpose-built error type" is a decision-grade finding, and it is only credible if the negative was actually searched for rather than assumed. This is the `testing.md § 4.1` negative-case discipline applied to research: for every "what does the field do", also ask "what is the first place it does not". Alternatives: (a) skip the sweep and trust the in-scope list — rejected, it makes every absence unfalsifiable; (b) deep-read all 18 — rejected by D1's budget.

**Consequences:** the blueprint carries an explicit **coverage-of-the-corpus** statement, so a later reader can distinguish "the field does not do this" from "we did not look".

### D4 — Web research deferred; the gap is named, not hidden

**Decision:** This discovery uses **only** the local reference corpus. No WebSearch/WebFetch.

**Rationale:** a pre-flight sweep established that the corpus does **not** cover MADR-style supersession (zero hits for `superseded-by`/`supersedes:` across all 18 projects; composio's convention mutates the record in place instead — `.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:37`). Rather than pad Q8 with a weak local proxy, the honest move is to answer Q8 from what the corpus *does* show (in-place amendment vs new-record supersession, and what composio requires an update to contain) and record the MADR-spec gap as an open question for `/to-plan`. Alternatives: (a) add web research — rejected for this pass: it widens the time budget past D1 and `.claude/rules/discover-web-allowlist.txt` would have to be extended, which is a change to a rules file during a discovery phase; (b) claim MADR conformance from memory — rejected outright, that is a fabricated citation (hard cap, `.claude/rules/discover-plan-golden-rule.md § 1`).

**Consequences:** Q8's answer will be **partial by construction** and must say so. The blueprint's Unresolved Questions section carries "MADR-conformant supersession mechanic — not derivable from this corpus; consult the MADR spec directly during `/to-plan`".

### D5 — The repo-side blast radius is measured, not researched

**Decision:** The exact blast radius inside `packages/` (importers, barrels, enum declaration sites, strategy-literal consumers, env flags, migrations, dependency import graph, CI exposure) is measured **before** the peer read, by direct `rg`/`wc`/`find` over this repo, and carried into the blueprint as a first-class section alongside the peer findings.

**Rationale:** peer practice is only actionable against a known surface. "Stripe hard-removes enum values in a major" is useless advice until we know the enum is declared in 12 places, 3 of them hand-duplicated outside the canonical `contract/` module. This is not a research question (no peer can answer it) — it is a measurement, and treating it as research would invite estimation where counting is available (Unbreakable Rule 3). Alternatives: (a) leave it to `/to-plan` — rejected, `/to-plan`'s Baseline Context cap (`.claude/rules/plan-confidence-golden-rule.md`, `soft_floor_baseline_context_incomplete`) needs this table to exist, and discovering it late is how a deletion plan becomes guesswork; (b) make it a research question — rejected, it would consume a question slot from the 5-10 budget for something no reference project can inform.

**Consequences:** the blueprint has a `## Measured blast radius` section whose citations are `packages/**:line` (this repo) rather than `references/**` — these are NOT counted toward the reference-citation gate, and the section states that explicitly so `/discover-confidence` is not misread.

### D6 — The deletion set is larger than the four named directories (EC-3)

**Decision:** The blueprint's deletion set is the four directories **plus** three components measured outside them, each of which must be individually adjudicated (delete / retain / repoint):

1. `packages/core/src/domain/retrievers/graph-retriever.ts` (147 LOC) + `global-retriever.ts` (163 LOC) — the actual `graph`/`global` retrievers, re-exported at `retrievers/index.ts:22-23`, querying the graph tables by raw SQL (`graph-retriever.ts:79,89,98`; `global-retriever.ts:77`). 310 LOC absent from the roadmap's "~2700".
2. `packages/api/src/server/handlers/graph.ts` — `graphRouteDefs:51` / `registerGraphRoutes:92`, a **public OpenAPI-registered, `rag:read`-scoped** REST surface (`GET /v1/collections/{id}/graph`, `GET /v1/collections/{id}/communities`), mounted at `packages/api/src/server/app.ts:705-711` whenever a pool exists.
3. `packages/api/src/graph-token-cap.ts` — the `THEORAG_GRAPH_*_TOKEN_CAP` fail-fast parser, imported by `app.ts:70` and `worker.ts:846-850`.

**Rationale:** the milestone's premise that the substrate "não executa em ambiente nenhum" (`ROADMAP-v9.md:199`) holds for the retrieval strategies but is **false for the graph read surface**: `listGraph` (`graph-store.ts:256-318`) filters only on `workspace_id`/`collection_id` — **no `type` filter** — while the always-on wiki feed writes `type='wiki_page'` / `description='wiki_link'` rows into the same tables. `GET /v1/collections/{id}/graph` therefore returns real data in any deployment using the OKF wiki. Removing a *live, data-bearing, publicly-documented endpoint* is a different risk class and a different release note than removing dead code, and a plan that does not know the difference will under-scope. Leaving them out also guarantees a `/code-quality` `dead_code_unallowlisted_typescript` FAIL_HARD on the orphaned retrievers, so the DoD's "nenhum símbolo órfão sobra" would be unmeetable.

**Alternatives considered:** (a) keep the plan's scope at the four directories and let `/to-plan` discover the rest — rejected, that is the guesswork this discovery exists to prevent, and the audit's own Deletion score of 2.0/5 came from exactly this kind of unmeasured surface; (b) expand the research questions to cover the endpoints' prior art — rejected, no reference project can tell us what *our* endpoints do; this is a measurement (D5), not a research question, so it lands in the blast-radius section rather than the question budget.

**Consequences:** the blueprint must state explicitly whether `/v1/collections/{id}/graph` and `/v1/collections/{id}/communities` are removed (a public-API deletion needing its own release note and OpenAPI diff) or retained against a surviving wiki-owned store. `/to-plan` inherits that decision rather than making it blind.

## Research Questions

Each question maps to exactly one Coverage Corner and declares both phases.

| # | Question | Corner | Reference project(s) | Fase A (broad map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does a peer **test** that a retired API surface is actually rejected — is there a test asserting the specific error for a removed option, or only a compile-time type change? | tests | `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/anthropic-sdk/`, `.claude/knowledge-base/references/openai-node/` | `rg -l "DeprecationWarning\|deprecated" --glob '*test*'` under each; `ast-grep run -p 'pytest.raises($$$)' --lang python` in llama-index tests near the shim modules | Read each matching test end-to-end; capture what it asserts (error type? message? both?) and where the shim it covers lives | Table: peer → test path:line → asserted artifact (type / message / neither) → verdict on whether `testing.md § 4.1` typed-error discipline is met |
| Q2 | How does a peer **test** a destructive migration and its rollback — is the `uninstall`/`down` path exercised against a real database, or only declared? | tests | `.claude/knowledge-base/references/pg-boss/`, `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/nango/` | `rg -n "rollback\|uninstall\|downgrade" --glob '*test*'` in `pg-boss/test/`, `r2r/py/tests/`, `nango/packages/database/`; then `rg -n "migrat" pg-boss/test/` | Read each rollback/migration test; determine whether a real Postgres is wired, whether the down-path is asserted, and whether row-count preservation is checked | Table: peer → test path:line → real DB? → down-path asserted? → what "verified" means there |
| Q3 | When a peer removes the last consumer of a runtime dependency, does the dependency leave the manifest too, or linger? | deps | `.claude/knowledge-base/references/graphrag/`, `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/openai-node/` | **SNAPSHOT-only (EC-1: every clone is `--depth 1`, `rev-list --count HEAD` = 1 — git-history methods return nothing and are forbidden in this plan).** `rg -n "Remove\|Removed\|BREAKING\|drop" CHANGELOG.md` in each to name the removed subsystem; then `rg -n "<named-dep>" pyproject.toml package.json` at HEAD | Read the changelog entry, then read the manifest at HEAD: a dep still declared after its only consumer was removed IS the lingering-dep signal, observable without history | Table: peer → removal entry path:line → dep still in manifest at HEAD? → verdict (left with the code / lingered / undeterminable from a snapshot) |
| Q4 | What **tooling surface** does a peer expose for rolling a schema back — a CLI command, a library API, a hand-run SQL script, or nothing? | tools | `.claude/knowledge-base/references/pg-boss/`, `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/r2r/` | Read `pg-boss/src/contractor.ts` and `pg-boss/docs/api/utils.md`; `rg -n "down\|rollback" nango/packages/database/lib/`; `rg -n "downgrade" r2r/py/migrations/` | Read each entry point fully; capture signature, whether it is public API, whether it is documented, and whether it is locked/serialized | Table: peer → entry point path:line → public? documented? → concurrency guard (advisory lock?) |
| Q5 | How does a peer **communicate** a breaking removal at release time — changelog category, severity marker, migration-guide link, semver level — and does the semver level match the blast radius? | tools | `.claude/knowledge-base/references/stripe-node/`, `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/graphrag/` | `rg -n "⚠️\|BREAKING\|### Removed\|major:\|minor:" CHANGELOG.md` in each; `rg -n "Removed\|removed" openai-node/MIGRATION.md` | Read each hit in context: what category, what marker, is a per-item migration note attached, what semver level was actually used | Table: peer → entry path:line → category/marker → semver level → whether level matches the removal's real blast radius |
| Q6 | For a **value removed from a public enum/union**: hard-remove in a major, deprecate-then-remove across two majors, or keep the token and reject it with a typed error? What does each cost a consumer whose config file already holds the string? | techniques | `.claude/knowledge-base/references/stripe-node/`, `.claude/knowledge-base/references/llama-index/`, `.claude/knowledge-base/references/openai-node/`, `.claude/knowledge-base/references/anthropic-sdk/` | `rg -n "Remove support for values\|enum" stripe-node/CHANGELOG.md`; `ast-grep run -p 'raise DeprecationWarning($$$)' --lang python` under `llama-index/llama-index-core/`; `rg -n "class .*Error" anthropic-sdk/src/core/error.ts` | Read the stripe changelog entries + policy prose in `README.md`; read each llama-index shim's `__init__` end-to-end; read the anthropic error hierarchy to see what a typed rejection would extend | Decision table: mechanic → peer evidence path:line → consumer cost (silent type error / runtime throw / wire 4xx) → fit for the M2 DoD's "typed validation error, not a silent fallback" |
| Q7 | How is a **DROP of live tables** sequenced — expand/contract, `IF EXISTS` guards, a two-release window keeping the old table, a backup step — and what can "verified rollback" honestly mean when the DROP cannot be re-run? | techniques | `.claude/knowledge-base/references/pg-boss/`, `.claude/knowledge-base/references/nango/`, `.claude/knowledge-base/references/r2r/` | Read `pg-boss/src/migrationStore.ts` install/uninstall arrays; `rg -n "dropTableIfExists\|DROP TABLE" nango/packages/database/lib/migrations/`; `rg -n "DROP TABLE\|check_if_upgrade_needed\|COUNT" r2r/py/migrations/versions/` | Read each migration end-to-end incl. its `down`/`downgrade`; record whether the down path restores data, restores structure only, or is empty; note any idempotency guard | Decision table: sequencing pattern → peer path:line → what the down path actually restores → the honest definition of "verified" for an irreversible drop |
| Q8 | What makes a deletion **recoverable**, and what must a record that **supersedes** a still-recent decision contain? Does any peer create a new record pointing back, or amend in place? | techniques | `.claude/knowledge-base/references/composio/`, `.claude/knowledge-base/references/graphrag/`, `.claude/knowledge-base/references/lightrag/`, `.claude/knowledge-base/references/hipporag/` | `rg -ril "superseded\|supersedes\|Status: Superseded"` across all four (expected: empty — record the negative per D3); read `composio/.agents/skills/docs-decisions/references/decision-records.md` and `composio/docs/decisions/README.md`; `rg -n "Remove\|remove" graphrag/CHANGELOG.md`. **lightrag/hipporag (EC-2): both were measured to carry NO changelog and NO migration artifact of any kind** — lightrag has only `README.md`/`README-zh.md`/`README-ja.md`/`SECURITY.md`/`AGENTS.md`/`CLAUDE.md`, hipporag only `README.md`/`CONTRIBUTING.md`. Do NOT `find` for CHANGELOG. Run `rg -in "deprecat\|removed\|no longer" lightrag/README.md lightrag/docs/ hipporag/README.md` once; if empty, mark that arm BLOCKED with the verified reason | Read composio's template + its "Updating Existing Decisions" procedure fully; read graphrag's subsystem-removal entries; record the lightrag/hipporag result as a first-class negative | Three-part answer: (a) reversibility artifacts found (or the explicit negative, incl. that two GraphRAG-family peers keep no removal record at all); (b) supersession mechanic: new-record-with-backlink vs in-place amendment, with what the peer requires the update to contain; (c) **the discharge of the two unwritten proposals (EC-4)** — `0008-indice-de-grafo-derivado-best-effort` and `0011-criterio-de-kill-do-graphrag` exist only as audit suggestions (`.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`), never as files, so the honest discharge is an in-ADR declination, not a file deletion; and the superseding ADR must claim the next free number (`0009` — `0008` is taken by `0008-boot-refuses-without-postgres.md`) — plus the named MADR gap per D4 |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered |
| Dependencies | Q3 | Covered |
| Tools | Q4, Q5 | Covered |
| Techniques | Q6, Q7, Q8 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question budget: **8 total** (within 5-10); per-corner max 3 (techniques = 3), min 1 (dependencies = 1). Compliant with `cycle-discover.md` and `.claude/rules/discover-plan-golden-rule.md § 1.3` (budget ≤ 15).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before the peer read | D3 pre-flight negative sweep executed; the empty-result command recorded verbatim for every skipped project | Run the sweep; do not begin Fase B until the corpus-coverage statement exists |
| Before answering Qx | every `.claude/knowledge-base/references/{project}/{path}` declared in Qx's Fase A exists (`test -f`) | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | the blueprint section under Qx has ≥ 1 citation resolving under `.claude/knowledge-base/references/` | Re-iterate Qx (1 retry max) |
| Policy-vs-code pairing (D2) | every claim of the form "peer P's policy is X" is paired with a code citation showing X enforced, or explicitly labelled "documented but unverified in code" | Add the pairing or the label; never leave a bare policy claim |
| Blast-radius section (D5) | `## Measured blast radius` present, its citations are `packages/**:line`, and it states that these are repo-side and not reference citations | Add the section + the disclaimer before promising complete |
| Blast-radius completeness (D6/EC-3) | the section enumerates the two retrievers, `handlers/graph.ts` + both routes, and `graph-token-cap.ts`, each with a delete/retain/repoint verdict | Refuse the promise until all three are adjudicated |
| Reference-citation independence (EC-7) | each of the four corner sections carries ≥ 1 citation resolving under `.claude/knowledge-base/references/`, independently of the blast-radius section | Add the missing corner citation before promising complete |
| Question order (EC-5) | before starting Q1, Q6 is `done` and its mechanic table is non-empty | Defer Q1, advance to another question, return after Q6 closes |
| "Verified" claims (EC-6) | every peer claimed to *verify* a migration cites the specific line that asserts/raises on failure | Relabel the finding `aspirational — no enforcement` |
| Per-project time budget | project budget from D1 not exhausted | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance |
| Before promising complete | all 4 coverage corners have populated sections AND ≥ 1 ADR section AND the ADR-0006 tension (M8 was INCONCLUSIVE, not a contradiction) is addressed explicitly | Refuse the promise, continue iterating |

## Acceptance Criteria

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path (verified by `test -f`)
- [ ] At least one ADR section in the blueprint synthesizes decisions taken
- [ ] The blueprint states, for each of the 4 mechanics, whether peer practice supports or contradicts `ROADMAP-v9.md:203-217` as written
- [ ] The blueprint carries a `## Measured blast radius` section with repo-side `path:line` evidence (D5) and its non-reference disclaimer
- [ ] The blueprint carries a corpus-coverage statement distinguishing "the field does not do this" from "we did not look" (D3)
- [ ] The blueprint records the ADR-0006 / v8-M8 tension honestly: M8 returned `NORTH_STAR_INCONCLUSIVE` and named an answer-quality-at-scale eval as the v9 follow-up, so the reversal's basis is carrying-cost, not falsification
- [ ] Time budget respected per project (D1)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/v9-m2-graphrag-excision-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one project rule (`.claude/rules/testing.md` § 4.1 in D3, `.claude/rules/plan-confidence-golden-rule.md` in D2/D5, `.claude/rules/discover-plan-golden-rule.md` in D4) or Unbreakable Rule (Rule 3 in D1/D5, Rule 10 in D1)
- [ ] Discovery produced a DOCUMENT only — nothing under `packages/`, `.github/`, or any migration file was modified
