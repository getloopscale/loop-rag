# Review: graphrag-v6-m0-llm-extractor

**Date:** 2026-07-12
**Reviewers (spawned agents):** 3 fresh-eyes (architecture/DIP/error-handling, cross-validation plan↔impl, test-quality/wiring) + 1 re-verification pass
**Findings:** cross-validation READY; architecture READY_TO_MERGE (2 LOW, 1 INFO); test-quality NEEDS_FIXES (2 HIGH, 2 MEDIUM, 2 LOW) — **all actionable findings resolved**
**Verdict:** READY_TO_MERGE (re-verification pass confirmed all HIGH/MEDIUM/LOW closed; no new findings ≥ LOW)

## Milestone

ROADMAP-v6 M0 — LLM graph extractor (walking skeleton). Plan
`.claude/knowledge-base/plans/graphrag-v6-m0-llm-extractor-plan.md` (SHIPPABLE 99.2), blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m0-llm-extractor-blueprint.md`. Commits
`73c28fe` (T0.1) → `6f2b6fb` (T1.1) → `858afde` (T2.1) → `d95ce69` (T3.1) → `20d77c0` (style) →
`24a6cec` (NUL hygiene) → `d919e9f` (review fixes).

## Cross-validation (plan ↔ implementation) — READY

All tasks T0.1–T3.1 + Coverage Matrix rows 1–10 implemented (file:line verified by the reviewer). All
four ADRs honored: ADR-M0-1 (LSP-safe async port), ADR-M0-2 (**no `graph_edges` migration** — edge
descriptions deferred to M2, confirmed), ADR-M0-3 (**exactly one `generate()` call**, no gleaning),
ADR-M0-4 (off by default, temperature 0). No scope creep (nothing from M1/M2/M3/M4 built). No unbacked
DoD claims.

## Architecture — READY_TO_MERGE

- **DIP/OCP/LSP: PASS.** The pipeline is blind to which extractor runs (no type-branching in domain
  code; the heuristic/LLM choice lives only in the composition root `worker.ts` + a purely observational
  metric gate). Port widening to `Extraction | Promise<Extraction>` is LSP-safe.
- **Error handling: PASS.** The try/catch is correctly narrow (wraps only render+generate; `parseExtraction`
  runs outside so a parser bug surfaces loudly). Honest best-effort (extraction is a derived index; the
  outer stage is best-effort by contract). **Fixed (LOW):** the adapter now re-throws `AbortError` so
  cancellation propagates.
- **SRP/Parsimony: PASS.** Pure module (prompt+parser) cleanly separated from the adapter (orchestration).
  No reinvention; stdlib only.
- **INFO (prompt injection):** chunk text is interpolated into the extraction prompt; blast radius is a
  tenant's own derived graph (self-poisoning, orphan-filter + temperature 0 limit it) — noted as a
  conscious trade-off, no mitigation work (YAGNI).
- **Deferred to M1 (documented):** an injected error hook / swallowed-chunk counter for per-chunk LLM
  failures — belongs with M1's metering/cost milestone.

## Test-quality / wiring — NEEDS_FIXES → RESOLVED

Wiring triad exemplary: (a) production caller in `worker.ts`, (b) genuine real-PG+real-OpenAI integration
test, (c) `graph_extraction_llm_entities/_edges` metric emitted AND asserted (production-matching name).
The reviewer required fixes, all now shipped in `d919e9f`:

| Sev | Finding | Resolution |
|---|---|---|
| HIGH | plan-promised `test_flag_off_is_heuristic_byte_identical` missing | Added (integration, PG-gated) — proves the heuristic path unchanged after the async widening |
| HIGH | relationship-underfield (`<5` fields) fail-soft branch untested | `test_parse_extraction_drops_underfield_relationship` |
| MEDIUM | duplicate-entity dedup + mentionCount untested | `test_llm_extractor_dedupes_entity_across_records` |
| MEDIUM | self-edge drop untested | `test_llm_extractor_drops_self_edge` |
| LOW | empty-normalized entity skip untested | `test_llm_extractor_skips_empty_normalized_entity` |
| LOW | weight clamp/round untested | `test_llm_extractor_clamps_edge_weight_to_positive_integer` |
| INFO | stale milestone header provenance | M0 note added to `extract-stage.ts` header |

## Evidence (100% functional)

- Unit: parser 5/5, adapter 9/9, stage 8/8 (2 new + 6 heuristic unchanged), executor 5/5.
- **Integration over REAL Postgres + REAL OpenAI: 3/3** — typed entities land (≥2 with `type <> 'entity'`
  + an edge), LLM-failure fail-soft, flag-off heuristic parity. (`10.5s`)
- Core full unit suite: 1015 pass, 0 fail. Typecheck + lint clean.
- Bonus hygiene: a pre-existing raw NUL byte in `graph-extractor.ts` (made the file register as binary
  in git) was replaced with the `\x00` escape (byte-identical runtime).

## Known non-blocking

- `packages/api/dogfood/runner.test.ts` — 3 pre-existing failures (harness flake #105), reproduced at
  `c537fcc` BEFORE any M0 code; unrelated to M0 (dogfood-runner orchestration, not extraction). Out of
  scope for M0.

## Handoff decision

**READY_TO_MERGE.** All actionable review findings (2 HIGH, 2 MEDIUM, 2 LOW + 1 architecture LOW)
resolved and re-verified. Wiring triad complete, real-boundary evidence green, ADRs honored, no scope
creep. M0 DoD satisfied with 100% functional evidence.
