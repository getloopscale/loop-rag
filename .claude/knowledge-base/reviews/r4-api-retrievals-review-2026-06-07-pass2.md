# Review: r4-api-retrievals-2026-06-07-pass2

**Date:** 2026-06-07
**Verdict:** READY_TO_MERGE
**Reviewers (spawned agents):** 7 (architecture, review-r4-api-retrievals-cross-validation-pass2, review-r4-api-retrievals-domain-api-design (pass-2), review-r4-api-retrievals-domain-data-pipeline, review-r4-api-retrievals-domain-database, tests, review-r4-api-retrievals-wiring)
**Total findings:** 35

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 1 |
| LOW | 9 |
| INFO | 25 |

## MEDIUM findings (1)

### F-dom-dp-2-RESOLVED: RESOLVED. The 5-doc seed loop now wraps the (INSERT + pipeline.ingest) pair per
iteration in try/catch and re-throws `new Error(...)` with: failed index (`i/N-1`),
doc_id, first 40 chars of seed text (JSON-stringified for whitespace safety),
original error message, AND `cause: err` so the stack trace chains. DX defect
fully neutralized; inline comment explains why partial state is safe (beforeEach
TRUNCATE) and why we still surface index for debug speed.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 74-101
- **Plan reference:** EC-9 (pipeline.ingest sync) + Unbreakable Rule 8 (Fail-Fast)
- **Domain anchor:** CLAUDE.md § 8 — Falhe Claro
- **Evidence:**

  ```ts
  // seed-corpus.ts:93-101
  } catch (err) {
    throw new Error(
      `seed-corpus partial failure at index ${i}/${SEED_TEXTS.length - 1} ` +
        `(doc_id=${doc_id}, text=${JSON.stringify(text.slice(0, 40))}...): ${
          err instanceof Error ? err.message : String(err)
        }`,
      { cause: err },
    );
  }
  ```

- **Recommended action:** None — surface diagnostic complete.


## LOW findings (9)

### F-api-7: Content-Type header is NOT enforced before `c.req.json()`. A POST
with `text/plain` body that happens to be valid JSON is accepted.
UNCHANGED from pass-1 — out of scope for this fix-iteration (LOW
severity, peer handlers also lack enforcement). Tracking only.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 160

### F-api-8: trace_id is generated fresh per call as `trc_${createId()}` — NOT
stable across retries and NOT propagated from incoming x-trace-id /
x-request-id headers. Lib's contract says "TheoRag-specific (PRD
§18.3 observability)" — observability typically expects propagation
so a client retry surfaces the same trace_id. Format documented in
handler header comment (line 25) but the no-propagation contract
is NOT stated. Compare with documents.ts which has no observability
surface — retrievals is the first with `trace_id`, so the convention
is being SET here.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 227
- **Plan reference:** RetrievalResponseSchema (PRD §18.3 observability)
- **Domain anchor:** lib's retrieval-response.ts:6 trace_id intent
- **Recommended action:** Either (a) document explicitly in handler header that trace_id is
per-call (not request-correlated) and intentionally so for MVP, OR
(b) read `c.req.header('x-trace-id')` first and only mint a new one
when absent. Defer the decision to an ADR if backlog allows; flag
not blocking — LOW severity.


### F-api-9: Retry-After value is hardcoded to `'5'` seconds with no rationale.
RFC 7231 § 7.1.3 allows either delta-seconds or HTTP-date; 5s is
defensible for embedder rate-limits (OpenAI 429 backoff is typically
seconds) but the choice is arbitrary in the absence of jitter/
backoff schedule. Peer handlers (documents.ts:131 queue_unavailable)
return 503 with NO Retry-After — inconsistent surface.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 238, 247
- **Recommended action:** Either backfill Retry-After: 5 on documents.ts `queue_unavailable`
for consistency, or document inline why retrievals.ts uses 5s
(e.g., "matches OpenAI minimum backoff hint"). Not blocking — LOW.


### F-dom-dp-1-RESOLVED: RESOLVED. Handler now imports `MetadataFilterSchema` + `RetrievalStrategySchema`
from `@usetheo/rag/contract/retrieval` (lines 38-41) and composes them as building
blocks inside `RetrievalRequestSchema` (lines 79-87). Filter value-shape validation
is now delegated to the lib (closes pass-1 drift concern: any future lib change to
value-operator shapes propagates automatically). Remaining divergences are
INTENTIONAL and documented inline: `top_k.max(50)` (ADR D2 HTTP cap), `collection_id`
REQUIRED `.min(1)` (EC-4), `query.max(8192)` (DoS cap mirroring lib). `.strict()`
added → strict-key rejection. The 7-op allow-list is a HTTP-layer narrowing on top
of lib's 10-op surface, not a re-implementation.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 79-87
- **Plan reference:** ADR D2 (top_k cap=50; lib allows 100) + lib MetadataFilterSchema + RetrievalStrategySchema
- **Domain anchor:** packages/rag/src/contract/retrieval
- **Evidence:**

  ```ts
  // retrievals.ts:38-41
  import { MetadataFilterSchema, RetrievalStrategySchema } from '@usetheo/rag/contract/retrieval';
  // retrievals.ts:79-87
  const RetrievalRequestSchema = z.object({
    query: z.string().max(8192),
    strategy: RetrievalStrategySchema.default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),
    filter: MetadataFilterSchema.optional(),
    collection_id: z.string().min(1),
  }).strict();
  ```

- **Recommended action:** None — fix complete and minimal.

### F-dom-dp-3: UNCHANGED by design. `buildRetrieveSql` still JOINs `embeddings e` without
`provider`/`model` predicates. Pass-1 marked this LATENT for R2.1 (heterogeneous
embedder corpus) — outside slice scope. F-dom-dp-4's selectEmbedder unification
reinforces the single-embedder-per-deploy invariant that today makes this safe,
but the SQL surface itself still permits cross-vector-space mixing if that
invariant is ever relaxed. Keep tracking for R2.1.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/rag/src/retrievers/_internal/build-retrieve-sql.ts` line 50-52
- **Plan reference:** R0.2 schema (UNIQUE (chunk_id, provider, model))
- **Domain anchor:** insert-chunks-embeddings.ts § ON CONFLICT (chunk_id, provider, model)
- **Evidence:**

  ```ts
  // build-retrieve-sql.ts:50-52
  FROM embeddings e
    JOIN chunks c ON c.id = e.chunk_id
    JOIN documents d ON d.id = c.document_id
  ```

- **Recommended action:** Defer to R2.1. When the second embedder ships (Cohere reranker / local model)
ADD `AND e.provider = $X AND e.model = $Y` to `composeWhere` and thread the
selected (provider, model) into ParamBuilder. Out of slice scope.


### F-dom-db-2: UNCHANGED. Verified Zod `MetadataFilterSchema` does NOT reject
`{$and: []}` / `{$or: []}` at parse (metadata-filter.ts:74
`z.array(RawMetadataFilterSchema)` allows empty arrays;
`superRefine` checks only depth + key validity). So composeLogical's
empty-WHERE behavior remains the active semantic — still produces
match-all silently for `{$and: []}` (Mongo-correct) AND for
`{$or: []}` (Mongo-incorrect; should be match-none). Not reachable
via the 7-op MVP (handler rejects `$or`); still a future-trap
identical to pass-1. Backlog item retained.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/rag/src/retrievers/filter-composer.ts` line 124-128
- **Plan reference:** EC-1 — empty array semantics
- **Domain anchor:** composeLogical

### F-dom-db-3: UNCHANGED. `truncateAll()` still only TRUNCATEs `collections RESTART
IDENTITY CASCADE`. Brittle but currently safe — relies on CASCADE
reaching documents/chunks/embeddings via FK chain. Same risk profile
as pass-1.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 42-45
- **Plan reference:** T5.1 — integration test fixture
- **Domain anchor:** packages/rag/tests/integration/_helpers/db.ts:37

### F-dom-db-NEW-2: Verified the new Zod parse path does NOT widen the SQL surface.
`ValueOperatorObjectSchema` enumerates exactly the 8 value-position
operators ($eq/$ne/$gt/$gte/$lt/$lte/$in/$nin) composeFilter
implements. `.strict()` rejects any other $-key at value position.
Top-level only allows $and/$or (TOP_LEVEL_OPERATORS set). NO
Zod-accepts-but-composer-crashes mismatch. ONE minor gap: Zod's
`z.union([z.array(z.string()), z.array(z.number())])` for $in/$nin
DOES accept empty arrays at parse — composeFilter's EC-1 guard
(lines 217-222) then throws RetrieverError at SQL-emit time, which
the handler classifies as client-fault → 422 retrieval_failed (per
isInfraRetrieverError logic). Behavior is loud + correct, but the
same logical-array empty-rejection could have been a Zod refine for
crisper 422 invalid_request at parse time. Cosmetic.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/rag/src/core/retrieval/metadata-filter.ts` line 14-29
- **Plan reference:** F-api-2/3 absorption (MetadataFilterSchema reuse)
- **Domain anchor:** ValueOperatorObjectSchema.strict() vs composeOperator switch

### F-wire-1-UNRESOLVED: /implement Step 5 wiring check still skips with "no progress file"
message. This is a TOOLING gap in run_validation.py / check_wiring.py
(not slice-specific — affects every slice that does not opt-in to
progress-file emission). Pass-1 INFO finding unchanged by fix-
iteration commit 5c36323.


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `.claude/skills/implement/scripts/run_validation.py`
- **Plan reference:** cycle-implement.md § Wiring triad — Step 5 progress file
- **Evidence:**

  .claude/skills/implement/scripts/run_validation.py — wiring check
  gated on existence of .progress-{slug}.json file
  No progress file emitted by /implement for this slice

- **Recommended action:** Track as cross-slice tooling backlog item (not r4-api-retrievals
scope). Manual wiring re-validation performed by this pass-2 review
compensates — see F-wire-3/4/5/6-NEW above. All NEW symbols pass
honest pillar (a) and pillar (b) checks via direct grep+read audit.



## INFO findings (25)

### F-xval-1-ACCEPTED: Handler is 161 non-comment LoC vs plan cap ≤ 150 (11 LoC over,
+7%). Pass-1 reported 183 LoC raw; fix-iteration reduced effective
code lines via inline documentation while ADDING mandatory
EmbedderError catch + Retry-After + isInfraRetrieverError
classifier (F-xval-3 + F-api-4 absorption). Commit body explicitly
acknowledges the cap divergence under Honestidade Extrema (Rule 3).


- **Found by:** review-r4-api-retrievals-cross-validation-pass2
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** T3.1 Acceptance Criteria
- **Evidence:**

  awk count: code=161 / comment=81 / blank=16 (raw wc -l = 258).
  Project architecture rule ≤ 500 (rules/architecture.md) honored.
  Trim would mean dropping mandatory /review absorption code, which
  violates the fix-iteration contract.

- **Recommended action:** Accept the 11-LoC overrun. The CHANGELOG entry (F-xval-1 letter i)
and commit body both document the rationale explicitly. No further
action required — backlog slice extraction (filter-operator-walker)
remains an option if handler grows further.


### F-xval-2-RESOLVED: D6 duplication fully resolved. Helper extracted to
_internal/embedder-selection.ts (12 non-comment LoC, well within
plan cap). BOTH createApp (app.ts) AND buildDefaultStageExecutor
(worker-stage-executor.ts) import the helper — single source of
truth restored; schema R0.2 unique idx (chunk_id, provider, model)
invariant guaranteed.


- **Found by:** review-r4-api-retrievals-cross-validation-pass2
- **File:** `packages/api/src/server/_internal/embedder-selection.ts`
- **Plan reference:** T4.1 REFACTOR step + Global DoD ≤ 30 LoC helper + AC
- **Evidence:**

  ls packages/api/src/server/_internal/embedder-selection.ts → exists.
  git grep "_internal/embedder-selection" packages/api/src/ → 2 files:
    packages/api/src/server/app.ts
    packages/api/src/worker-stage-executor.ts
  Helper exports selectEmbedder({explicit?, env?}) with LOCKED
  selection rule comment documenting the schema invariant.


### F-xval-3-RESOLVED: EC-3 absorption now code-visible. Handler imports EmbedderError
from @usetheo/rag/embedders and catches it at the boundary →
503 embedder_unavailable + Retry-After: 5 header. Contract test
#13 pins the behavior. EC-3 is no longer plan-prose-only.


- **Found by:** review-r4-api-retrievals-cross-validation-pass2
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** Plan § Absorbed MUST-FIX EC-3 (line 587-593)
- **Evidence:**

  grep "EmbedderError" retrievals.ts → import at line 42 +
  instanceof check at line 233 → jsonErr(503, {error:
  'embedder_unavailable', detail}, {'Retry-After': '5'}).
  Test #13 at line 299 in retrievals.contract.test.ts:
  "F-xval-3 — 503 embedder_unavailable + Retry-After on
  EmbedderError".


### F-xval-4-ACCEPTED: No new app.test.ts unit tests for the createApp embedder slot
were added in the fix-iteration (git diff main..HEAD shows zero
app.test.ts changes). The slot continues to be exercised
INDIRECTLY via the contract test suite (now 15 tests, was 8 at
pass-1) which injects {embedder, retriever, collectionsRepository}
seams. Test surface 173 → 181 + 3 todos GREEN proves the seam
works at integration level.


- **Found by:** review-r4-api-retrievals-cross-validation-pass2
- **File:** `packages/api/src/server/app.ts`
- **Plan reference:** T4.1 RED steps
- **Evidence:**

  git diff main..HEAD --name-only | grep -i app.test → empty.
  git diff main..HEAD --stat -- 'packages/api/**/*.test.ts' →
  only retrievals.contract.test.ts (+192) and
  retrievals-pg.integration.test.ts (+2).

- **Recommended action:** Accept as-is. Pass-1 already noted contract-test coverage of the
same slot is "arguably sufficient"; fix-iteration's 5 new contract
tests (#8-#12 + #13-#15) further strengthen that coverage. The
direct app.test.ts unit tests remain a nice-to-have that could be
added in a follow-up if app.ts grows additional injection seams.


### F-xval-5-RESOLVED: Wording divergence resolved by reusing lib's RetrievalStrategySchema
from @usetheo/rag/contract/retrieval (per F-api-2/3 absorption)
instead of inventing an inline z.enum(...). Strategy field is now
sourced from the canonical lib contract, eliminating the parallel-
schema concern and bringing the handler into exact alignment with
the lib's strategy literal union shape. The 501 path for
keyword/hybrid is preserved (test #10 + plan ADR D1).


- **Found by:** review-r4-api-retrievals-cross-validation-pass2
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** T2.1 Acceptance Criteria
- **Evidence:**

  retrievals.ts line 82: `strategy: RetrievalStrategySchema.default('vector')`
  retrievals.ts line 187: 501 gate for non-'vector' values preserved.
  Contract tests 2 + 3 + 10 still GREEN.


### F-api-1-RESOLVED: ROADMAP § Princípios line 17 now carries the HONESTY-MARKER citing
backlog slice `r4-api-openapi-public` (R4.1.5+) and explicitly notes
that /openapi.json will be empty for v1 endpoints until that slice
ships. Wording calls out Unbreakable Rule 3 (Honestidade Extrema).
NO scope creep into rewriting handlers — handlers retain plain
`app.post()` as scoped. Fix correctly matches pass-1 recommendation.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/ROADMAP.md` line 17
- **Plan reference:** pass-1 recommended_action — HONESTY-marker, not handler rewrite

### F-api-2-RESOLVED: Handler now imports `MetadataFilterSchema` + `RetrievalStrategySchema`
from `@usetheo/rag/contract/retrieval` (lines 38-41) and reuses both
in the request schema (lines 82, 84). Query has `.max(8192)` cap
(line 81) mirroring lib bound — uncapped-query DoS gap closed.
Response shape is `{trace_id, results}` (line 227) matching
RetrievalResponseSchema. top_k bounds remain handler-tightened
(min 1 max 50 default 5) per plan ADR D2 — intentional override,
documented inline (lines 73-77). Parallel-schema gap dissolved.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 38-87

### F-api-3-RESOLVED: Filter value-shape validation now flows from lib's
`MetadataFilterSchema` (line 84) which uses
`ValueOperatorObjectSchema.strict()` to enforce $gt:number,
$in:array<string|number>, etc., plus MAX_FILTER_DEPTH=8.
Contract test #12 (line 281-297) pins the behavior:
`{age: {$gt: 'not-a-number'}}` → 422 invalid_request with
`path: 'filter.age.$gt'`. Dissolution via F-api-2 fix as predicted.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 84

### F-api-4-RESOLVED: `isInfraRetrieverError` classifier exists (lines 143-149), matches
messages 'dimensions do not match' + 'ScoredChunkSchema validation'
→ 503 retrieval_infra_error + Retry-After: 5; everything else →
422 retrieval_failed. Tests #14 (line 319-339) covers infra branch
(asserts 503 + Retry-After), #15 (line 341-358) covers client
branch (asserts 422 + no Retry-After).


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 143-149

### F-api-5-RESOLVED: All 5 untested error paths added: #8 invalid_json (line 219),
#9 top_k>50 (line 231), #10 unknown strategy (line 248),
#11 strict-key rejection (line 265), #12 filter value-shape
mismatch (line 281). Total contract tests: 15 (was 7).


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/tests/contract/retrievals.contract.test.ts`

### F-api-6-RESOLVED: `jsonErr` now typed via `ContentfulStatusCode` from
`hono/utils/http-status` (line 46+98). The `status as 400` cast
dropped. Type-system bypass removed.


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 96-107

### F-api-10: New error codes `embedder_unavailable` (line 237) and
`retrieval_infra_error` (line 246) follow the snake_case envelope
convention `{error, detail?, ...}` consistent with peer handlers
(collections.ts/documents.ts use the same shape). Naming is
descriptive and aligned with peer `queue_unavailable` (503,
documents.ts:121). Documented in handler header comment (line 30).
Error envelope contract is implicit (no shared types file) — could
be promoted to a shared module if a 4th error-emitting handler
appears, but YAGNI for now (only 3 handlers extant).


- **Found by:** review-r4-api-retrievals-domain-api-design (pass-2)
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 30, 237, 246

### F-dom-dp-4-RESOLVED: RESOLVED. `selectEmbedder` is now extracted to
`packages/api/src/server/_internal/embedder-selection.ts` (12 non-comment LoC,
within the ≤30 cap). Both call sites import it:
  - HTTP retrieval path: `server/app.ts:127` — `selectEmbedder({explicit: options.embedder})`
  - Worker ingest path: `worker-stage-executor.ts:89` — `selectEmbedder({env: deps.env})`
Selection rule is documented as LOCKED at the helper docstring (lines 8-15):
explicit injection > OPENAI_API_KEY-present → openai > stub(1536). Given the same
env, both sites pick the SAME (provider, model) tuple, honoring R0.2 unique idx.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/src/server/_internal/embedder-selection.ts` line 30-35
- **Plan reference:** R4.1.4 ADR D6 (≤30 LoC pure selector) + F-xval-2 cross-validation
- **Domain anchor:** R0.2 unique idx (chunk_id, provider, model) — ingest+query embedder identity
- **Evidence:**

  ```ts
  // embedder-selection.ts:30-35
  export function selectEmbedder(opts: SelectEmbedderOptions = {}): Embedder {
    if (opts.explicit !== undefined) return opts.explicit;
    const env = opts.env ?? process.env;
    const hasOpenAI = (env['OPENAI_API_KEY'] ?? '').length > 0;
    return hasOpenAI ? createOpenAIEmbedder({}) : createStubEmbedder({ dimensions: 1536 });
  }
  ```

- **Recommended action:** None — extraction complete and unified.

### F-dom-dp-5: UNCHANGED. Pass-1 suggestion was a docstring-style nudge with no failure case;
not absorbed in fix-iteration. The stub remains pure, deterministic, and L2-normalized.
No new pipeline-domain risk introduced.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/rag/src/embedders/stub-embedder.ts` line 32-55
- **Plan reference:** ADR-of-the-stub-doctrine (none registered)
- **Domain anchor:** stub-embedder purity (deterministic SHA-256-seeded; no network)
- **Evidence:**

  ```ts
  // stub-embedder.ts:32-55 — seededVector is byte-deterministic, no env reads
  function seededVector(text: string, dim: number): number[] { ... }
  ```

- **Recommended action:** None.

### F-dom-dp-NEW-VERIFY-1: VERIFIED CORRECT. The new EmbedderError catch (line 233) and isInfraRetrieverError
classifier (line 143-149) correctly split the lib's error surface:
  - `EmbedderError` originates inside `vector-retriever.ts:100` where
    `embedder.embed(params.query)` is called WITHOUT a try/catch wrapper, so the
    embedder's domain error escapes the retriever uncaught and reaches the handler.
    Catch order at handler line 233 (instanceof EmbedderError) is correct: it must
    precede the RetrieverError check because EmbedderError is NOT a subclass of it,
    but ordering ensures predictable mapping → 503 embedder_unavailable.
  - `isInfraRetrieverError` matches substring `'dimensions do not match'` (vector-retriever.ts:103
    throws `'embedder dimensions do not match schema'`) AND `'ScoredChunkSchema validation'`
    (vector-retriever.ts:156 throws `'row failed ScoredChunkSchema validation'`). All
    other RetrieverError messages (`'rerank not implemented'`, `'recency_bias not implemented'`,
    `'max_chunks_per_document not implemented'`, `'strategy not implemented'`) fall
    through to the 422 client-shape branch. The 422 mapping is semantically correct
    for those — they are client-supplied unsupported parameters, not infra faults.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 233-256
- **Plan reference:** F-xval-3 (EmbedderError) + F-api-4 (RetrieverError taxonomy) absorption
- **Domain anchor:** vector-retriever.ts:100 — `await embedder.embed(params.query)` (UNWRAPPED)
- **Evidence:**

  ```ts
  // vector-retriever.ts:100 — embed() call NOT wrapped → EmbedderError escapes
  const vec = await embedder.embed(params.query);
  // retrievals.ts:233 — handler catches at the boundary
  if (err instanceof EmbedderError) {
    return jsonErr(c, 503, { error: 'embedder_unavailable', ... }, { 'Retry-After': '5' });
  }
  // retrievals.ts:241-249 — RetrieverError taxonomy
  if (err instanceof RetrieverError) {
    if (isInfraRetrieverError(err)) return jsonErr(c, 503, ..., {'Retry-After':'5'});
    return jsonErr(c, 422, { error: 'retrieval_failed', ... });
  }
  ```

- **Recommended action:** Future-proofing nit (not blocking): if a future lib RetrieverError adds another
infra message (e.g., pgvector pool timeout), update isInfraRetrieverError's
substring set. Consider promoting `kind: 'infra' | 'client'` to a discriminator
field on RetrieverError in R2.1 so the classifier doesn't need string-matching.


### F-dom-db-1-RESOLVED: Absorbed. Handler block-comment now documents the narrowing: lib's
`MetadataFilterSchema` recognizes the FULL 10-op Mongo surface
(explicitly names `$ne, $nin, $or` as deferred) and points to R2.1
keyword/hybrid as the slice that widens the list (EC-10 accepted-risk
cited). Spirit of the pass-1 recommendation satisfied — future
maintainers cannot widen the allow-list without seeing the deferred
ops + their owner slice.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 52-58
- **Plan reference:** ADR D3 — 7-operator MVP allow-list
- **Domain anchor:** packages/rag/src/core/retrieval/metadata-filter.ts § ValueOperatorObjectSchema
- **Evidence:**

  retrievals.ts:52-58 (D3 block-comment); retrievals.ts:195-196
  ("narrow lib's 10-op surface to slice's 7-op MVP allow-list").


### F-dom-db-4: UNCHANGED. Fix-iteration added `+2` lines (trace_id assertion per
commit body) but still no `SET enable_seqscan = off`. R1.4 hostile-
planner test remains the upstream HNSW gate. INFO recommendation
(add 1-line comment citing R1.4) still applies — non-blocking.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/retrievals-pg.integration.test.ts` line 33-99
- **Plan reference:** Goal SMART
- **Domain anchor:** packages/rag/tests/integration/retrievers/vector-retriever.integration.test.ts:369

### F-dom-db-5: UNCHANGED. INSERT column list still matches R0.2 schema verbatim
(14 columns, sha256_hash = `sha-${doc_id}` non-sentinel marker,
idempotency_key NULL). Pass-1 INFO recommendation (1-line sentinel
comment) still applies — non-blocking.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 76-85
- **Plan reference:** Q7 BREAKING (rc.12)
- **Domain anchor:** packages/rag/src/vectorstore/schema.ts

### F-dom-db-NEW-1: Verified the F-dom-dp-2 try/catch wrap. The 5-doc loop does TWO ops
per iteration (manual `INSERT INTO documents` at line 79-85 + then
`pipeline.ingest` at line 86-91). These are NOT inside a `BEGIN/
COMMIT` block — pg autocommits each statement. So if `pipeline.ingest`
throws AFTER `INSERT INTO documents` commits, the documents row IS
already persisted; the try/catch only re-throws WITH context (does
NOT roll back). NO transaction-semantics regression — there was no
transaction to break. Partial-state risk is bounded because
`setupCleanDb({beforeEach})` TRUNCATEs at the next test (and the
comment at lines 71-73 explicitly acknowledges this). Acceptable.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 67-101
- **Plan reference:** F-dom-dp-2 absorption
- **Domain anchor:** pg implicit autocommit

### F-dom-db-NEW-3: Verified `trc_${createId()}` honors the R0.1 IdSchema convention.
`PREFIX_REGEX = /^[a-z0-9]{2,4}$/` (id.ts:11) — `trc` is 3 chars,
lowercase alphanumeric. NO conflict with existing prefixes (`col_`,
`doc_`, `chk_`, etc.). Minor stylistic note: handler uses bare
`createId()` directly rather than `makeId('trc')` from the shared
module. `makeId('trc')` would run `assertValidPrefix` once at
module-load (cheap, defensive). Cosmetic — trace_id is opaque
session-scoped, not persisted with FK, so direct concat is safe.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 227
- **Plan reference:** F-api-2/3 absorption (response shape)
- **Domain anchor:** packages/rag/src/core/_shared/id.ts § PREFIX_REGEX

### F-wire-3-NEW: selectEmbedder wiring triad VERIFIED HONEST — pillar (a) two real
callers (app.ts:127 HTTP retrieval path + worker-stage-executor.ts:89
ingest path) both functionally necessary; the helper exists precisely
to guarantee ingest+query embedder identity per schema R0.2 unique
idx (chunk_id, provider, model). Pillar (b) integration tests at
retrievals-pg.integration.test.ts inject embedder explicitly,
exercising the `opts.explicit` branch via createApp; the env-based
OPENAI_API_KEY branch is the production default and covered by
static import-graph reachability. Pillar (c) N/A — plan does not
declare a runtime metric for this slice (selectEmbedder is pure
DI, no side-effect; logger.info at worker boot site provides the
observability surface).


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `packages/api/src/server/_internal/embedder-selection.ts` line 30
- **Plan reference:** F-xval-2 + F-dom-dp-4 absorption (commit 5c36323)
- **Evidence:**

  grep selectEmbedder src/ → 2 import sites + 2 call sites + 1 def
  app.ts:122-131 retriever created with selectEmbedder result
  worker-stage-executor.ts:86-93 embedder + logger.info wiring
  retrievals-pg.integration.test.ts:41-43 + 74-76 createApp({pool, embedder, retriever})

- **Recommended action:** No action — pure-DI helper without metric declaration is correct
per plan ADR D6 (≤30 LoC pure selection, no logging, no side-effects).
Observability lives at caller layer (worker logs embedKey).


### F-wire-4-NEW: isInfraRetrieverError is a PRIVATE helper (not exported — confirmed
via grep of `^export` in retrievals.ts: only registerRetrievalsRoutes
and RetrievalsRoutesDeps are exported). Both branches (true/false)
reachable from the handler catch block at line 242. Contract test
#14 (line 319-339) exercises infra-fault path via mocked retriever
throwing `RetrieverError('embedder dimensions do not match schema')`
→ asserts 503 retrieval_infra_error + Retry-After. Contract test
#15 (line 341-358) exercises client-shape path with generic message
→ asserts 422 retrieval_failed. Both branches PROVEN reachable.


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 143
- **Plan reference:** F-api-4 absorption (commit 5c36323)
- **Evidence:**

  handlers/retrievals.ts:143-149 classifier (private fn, no export)
  handlers/retrievals.ts:241-253 both branches in catch block
  tests/contract/retrievals.contract.test.ts:319 #14 503 branch
  tests/contract/retrievals.contract.test.ts:341 #15 422 branch

- **Recommended action:** No action — private classifier with both branches tested.

### F-wire-5-NEW: `trc_${createId()}` generated per-request inside response builder at
line 227 — NOT cached, NOT shared across requests (createId() is a
function call inside the handler's c.json arg, evaluated on each
invocation). Contract test #1 (line 87-102) asserts regex
`/^trc_[a-z0-9]+$/`; integration test (retrievals-pg:59) re-asserts.
cuid2 collision resistance and per-request freshness verified.


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 227
- **Plan reference:** F-api-2/3 response shape (commit 5c36323)
- **Evidence:**

  handlers/retrievals.ts:37 import createId from @paralleldrive/cuid2
  handlers/retrievals.ts:227 c.json({trace_id: `trc_${createId()}`, ...})
  tests/contract/retrievals.contract.test.ts:102 regex assertion
  tests/integration/retrievals-pg.integration.test.ts:59 regex re-assertion

- **Recommended action:** No action — per-request trace_id correctly wired.

### F-wire-6-NEW: SelectEmbedderOptions interface is a TYPE-ONLY export consumed by
the selectEmbedder function signature at line 30. TS erases it at
runtime — no orphan-symbol concern. The interface is referenced
implicitly by both call sites (app.ts inlines `{ explicit: ... }`,
worker-stage-executor.ts inlines `{ env: deps.env }`); both match
the shape contract. No external consumer needs the named type today.


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `packages/api/src/server/_internal/embedder-selection.ts` line 23
- **Plan reference:** NEW export verification (pass-2 mandate)
- **Evidence:**

  embedder-selection.ts:23-28 interface declaration
  embedder-selection.ts:30 function signature uses interface
  No external `import { SelectEmbedderOptions }` callers (grep clean)

- **Recommended action:** No action — type-only exports without consumers are common at module
boundaries and aid future external typing. If still unused after
R4.1.5+, /code-quality D1 may flag for removal (currently below cap).


### F-wire-2-UNRESOLVED: EC-1 empty $in throw STILL NOT exercised end-to-end via HTTP. Lib's
ValueOperatorObjectSchema (metadata-filter.ts:23) accepts $in with
empty array (NO .min(1) on the inner z.array). Therefore an HTTP
request {filter: {field: {$in: []}}} parses successfully at Zod
level, reaches retriever.retrieve(), and triggers RetrieverError
at filter-composer.ts:218 ('$in array must be non-empty'). Handler
catches it → isInfraRetrieverError returns FALSE (message doesn't
match infra patterns) → 422 retrieval_failed. Pass-1 briefing's
hypothesis that fix-iteration's MetadataFilterSchema would short-
circuit this at Zod is FALSIFIED — the path remains reachable but
contract-test-only (no HTTP integration test).


- **Found by:** review-r4-api-retrievals-wiring
- **File:** `packages/rag/src/retrievers/filter-composer.ts` line 218
- **Plan reference:** EC-1 (r4-api-retrievals plan v1.0)
- **Evidence:**

  packages/rag/src/core/retrieval/metadata-filter.ts:23 accepts empty array
  packages/rag/src/core/retrieval/__tests__/metadata-filter.test.ts:19
    explicit lib test "accepts $in with empty array (EC-19)"
  packages/rag/src/retrievers/filter-composer.ts:218 throw on empty
  grep "non-empty\|\\$in.*\\[\\]" tests/ → 0 hits at HTTP layer

- **Recommended action:** Optional — add 1 contract test in retrievals.contract.test.ts that
POSTs {filter: {field: {$in: []}}} and asserts 422 retrieval_failed
with `cause` traceable to filter-composer. Non-blocking for merge;
INFO-only severity preserved from pass-1.



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/architecture.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/review-r4-api-retrievals-cross-validation-pass2.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/review-r4-api-retrievals-domain-api-design (pass-2).md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/review-r4-api-retrievals-domain-data-pipeline.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/review-r4-api-retrievals-domain-database.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/tests.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07-pass2-2026-06-07/review-r4-api-retrievals-wiring.md`
