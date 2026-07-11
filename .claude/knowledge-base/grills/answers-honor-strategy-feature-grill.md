---
slug: answers-honor-strategy
date: 2026-07-11
generated_by: roadmap-feature
new_milestone_id: M23
questions_answered: 4
unresolved_dims: []
out_of_scope_overlap_false_positive: none
status: completed
---

# Feature grill: answers-honor-strategy (M23)

### Q1/4: What & why now

**Question:** What is this feature and why is it being added NOW (what changed)?

**Recommended:** Expose the `strategy` field (`vector` | `keyword` | `hybrid` | `graph`) on `POST /v1/answers` AND `POST /v1/answers/stream` so the answer/ask path honors the caller-selected retriever — mirroring what M22 delivered on `/v1/retrievals`. **Why now:** the M22 review (2026-07-11) proved that the answer path honors **no** strategy for **any** strategy — `AnswerRequestSchema` has no `strategy` field at all; the retriever selection is hardwired. The gap was filed as **#100**. M22 closed the retrieval surface but left the answer surface partial (the same "built-but-partial-surface" class M21/M22 closed). Exposing `strategy` here closes the GraphRAG (and vector/keyword/hybrid) surface end-to-end on the ask path.

**User answer:** Confirmed. Scope = **both** `/v1/answers` and `/v1/answers/stream` (SSE) — chosen via AskUserQuestion to avoid a second partial-surface gap (analogous to M22 doing both retrieval reads).

### Q2/4: Dependencies

**Question:** Which existing milestone(s) must be `[x]` before this feature can start?

**Recommended:** M22 (delivered the strategy dispatcher + `graphWithVectorFallback` at the composition root, which the answer path reuses verbatim).

**User answer:** "M22 + outras". Resolved to **M0 + M22**: M0 shipped the `/v1/answers` + `/v1/answers/stream` endpoints and the `pipeline.answer` / `answerStream` functions that the strategy must thread through; M22 shipped the strategy dispatch (`createDispatchingRetriever` + `graphWithVectorFallback`) that the answer path selects from. Both are `[x]` — this is pure surface-wiring of shipped components.

### Q3/4: Definition of Done

**Question:** What is the verifiable Definition of Done (3-5 bullets)?

**Recommended / User answer:**

- `strategy` field added to `AnswerRequestSchema` (+ the streaming request schema) with the same `z.enum(['vector','keyword','hybrid','graph'])` as retrievals; default preserves today's behavior; `/v1/answers` and `/v1/answers/stream` accept `strategy` (no 422) — asserted by request-schema + OpenAPI-drift tests.
- `pipeline.answer` / `answerStream` select the retriever via the same M22 dispatcher (`graphWithVectorFallback` for `graph`); fail-closed-to-vector on empty graph store / traversal error — and for the streaming path the strategy is resolved and the fallback happens **before** the first SSE token, so a fallback never corrupts the stream (asserted by a streaming test).
- Multi-surface parity: SDK `AnswerParams` / `answers.create` + MCP `ask` tool expose `strategy`; a parity test asserts the answer-path strategy enum == retrieval-path strategy enum.
- Proven end-to-end via dogfood: a scenario drives `strategy: 'graph'` through the ask path over a seeded corpus via HTTP + `ctx.sdk` + `ctx.mcp`, asserting a graph-strategy answer is produced; `pnpm --filter @usetheo/rag-api dogfood-run` → `DOGFOOD_PASS`.
- `pnpm -r test` + `typecheck` + `lint` green; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}; per-verb scopes + fail-closed preserved; secrets never logged; CHANGELOG updated; `/review` = READY_TO_MERGE.

### Q4/4: Top 2 new risks

**Question:** What are the top 2 NEW risks this feature introduces?

**User answer:**

1. **Streaming fallback corrupting the token stream** — for `/v1/answers/stream`, strategy resolution + `graphWithVectorFallback` (empty graph store / traversal error → vector) MUST complete before the first SSE token is emitted; a mid-stream fallback would produce a broken/duplicated stream. Mitigated by resolving the retriever eagerly (before generation starts) and a streaming test asserting a clean stream under the fallback path.
2. **New partial-surface gap (parity drift)** — exposing `strategy` on the non-streaming path but not the SDK/MCP `ask` tool (or vice-versa) would repeat the exact gap this milestone closes. Mitigated by a parity test asserting the answer-path strategy enum matches the retrieval-path enum across HTTP + SDK + MCP, plus the dogfood proof driving all three surfaces.
