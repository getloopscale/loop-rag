# s004-answer-with-citations — Expected outcomes (PLACEHOLDER)

Full-RAG answer endpoint exercised against a real corpus + real OpenAI
LLM provider (the dogfood-level proof that the slice ships against
real infrastructure, not just stub LLMs). Validates `POST /v1/answers`
ahead of multi-turn conversations (R4.1.x backlog) and webhooks
(R4.1.6).

**Status:** placeholder slot per `packages/api/ROADMAP.md` gates-table
convention. `scenario.ts` ships in follow-up slice
`r4-api-dogfood-answer-with-citations` once (a) the gold-corpus
fixture from `s003-vector-retrieval-top1` materializes (shared
dependency), and (b) the per-run USD budget for OpenAI Chat
Completions is agreed at the project level.

## Why this slot exists now

R4.1.5 absorbed the Goal SMART at the integration-test level
(`packages/api/tests/integration/answers-pg.integration.test.ts`):
5 chunks seeded via `pipeline.ingest` + stub LlmProvider injecting
top-1 `[shortId]` marker → `body.answer` non-empty AND
`body.citations.length >= 1` AND
`body.citations[0].chunk_id === body.retrieved_chunks[0].id`. That
gate is deterministic (stub LLM + EC-1 prompt-format pin) and proves
the HTTP→handler→pipeline.answer→stub-LLM→citation-extraction wiring
works end-to-end against real pgvector.

The dogfood gate is one level higher: it requires a real OpenAI Chat
Completions call (with a marker-aware prompt template), a non-trivial
corpus (≥ 20 chunks from at least 3 distinct documents), and
measurable `latency_p95 < 1000ms` (slower than retrievals because
LLM round-trip dominates). Because that scenario costs USD per run
and depends on `s003-vector-retrieval-top1` shipping the gold corpus
first, it is **deferred but slot-reserved** to keep the evolutive
scenario catalog complete (per
`.claude/rules/cycle-dogfood-run.md § Pre-conditions`).

## Sub-cases (planned — NOT YET SHIPPED)

| # | Name                                     | What it will prove                                                                                                  |
|---|------------------------------------------|---------------------------------------------------------------------------------------------------------------------|
| 1 | `answer_completed_with_citations`        | POST `/v1/answers` against gold corpus → 200 + `body.status === 'completed'` + `body.answer.length > 0` + `body.citations.length >= 1` |
| 2 | `citations_resolve_to_real_chunks`       | Each `body.citations[i].chunk_id` exists in the gold-corpus chunk IDs (no hallucinated citations)                  |
| 3 | `latency_p95_under_1000ms`               | 20 sequential answer requests; p95 latency < 1000ms with real OpenAI gpt-4o-mini                                   |
| 4 | `empty_corpus_returns_empty_citations`   | POST `/v1/answers` against empty collection → 200 + `body.citations === []` + non-empty `body.answer` (LLM emits no markers; R1.5 EC-4 absorbed) |
| 5 | `concurrent_promise_all_5`               | `Promise.all(5)` on same collection → 5× 200 with consistent shape; no rate-limit cascading failures               |
| 6 | `llm_unavailable_returns_503`            | Invalid `OPENAI_API_KEY` → 503 `llm_unavailable` + `Retry-After: 5` (D3 error mapping live-exercised)              |

## Verdict matrix (planned)

- All 6 PASS → `outcome: pass`
- Sub-case 3 fails (p95 ≥ 1000ms) → `outcome: partial` (latency drift,
  not contract break; tracked in cost-vs-latency follow-up)
- Sub-cases 1, 2, 4, 5, or 6 fail → `outcome: fail`
- Real-OpenAI 429 sustained beyond retry budget → `outcome: skipped`
  + `reason: rate_limit` (operator-fixable; not slice defect)

## How to run (once shipped)

```bash
# Per cycle-dogfood-run.md (WARN-but-continue gate; never blocks merge)
OPENAI_API_KEY=sk-... \
LOOPKNOWLEDGE_PG_URI=postgresql://therag:therag@localhost:5433/therag \
DOGFOOD_USD_CAP=0.50 \
pnpm --filter looprag-api dogfood-run --scenario s004-answer-with-citations
```

## Deferred dependencies

This scenario CANNOT ship until:
1. `s003-vector-retrieval-top1` ships the gold-corpus fixture (shared
   prerequisite — both scenarios need the same corpus).
2. A project-level `DOGFOOD_USD_CAP` policy is agreed (per-run cost
   budget; without it, the scenario could burn unbounded credits if
   the LLM gets stuck in a long-output loop).
3. The marker-aware prompt template is locked at the lib level
   (currently `pipeline.answer` injects `[shortId]` markers per R1.5
   ADR D3; a future prompt-template hardening pass may reshape this).

When all 3 pre-conditions are met, the scenario ships in follow-up
slice `r4-api-dogfood-answer-with-citations` per the evolutive
scenario catalog convention.

## Cross-references

- Integration-level Goal SMART evidence:
  `packages/api/tests/integration/answers-pg.integration.test.ts`
- Sibling placeholder:
  `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/expected.md`
- Cycle SoT:
  `.claude/rules/cycle-dogfood-run.md`
- Slice plan:
  `.claude/knowledge-base/plans/r4-api-answers-plan.md`
