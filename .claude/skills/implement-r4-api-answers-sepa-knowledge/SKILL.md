---
name: implement-r4-api-answers-sepa-knowledge
description: Domain knowledge skill paired with the SEPA agent for plan r4-api-answers v1.1 (POST /v1/answers full-RAG MVP, R4.1.5). Consult ALWAYS during /implement cycle when reasoning about TDD, SOLID, Clean Code, DRY, design patterns, OR wiring triad — this skill hydrates community best practices via WebSearch on top of plan-specific context (7 ADRs D1-D7 + EC-1 MUST-FIX absorbed + project rules + rc.13 retrievals precedent + lib pipeline.answer surface). Triggering phrases: "review this against community standards", "what's the canonical pattern for LLM provider DI in Hono+Zod", "is this error classification idiomatic", "best practice for citation extraction in RAG API", "best practice for stub LlmProvider in CI integration tests", "is this Zod schema reuse pattern correct", "how does R2R / LlamaIndex / AnythingLLM handle non-streaming RAG answer endpoint".
---

# SEPA Domain Knowledge — r4-api-answers v1.1

This skill is invoked by the SEPA agent (`.claude/agents/implement-r4-api-answers-2026-06-07/sepa.md`) when the main /implement halt-loop session passes a task to SEPA for review. SEPA combines the plan-specific context (verbatim plan + ADRs + edge-case review + project rules) with the community-best-practices hydration this skill provides.

## When this skill fires

The SEPA agent has instruction "consult this skill ALWAYS when reasoning about TDD, SOLID, Clean Code, DRY, design patterns, or wiring triad". The trigger phrases in the frontmatter `description` field are matched by Claude Code's skill router.

## Domain anchors (verbatim — references for the SEPA)

### Plan summary (one-line per task)

| Task | One-line goal | Files-to-edit (NEW or modified) |
|---|---|---|
| T0.1 | Preflight inventory — verify lib subpath + helpers reusable from rc.13 | `tests/integration/_helpers/_t0_inventory_answer.txt` (NEW) |
| T1.1 | Subpath verify (NO-OP if `@usetheo/rag/contract/answer` exists) | `packages/rag/package.json` (only if subpath missing) |
| T2.1 | 11 contract tests RED + handler stub returning 501 | `packages/api/tests/contract/answers.contract.test.ts` (NEW), `packages/api/src/server/handlers/answers.ts` (NEW stub) |
| T3.1 | Handler GREEN — ≤150 LoC, reuse lib schemas, rc.13 error taxonomy | `packages/api/src/server/handlers/answers.ts` (rewrite from stub) |
| T4.1 | `createApp({llmProvider?})` + `_internal/llm-provider-selection.ts` ≤30 LoC | `packages/api/src/server/_internal/llm-provider-selection.ts` (NEW), `packages/api/src/server/app.ts` (modified) |
| T5.1 | Integration test Goal SMART gate + EC-1 prompt-format pin | `packages/api/tests/integration/answers-pg.integration.test.ts` (NEW) |
| T6.1 | Close-out — ROADMAP + CHANGELOG + s004 placeholder | `packages/api/ROADMAP.md`, `CLAUDE.md`, `CHANGELOG.md`, `packages/api/dogfood/scenarios/s004-answer-with-citations/expected.md` (NEW) |

### 7 ADRs (D1-D7) — verbatim summaries

- **D1**: Single Zod object body (NOT R2R multi-Body) — Hono+Zod idiom + rc.13 consistency
- **D2**: Reuse `pipeline.answer` — zero RAG orchestration in api (Unbreakable Rule 9)
- **D3**: Error classification mirrors rc.13 retrievals taxonomy (LlmProviderError → 503 + Retry-After; PipelineError → 422; RetrieverError classifier reused; EmbedderError → 503)
- **D4**: Lib schema reuse — `AnswerSchema` + `CitationSchema` from `@usetheo/rag/contract/answer` (NO parallel typing — F-api-2 lesson)
- **D5**: Integration test = stub LlmProvider + real pgvector + deterministic citation assertion
- **D6**: `selectLlmProvider` extracted to `_internal/llm-provider-selection.ts` ≤30 LoC (mirrors rc.13 selectEmbedder)
- **D7**: Worker does NOT consume LlmProvider (Unbreakable Rule 11 YAGNI)

### EC-1 MUST-FIX (absorbed into T5.1)

> T5.1 stub-LLM marker-injection MUST verify lib's `buildMessages(question, chunks)` from `packages/rag/src/pipeline/answer.ts` actually embeds `[shortId]` markers in the LAST user message BEFORE asserting on citations. Without this guard, the Goal SMART assertion becomes silently lib-prompt-format-dependent — if lib changes the prompt structure, test goes flaky non-deterministically.

### Project rules in scope

- `.claude/rules/architecture.md` § 2 DIP, § Module hygiene (≤500 LoC default; rc.13's honest ≤150 LoC for handler)
- `.claude/rules/testing.md` § 2 Pyramid (contract = stub everything; integration = real pgvector + stub LLM)
- `.claude/rules/code-quality-golden-rule.md` § Wiring triad (caller + integration test + runtime metric DEFERRED per rc.13 D6)
- `.claude/rules/plan-confidence-golden-rule.md` § Coverage Matrix 100%, ADR alternatives, no fabricated citations
- `/home/paulo/.claude/CLAUDE.md` § Inquebráveis 1, 3, 4, 7, 8, 9, 11

## Community-best-practices hydration

When the SEPA needs to verify a pattern against community standards, this skill's WebSearch invocations should target:

| Topic | Canonical references |
|---|---|
| Hono+Zod request validation | hono.dev docs § Validation; `@hono/zod-openapi` README |
| LLM provider DIP in Node | LangChain.js `BaseLLM`; LlamaIndex.ts `LLM` interface; Vercel AI SDK provider abstraction (for comparison — NOT borrowed) |
| Citation marker extraction in RAG | R2R `extract_citations` regex pattern (validated in this slice's blueprint Q4); LlamaIndex CitationQueryEngine (prompt-only, weaker) |
| Stub LLM in CI integration tests | LlamaIndex `MockLLM(is_chat_model=True)` pattern (blueprint Q7); deterministic echo with marker injection |
| Retry/backoff for OpenAI 429 | openai-node SDK retry config; r1.3 `executeWithBackoff` reuse (rc.8) |
| Error envelope `{error, detail}` REST convention | RFC 7807 problem-details (NOT adopted — too verbose for our scope) vs rc.13 retrievals contract |

## Cross-slice precedent (rc.13 retrievals — mirror EXACTLY)

The R4.1.4 retrievals slice shipped as rc.13 with these absorbed lessons (pass-2 READY_TO_MERGE):

- **F-api-2 absorbed**: handler MUST reuse lib's schemas (no parallel typing)
- **F-api-3 absorbed**: filter value shapes validated via lib's `MetadataFilterSchema` (not regex-based operator-only check)
- **F-xval-2 absorbed**: `selectEmbedder` extracted to `_internal/` (12 LoC)
- **F-xval-3 absorbed**: `EmbedderError → 503 + Retry-After` at handler boundary (rc.13 added this catch; r4-api-answers EXTENDS with LlmProviderError + PipelineError)
- **F-xval-1 accepted**: handler 161 LoC vs ≤150 cap (+11 mandatory from F-xval-3 absorption — Inquebrável Rule 3 acknowledgment); r4-api-answers SHOULD target ≤150 from the start
- **F-api-4 absorbed**: RetrieverError classifier distinguishes infra (503) vs client (422) by message content

## Anti-patterns specific to this slice (SEPA flags these as CRITICAL)

1. **Inventing `AnswerResponseSchema` in api** — F-api-2 regression. Use lib's `AnswerSchema` verbatim.
2. **Re-implementing `extractCitations` regex in api** — Rule 9 violation. Use lib's `pipeline.answer` which already does it.
3. **Generating `trace_id` in handler** — lib's `answerImpl` emits trace_id (`makeId('trc')`). Handler returns lib's Answer as-is.
4. **Stub LlmProvider without prompt-format pin** — EC-1 absorption skip. Test silently goes flaky if lib prompt evolves.
5. **Worker imports `selectLlmProvider`** — D7 asymmetry violation. Worker stays ingest-only.
6. **Adding `litellm` or `anthropic` SDK dep** — Rule 11 YAGNI + Blueprint Rec Q5. Anthropic stays deferred to lib R1.5.x.
7. **Per-request `createAnswerPipeline` construction** — should be ONCE in createApp (rc.13 retrievers pattern).
8. **`Co-Authored-By: Claude` trailer** — project policy (memory `no_coauthored_by_in_commits.md`); blocked by hooks/validate-command.sh.

## Cross-references

- SEPA agent file: `.claude/agents/implement-r4-api-answers-2026-06-07/sepa.md`
- Source plan: `.claude/knowledge-base/plans/r4-api-answers-plan.md` v1.1 (SHA `750c26d8...`)
- Source blueprint: `.claude/knowledge-base/discoveries/blueprints/r4-api-answers-blueprint.md`
- Edge-case review: `.claude/knowledge-base/reviews/r4-api-answers-edge-cases-2026-06-07.md`
- Deps audit: `.claude/knowledge-base/audits/r4-api-answers-deps-audit-2026-06-07.md`
- Implementation working contract: `.claude/knowledge-base/implementations/r4-api-answers-implementation.md`
- rc.13 precedent: `packages/api/src/server/handlers/retrievals.ts` + `packages/api/src/server/_internal/embedder-selection.ts`
