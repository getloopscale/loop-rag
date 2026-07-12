# Review: graphrag-v6-m3-real-corpus

**Date:** 2026-07-12
**Reviewers (spawned agents):** 2 fresh-eyes (cross-validation/honesty `a4c85362e1c531f46`, test-quality/wiring `a966acc089ad493cb`) + re-verification round
**Findings:** cross-validation READY_TO_MERGE (1 MEDIUM); test-quality NEEDS_FIXES (1 HIGH + 1 MEDIUM) — **all actionable findings resolved + re-verified**
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v6 M3 — real eval corpus + gold global-sensemaking questions. Plan
`.claude/knowledge-base/plans/graphrag-v6-m3-real-corpus-plan.md` (SHIPPABLE 100.0), blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m3-real-corpus-blueprint.md`. Commits
`e863300` (discover) → `427267b` (plan) → `8651051` (T0.1 real corpus + gold) → `21447a6` (T1.1 s018
scenario + runner LLM extractor + substrate proof) → `f48a037`/`8bcd320` (substrate proof bounded +
deterministic) → `af96143` (review fixes: `isEnvFlagTrue` + honest CHANGELOG) → `0b29787` (review fix:
selected-extractor log to real sink).

## What shipped

- **Real, entity-rich, license-clean corpus** (`packages/core/eval/datasets/graphrag-v6-real-corpus.json`)
  — 8 documents of factual prose about recurring computing-history entities (Turing, von Neumann, ENIAC,
  EDVAC, Bletchley Park, Manchester Baby, Hopper, Shannon, IBM) with heavy cross-document entity recurrence
  (the property the degenerate v5 stage-1 single-sentence corpus lacked → the M2 NO-GO).
- **Stratified gold dataset** (`graphrag-v6-real.json`) — `{k:5, corpus, cases}` with 3 `global_sensemaking`
  + 2 `local_fact` + 2 `multi_hop` cases; gold matched on `document_id`.
- **Documented README** (`graphrag-v6-real-README.md`) — provenance: real entities, license-clean,
  representative, **NOT rigged** (a NO-GO stays a valid honest outcome, Rule 3).
- **s018 dogfood scenario** (`packages/api/dogfood/scenarios/s018-real-global-sensemaking/`) — real corpus
  across HTTP/SDK/MCP; provably-non-fallback GQSR (reuses the v5 M3 `metadata.community_id` signal).
- **Runner LLM-extractor wiring** — the dogfood runner selects the LLM extractor (+ cache + gleaning,
  mirror of `worker.ts`) under `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM` (`1` or `true`).

## Cross-validation — clean

Every task T0.1–T1.1 + Coverage Matrix rows implemented (file:line verified). Corpus independently
confirmed real + not rigged (real named entities, organic recurrence, no cherry-picked gold to force a
GO). Substrate proof confirmed **non-circular**: a deterministic stub returns the genuine entities the two
real documents describe (the LLM-extraction half is proven live over real OpenAI in M0), feeding the
**real, unrigged Louvain** over real Postgres — the community formation is what the test genuinely proves.

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| HIGH (tests) | docs say `LOOPKNOWLEDGE_GRAPH_EXTRACTION_LLM=1` but `worker.ts`/`runner.ts` checked `=== 'true'` → s018 silently measures the HEURISTIC extractor | `af96143` — shared `isEnvFlagTrue` helper (accepts `'1'` or `'true'`); both call-sites route through it (DRY); grep-confirmed no stale `=== 'true'` on this flag remains |
| MEDIUM (tests) | the runner LLM branch (mirror of `worker.ts`) had no unit test | `af96143` — `describe('isEnvFlagTrue')` unit test (accepts `1`/`true`; rejects unset/``/`false`/`0`/`yes`/`TRUE`/`on`), 8/8 pass; one test covers both branches via the shared helper |
| MEDIUM (cross-val) | CHANGELOG M3 line overclaimed evidence — implied real-OpenAI communities + `community_id` report returns proven end-to-end (Rule 3) | `af96143` — rewritten honestly: community formation proven via deterministic (unrigged) Louvain substrate test; LLM extraction proven live over real OpenAI **separately in M0**; full real-OpenAI GQSR **deferred to s018/M4** |
| INFO (tests) | added `workerLogger.info` selected-extractor line is a no-op (silenced sink) → observability half cosmetic | `0b29787` — routed to `console.error` (stderr), the runner's real diagnostic sink; selection now genuinely observable |

## Re-verification (independent, not on the coordinator's word)

Both agents re-read the actual code at `af96143`/`0b29787`:

- **`a966acc089ad493cb` (test-quality):** H1 + M1 CLOSED; `isEnvFlagTrue` correct and narrow;
  both call-sites route through it; no stale flag check; helper test 8/8; typecheck exit 0. **READY_TO_MERGE.**
- **`a4c85362e1c531f46` (cross-validation/honesty):** CHANGELOG overclaim CLOSED (all 3 conflations fixed);
  H1 independently confirmed fixed; corpus genuinely real + not rigged; substrate proof non-circular with M0
  backing the live-extraction half; api suite 1343 passed. **READY_TO_MERGE.**

## Evidence (100% functional)

- Unit: `graph-token-cap.test.ts` 8/8 (incl. 3 `isEnvFlagTrue` cases).
- Shape: `graphrag-v6-real.test.ts` 3/3 (global_sensemaking gold present + non-empty + resolves to real
  docs; entity-rich recurring-token proxy; README provenance).
- Integration (real Postgres): `real-corpus-substrate.integration.test.ts` 1/1 in 753ms — real corpus's
  entity graph **forms a community via deterministic unrigged Louvain** (≥3 typed entities + ≥1 community).
- api suite: 1343 passed (137 files); typecheck exit 0; lint 0 errors.

## Residual (non-blocking, M4-gate concerns — not M3)

- `v6-gs-1` gold is arguably under-inclusive (omits Hopper/Shannon/IBM) — an M4 gate-tuning concern.
- Entity-rich shape-test proxy is loose (catches "The"/"University" noise, dominated by real entities).
- s018's ~120s/call real-OpenAI deadline is a WARN-only instrument risk (correctly out of the hard gate).

None affect M3's shipped behavior. The full real-OpenAI end-to-end (extraction → reports →
`strategy:'global'` GQSR over the whole corpus) is M4's gate driver + s018 in the throughput-provisioned
harness.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, zero open HIGH. Delivered on `develop` (main-merge/tag is the Rule-4
human-gated step). Next: **M4 — reopen the global-sensemaking gate (GO/NO-GO) with the LLM extractor.**

## Spawned agents (audit trail)

- Re-verification via `SendMessage` to `a4c85362e1c531f46` (cross-validation/honesty) and
  `a966acc089ad493cb` (test-quality/wiring) — both resumed with the fix commit and re-confirmed.
