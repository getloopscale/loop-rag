# Discover Edge Case Review — v9-m2-graphrag-excision

Date: 2026-07-26
Discovery plan analyzed: `.claude/knowledge-base/discoveries/plans/v9-m2-graphrag-excision-plan.md` (v1.0)
Research questions analyzed: 8
Edge cases found: 9 (MUST FIX: 4, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: Q3's method needs git history; every reference clone is shallow (1 commit)
- **Affected question:** Q3 (deps)
- **Family:** Method
- **Scenario:** Q3's Fase A declares `git log -p --follow -- pyproject.toml | rg '^-.*<dep>'` to correlate a subsystem removal with the dependency leaving the manifest. Measured: `git -C graphrag rev-list --count HEAD` = **1**, `.git/shallow` present; same for `llama-index` and `openai-node` (all cloned with `--depth 1` per `/roadmap-init`'s shallow blob-filter clone policy). Every git-history query returns exactly one commit.
- **Impact:** Q3 is unanswerable as written and would exhaust its 3 retries and go BLOCKED — losing the entire Dependencies corner, which caps `/discover-confidence` at INVALID (a corner declared but empty is hard cap `empty_corner_deps`, `.claude/rules/discover-blueprint-golden-rule.md § 1.1`).
- **Suggested fix:** Replace Q3's Fase A with a **snapshot** method: `rg -n "Remove|Removed|drop" CHANGELOG.md` to name the removed subsystem, then `rg -n "<dep>" pyproject.toml package.json` at HEAD — a dependency still declared after its only consumer was removed is precisely the lingering-dep signal, and it is observable without history.

### EC-2: Q8's lightrag/hipporag arm targets files that do not exist
- **Affected question:** Q8 (techniques)
- **Family:** Reference path
- **Scenario:** Q8 declares `find lightrag hipporag -iname 'CHANGELOG*' -o -iname 'UPGRAD*'`. Measured: `lightrag` ships only `README.md`, `README-zh.md`, `README-ja.md`, `SECURITY.md`, `AGENTS.md`, `CLAUDE.md`; `hipporag` ships only `README.md`, `CONTRIBUTING.md`. **Neither has any CHANGELOG or UPGRADING artifact.** The arm returns empty by construction, not by retry exhaustion.
- **Impact:** a third of Q8's declared sources is dead on arrival; the halt-loop burns 3 retries discovering something already knowable at plan time, and the blueprint risks reading the emptiness as "these peers never removed anything" rather than "these peers keep no removal record at all".
- **Suggested fix:** Pre-record the negative in the plan per ADR D3 — state that lightrag/hipporag carry **no changelog or migration artifact of any kind**, redirect that 0.5h to a `rg -in "deprecat|removed|no longer" lightrag/README.md hipporag/README.md docs/`, and if that is also empty, mark the arm BLOCKED at plan time with the verified reason.

### EC-3: the plan's deletion set understates the surface — three live components sit outside the four named directories
- **Affected question:** Q6, Q7 (and the D5 blast-radius section)
- **Family:** Coverage
- **Scenario:** the plan (and `ROADMAP-v9.md:197-217`) frames the excision as four module directories. Measurement shows three further components that must be in the deletion set or the excision does not compile / does not run:
  1. `packages/core/src/domain/retrievers/graph-retriever.ts` (147 lines) and `global-retriever.ts` (163 lines) — the **actual** `graph` and `global` retrievers. They live outside the four dirs, are re-exported at `packages/core/src/domain/retrievers/index.ts:22-23`, and query the graph tables by raw SQL (`graph-retriever.ts:79,89,98`; `global-retriever.ts:77`). 310 LOC unaccounted for in the "~2700".
  2. `packages/api/src/server/handlers/graph.ts` (`graphRouteDefs:51`, `registerGraphRoutes:92`) — a **public, OpenAPI-registered, `rag:read`-scoped REST surface**: `GET /v1/collections/{id}/graph` and `GET /v1/collections/{id}/communities`. Mounted at `packages/api/src/server/app.ts:705-711` whenever a pool exists — i.e. in **every real deployment**.
  3. `packages/api/src/graph-token-cap.ts` — the fail-fast parser for the `LOOPKNOWLEDGE_GRAPH_*_TOKEN_CAP` flags, imported by `app.ts:70` and `worker.ts:846-850`.
- **Impact:** without these, `/to-plan` writes a deletion plan that leaves two registered HTTP routes pointing at dropped tables (500 on every call), a public OpenAPI document advertising them, and two orphan retriever modules that `/code-quality` will flag as `dead_code_unallowlisted_typescript` (hard cap, `FAIL_HARD`). The DoD's "nenhum símbolo órfão sobra" cannot be met.
- **Suggested fix:** extend the blueprint's `## Measured blast radius` section (ADR D5) to enumerate these three components explicitly, and add one line to the plan's Objective: the blueprint must state whether the `/v1/graph` + `/v1/collections/{id}/communities` endpoints are removed, or retained against a surviving store.

### EC-4: the M2 DoD instructs retiring two ADR drafts that were never written
- **Affected question:** Q8 (techniques)
- **Family:** Citation
- **Scenario:** `ROADMAP-v9.md:206` requires that `0008-indice-de-grafo-derivado-best-effort.md` and `0011-criterio-de-kill-do-graphrag.md` be "retirados explicitamente, não abandonados". Measured: `ls .claude/knowledge-base/adrs/` contains `0001,0003,0004,0005,0006,0007,0008-boot-refuses-without-postgres` — **neither named file exists**. They are *ADR suggestions* in the audit's proposal table (`.claude/knowledge-base/audits/2026-07-25-system-design.md:786,789`), never authored. Note also the number collision: `0008` is already taken by an unrelated accepted ADR.
- **Impact:** `/to-plan` writes tasks to delete non-existent files; the tasks pass vacuously, the DoD box gets ticked, and nothing was actually decided about the two open proposals. This is exactly the invisible-debt failure DEL-10 records.
- **Suggested fix:** Q8's answer shape must include: these are *unwritten proposals*, so the honest discharge is a one-line **declination** inside the superseding ADR ("proposals TRD-2 / TRD-15 are moot — the substrate they would govern is removed"), not a file deletion; and the superseding ADR must claim the next free number (`0009`), never `0011`.

## SHOULD TEST

### EC-5: Q6 → Q1 ordering dependency is unstated
- **Affected question:** Q1, Q6
- **Suggested halt-loop checkpoint:** Q1 asks how peers *test* a rejection mechanic that Q6 *identifies*. If Q1 runs first it has no mechanic to look for and will grep blindly. Add: "before starting Q1, assert Q6 is marked `done` and its mechanic table is non-empty; if not, defer Q1 and advance."

### EC-6: r2r's "verification" step is unenforced — reading it as a safety gate would be a false conclusion
- **Affected question:** Q7
- **Suggested halt-loop checkpoint:** `r2r/py/migrations/versions/d342e632358a_migrate_to_asyncpg.py:166-169` runs a row-count SELECT before the DROP but does **not** assert equality or raise on mismatch. Add: "for every peer claimed to 'verify' a migration, assert the blueprint cites the specific line that raises/asserts on failure; if there is none, label the finding `aspirational — no enforcement` rather than `verified`."

### EC-7: the D5 blast-radius section's `packages/**` citations could be miscounted by the confidence gate
- **Affected question:** cross-cutting (D5)
- **Suggested halt-loop checkpoint:** `check_reference_citations.py` validates paths under `.claude/knowledge-base/references/`; repo-side `packages/**:line` citations are a different class. Add: "before promising complete, assert the `## Measured blast radius` section carries its non-reference disclaimer verbatim, and that at least one `.claude/knowledge-base/references/` citation exists in every one of the four corner sections independently of it."

## DOCUMENT

### EC-8: Q8 is partial by construction — the corpus has no MADR supersession example
- **Accepted risk:** ADR D4 already declares this: zero hits for `superseded-by`/`supersedes:` across all 18 references; composio's convention explicitly amends in place instead (`.claude/knowledge-base/references/composio/.agents/skills/docs-decisions/references/decision-records.md:37`). Padding Q8 with a weak local proxy would be worse than naming the gap. The blueprint carries it as an Unresolved Question for `/to-plan`, which consults the MADR spec directly. Accepted.

### EC-9: peer policies are read at a single snapshot; no claim is made about their evolution
- **Accepted risk:** every reference is a 1-commit shallow clone (measured under EC-1). The blueprint can therefore say "at commit X, peer P's policy is Y" but never "peer P changed its policy over time". Every peer finding must be phrased as a snapshot claim. Re-cloning at depth to recover history costs more than the finding is worth for a removal-mechanics study (KISS, Unbreakable Rule 10). Accepted.

## Additional finding surfaced during boundary mapping (not an edge case of the plan — a correction to the milestone's premise)

`ROADMAP-v9.md:199` and `:97` assert the GraphRAG substrate "não executa em ambiente nenhum". That is true of the **retrieval strategies** but **false of the graph read surface**:

- `packages/api/src/server/app.ts:705-711` mounts `registerGraphRoutes` unconditionally when a pool exists.
- `packages/core/src/domain/graph-store/graph-store.ts:256-318` (`listGraph`) selects from `graph_entities` **with no `type` filter** — `WHERE e.workspace_id = $1 AND e.collection_id = $2` only.
- The always-on wiki link-graph feed (`wiki-link-stage.ts:67,87`, wired unconditionally at `worker.ts:882`) writes `type='wiki_page'` nodes and `description='wiki_link'` edges into those same tables.

Therefore `GET /v1/collections/{id}/graph` **returns real data in any deployment that uses the OKF wiki** — it is a live, data-bearing, publicly-documented endpoint, not dead code. The blueprint MUST record this, because it changes the deletion from "remove dead code" to "remove a live public endpoint or repoint it at a wiki-owned store", which is a different risk class and a different release note.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 | 0 |
| Q2 | 0 | 0 | 0 | 0 |
| Q3 | 1 | 1 | 0 | 0 |
| Q4 | 0 | 0 | 0 | 0 |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 2 | 1 (shared EC-3) | 1 (shared EC-5) | 0 |
| Q7 | 2 | 1 (shared EC-3) | 1 | 0 |
| Q8 | 2 | 2 | 0 | 1 |
| cross-cutting | 2 | 0 | 1 | 1 |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — 4 MUST FIX items (EC-1 method is unexecutable, EC-2 paths do not exist, EC-3 coverage understates the deletion set, EC-4 cites unwritten ADRs). Absorb into plan v1.1 before `/discover-execute`.
