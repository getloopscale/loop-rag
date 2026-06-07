# Review: r4-api-retrievals

**Date:** 2026-06-07
**Verdict:** NEEDS_FIXES
**Reviewers (spawned agents):** 7 (architecture, review-r4-api-retrievals-cross-validation, review-r4-api-retrievals-domain-api-design, review-r4-api-retrievals-domain-data-pipeline, review-r4-api-retrievals-domain-database, tests, wiring)
**Total findings:** 24

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 3 |
| MEDIUM | 8 |
| LOW | 7 |
| INFO | 6 |

## HIGH findings (3)

### F-api-1: Route is registered via plain `app.post('/v1/retrievals', handler)` — NOT via
`OpenAPIHono.openapi(routeDef, handler)` with a `createRoute(...)` definition.
Same flaw exists across all peer handlers (collections.ts, documents.ts) — a
grep for `\.openapi\(|createRoute` across `packages/api/src/` returns ZERO
hits. The ROADMAP's foundational "source of truth" promise is structurally
unfulfilled: `/openapi.json` will emit nothing for any v1 endpoint. This is
not a retrievals-specific regression (peers have the same gap) but the slice
shipped without addressing it, perpetuating the drift. Slice scope DID NOT
explicitly exclude OpenAPI registration; ROADMAP scopes it under R4.1.5+
`r4-api-openapi-public`, so accept-with-caveat is defensible — flagging as
HIGH because it contradicts the explicit "sem doc drift" promise made today.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 104
- **Plan reference:** ROADMAP § Princípios (line 17): 'OpenAPI auto-gerado. @hono/zod-openapi produz /openapi.json automaticamente. Sem doc drift.'
- **Domain anchor:** ROADMAP.md § Princípios lines 16-17 + plan T2.1+T3.1 promise of `@hono/zod-openapi` registration
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/retrievals.ts:104
  app.post('/v1/retrievals', async (c) => {
    // ...
  });
  ```
  Expected per the ROADMAP source-of-truth principle:
  ```ts
  const route = createRoute({
    method: 'post', path: '/v1/retrievals',
    request: { body: { content: { 'application/json': { schema: RetrieveParamsSchema } } } },
    responses: { 200: { content: { 'application/json': { schema: RetrievalResponseSchema } } }, ... },
  });
  app.openapi(route, async (c) => { ... });
  ```

- **Recommended action:** Open backlog slice `r4-api-openapi-route-registration` to migrate ALL v1
handlers (collections, documents, retrievals, future answers) from plain
`app.post/get` to `app.openapi(createRoute(...), handler)`. Until then,
update ROADMAP § Princípios line 17 with a HONESTY-marker: "(scoped under
r4-api-openapi-public; routes currently plain Hono — see backlog)." Do not
leave the principle unqualified while implementations contradict it
(Unbreakable Rule 3).


### F-api-2: Handler invents a PARALLEL request schema `RetrievalRequestSchema` instead of
reusing the lib's `RetrieveParamsSchema` (`@usetheo/rag/contract/retrieval`).
The two diverge in measurable ways:
(a) top_k: handler `min(1).max(50)` vs lib `min(0).max(100)` — different
    ceiling AND different floor.
(b) query: handler has NO length cap, lib enforces `min(1).max(8192)`. Handler
    relies on a runtime `trim().length === 0` check, missing the upper bound
    entirely — a 100MB query string is accepted and forwarded to the
    embedder.
(c) filter: handler types as `z.record(z.string(), z.unknown())` — opaque blob
    — vs lib's full `MetadataFilterSchema` that validates depth (MAX_FILTER_DEPTH=8),
    operator allow-list AT THE SCHEMA LEVEL, and VALUE SHAPES per operator
    (`$gt` MUST be number, `$in` MUST be array of string|number, etc.).
(d) The handler ALSO violates "Sem definir tipos paralelos" for the response:
    returns `{results: scored}` while lib's `RetrievalResponseSchema` requires
    `{trace_id: string.min(1), results: ScoredChunk[]}`. trace_id is absent.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 50
- **Plan reference:** ROADMAP § Princípios (line 16): 'Toda rota REST reusa o schema da lib (@usetheo/rag/contract/*) como source of truth para request/response. Sem definir tipos paralelos.'
- **Domain anchor:** packages/rag/src/core/retrieval/retrieve-params.ts (RetrieveParamsSchema) + retrieval-response.ts (RetrievalResponseSchema)
- **Evidence:**

  Handler (packages/api/src/server/handlers/retrievals.ts:50-58):
  ```ts
  const RetrievalRequestSchema = z.object({
    query: z.string(),                                      // NO max
    strategy: z.enum(['vector','keyword','hybrid']).default('vector'),
    top_k: z.number().int().min(1).max(50).default(5),      // diverges from lib
    filter: z.record(z.string(), z.unknown()).optional(),   // opaque
    collection_id: z.string().min(1),
  }).strict();
  ```
  Lib (packages/rag/src/core/retrieval/retrieve-params.ts:10-21):
  ```ts
  export const RetrieveParamsSchema = z.object({
    query: z.string().min(1).max(8192),
    top_k: z.number().int().min(0).max(100).default(8),
    filter: MetadataFilterSchema.optional(),  // <-- typed!
    ...
  }).strict();
  ```
  Handler response (line 172): `return c.json({ results: scored });`
  Lib (packages/rag/src/core/retrieval/retrieval-response.ts:8-11):
  ```ts
  export const RetrievalResponseSchema = z.object({
    trace_id: z.string().min(1),
    results: z.array(ScoredChunkSchema),
  });
  ```

- **Recommended action:** Refactor handler to import + use `RetrieveParamsSchema` and
`RetrievalResponseSchema` from `@usetheo/rag/contract/retrieval`. Differences
between HTTP shape and lib shape (handler uses `collection_id`, lib uses
`collection`) belong in an ADR-justified `.transform()` layer or HTTP-DTO
wrapper Zod schema, NOT in a hand-rewritten parallel schema. Generate
`trace_id` (e.g., crypto.randomUUID() or `req.header('x-trace-id') ?? uuid`)
and include it in the response so observability isn't broken by default.


### F-api-3: Filter VALUE shapes are NOT validated. `findUnsupportedOperator` only checks
that operator KEYS are in the 7-op allow-list — it never asserts that
`$gt`/`$gte`/`$lt`/`$lte` carry numbers, that `$in` carries an array of
string|number, or that the filter depth stays ≤ MAX_FILTER_DEPTH=8.
Then at line 170 the handler casts blindly: `req.filter as MetadataFilter`.
Examples that pass the handler and reach the retriever (where they may
explode in pgvector SQL generation or silently produce wrong results):
- `{age: {$gt: "thirty"}}` → operator allow-listed, value should be number.
- `{tags: {$in: [{nested: "obj"}]}}` → array shape ok at key level, items
  are objects (not string|number).
- Filter nested 50 levels deep → DoS risk via stack/query bloat.
This is the exact gap the lib's `MetadataFilterSchema.superRefine` was
designed to close — bypassed by handler's `z.record(z.string(), z.unknown())`.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 170
- **Plan reference:** Plan T2.1 § 'Body shape (D1 — flat, NOT nested search_settings)' + plan EC-1 absorption committed in d6c704b
- **Domain anchor:** packages/rag/src/core/retrieval/metadata-filter.ts (ValueOperatorObjectSchema strict + recursive depth cap)
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/retrievals.ts:55,170
  filter: z.record(z.string(), z.unknown()).optional(),
  // ...
  ...(req.filter !== undefined ? { filter: req.filter as MetadataFilter } : {}),
  ```
  Lib's typed schema (metadata-filter.ts:15-27):
  ```ts
  const ValueOperatorObjectSchema = z.object({
    $gt: z.number().optional(), $gte: z.number().optional(),
    $in: z.union([z.array(z.string()), z.array(z.number())]).optional(),
    // ...
  }).strict();
  ```
  RetrieverError → 422 mapping (line 174-178) will catch SOME of these at
  the lib boundary, but the HTTP semantics are wrong (the user gets a
  generic `retrieval_failed` with opaque message instead of a precise
  `invalid_filter_value` with field path).

- **Recommended action:** Replace handler's `filter: z.record(...)` with the imported
`MetadataFilterSchema.optional()`. Remove `findUnsupportedOperator` (the
schema enforces it natively + with better error paths). Drop the
`as MetadataFilter` unsafe cast. Map ZodError on filter path to
422 `invalid_filter_value` with `{field, expected, received}` shape
consistent with other 422s.



## MEDIUM findings (8)

### F-xval-1: Handler is 183 LoC, exceeding the plan's 150-LoC cap by 22%.

- **Found by:** review-r4-api-retrievals-cross-validation
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** T3.1 Acceptance Criteria #2 ("Handler file ≤ 150 LoC") +
Global DoD bullet "Handler handlers/retrievals.ts ≤ 150 LoC"

- **Evidence:**

  wc -l packages/api/src/server/handlers/retrievals.ts → 183 lines.
  Plan task T3.1 line 344: "Handler file ≤ 150 LoC".
  Plan Global DoD line 507: "Handler handlers/retrievals.ts ≤ 150 LoC".
  CHANGELOG/commit message claims "~180 LoC" (4f0e53a) — acknowledged
  but never adjusted to fit cap; the recursive findUnsupportedOperator
  helper (lines 75-96, 22 LoC) is the main inflator and could be
  extracted to _internal/filter-operator-walker.ts.

- **Recommended action:** Either (a) extract findUnsupportedOperator to a small helper
(mirrors plan's _internal/ pattern from T4.1), or (b) record an
ADR in the implementation contract noting the 33-line overrun is
acceptable given EC-2/EC-4 absorption added validation surface.


### F-xval-2: D6 partially diverged — selectEmbedder is inlined into app.ts (lines
88-92, 5 LoC) instead of extracted to _internal/embedder-selection.ts;
no _internal/ directory exists; worker-stage-executor.ts still inlines
its own duplicate copy of the same selection rule (lines 90-95) and
was NOT refactored.


- **Found by:** review-r4-api-retrievals-cross-validation
- **File:** `packages/api/src/server/app.ts`
- **Plan reference:** T4.1 REFACTOR step ("selectEmbedder lives in packages/api/src/server/_internal/embedder-selection.ts (NEW) ≤ 30 LoC") +
Global DoD bullet "Helper _internal/embedder-selection.ts ≤ 30 LoC" +
T4.1 Acceptance Criteria #4 ("worker-stage-executor.ts refactored to consume selectEmbedder")

- **Evidence:**

  ls packages/api/src/server/_internal/ → directory does not exist.
  grep selectEmbedder packages/api/src → only app.ts (1 file).
  worker-stage-executor.ts:90-95 contains an independent
  `hasOpenAI ? createOpenAIEmbedder({}) : createStubEmbedder({...})`
  block — exactly the duplication D6 was meant to eliminate ("a
  single embedder selection rule lives in one place").
  Plan T4.1 REFACTOR line 380: explicit "_internal/embedder-selection.ts
  (NEW) ≤ 30 LoC".
  Plan T4.1 Acceptance Criteria #4 line 387: explicit
  "worker-stage-executor.ts refactored to consume selectEmbedder".

- **Recommended action:** Extract a 7-line module at packages/api/src/server/_internal/embedder-selection.ts
exporting `selectEmbedder(env: NodeJS.ProcessEnv)`, then update BOTH
app.ts and worker-stage-executor.ts to consume it. Single source of
truth restored; D6 DRY rationale honored.


### F-xval-3: EC-3 absorption is NOT visible in the handler. The try/catch only
handles RetrieverError → 422 retrieval_failed; OpenAI 429/5xx that
bubbles up from the retriever's internal embedder will produce an
unhandled 500 with stack trace, matching the original EC-3
scenario.


- **Found by:** review-r4-api-retrievals-cross-validation
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** Plan § Absorbed MUST-FIX EC-3 (line 587-593): "wrap embedder call
in try/catch returning 503 embedder_unavailable with Retry-After
header on 429 ... 502 embedder_error otherwise"

- **Evidence:**

  grep "503\|Retry-After\|embedder_unavailable\|embedder_error"
  retrievals.ts retrievals.contract.test.ts → 0 matches.
  Handler try/catch (lines 173-181) maps RetrieverError → 422,
  `throw err` for everything else.
  Plan EC-3 explicitly says "test in T3 mocks throw to assert
  response shape" — no such test exists in the 8-test contract suite.
  Note: D6 changed the handler to delegate embedding INTO the
  retriever (text-shaped retrieve), so the embedder error now
  surfaces wrapped in RetrieverError — but the 503 distinction +
  Retry-After header is still absent.

- **Recommended action:** Either (a) inspect RetrieverError.cause for OpenAI 429 / 5xx
shape and emit 503 with Retry-After in the existing catch block
+ add a contract test, or (b) record explicit ADR deferring
EC-3 to a follow-up slice (the SEPA log claims absorption but
code does not honor it).


### F-api-4: `RetrieverError → 422 retrieval_failed` conflates client-fault with
server-fault. Inspecting `packages/rag/src/retrievers/vector-retriever.ts`,
RetrieverError is thrown for at least 7 distinct reasons:
- strategy/rerank/max_chunks_per_document/recency_bias not implemented
  (501 semantically, but covered earlier in handler)
- embedding_dim_mismatch (config error — server-side: 500/503)
- pg connection/SQL errors wrapped (transient infra — 503 retry-able)
- ScoredChunkSchema.safeParse failure (data corruption — 500)
- filter_nesting_too_deep (client fault — 422 correct)
- empty $in/$nin array per EC-1 (client fault — 422 correct)
Mapping ALL of these to 422 misleads clients into retrying on permanent
failures and not retrying on transient ones. 422 says "your request is
malformed"; that is true only for ~30% of RetrieverError subclasses.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 173-181
- **Plan reference:** Plan ADR D7 (line 562) — error class mapping: RetrieverError → 422 retrieval_failed
- **Domain anchor:** HTTP RFC 9110 § 15 — 422 vs 503 distinction (client vs server fault)
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/retrievals.ts:173-181
  } catch (err) {
    if (err instanceof RetrieverError) {
      return jsonErr(c, 422, { error: 'retrieval_failed', detail: err.message });
    }
    throw err;  // bare 500 with no body shape
  }
  ```
  Vector retriever throws (vector-retriever.ts:102):
  ```ts
  throw new RetrieverError('embedding_dim_mismatch: expected N, got M', null, {...});
  ```
  — this is NEVER the client's fault; 422 will trigger client retries that
  can never succeed.

- **Recommended action:** Inspect `RetrieverError.context` (already structured per types.ts:53) to
classify: pg/connection/dim_mismatch → 503 service_unavailable with
Retry-After hint; schema/parse failures → 500; filter/empty-array client
errors → 422. At minimum, introduce a `kind` discriminant on RetrieverError
in the lib (defer ticket) and key the HTTP mapping on it. Today's mapping
is unsafe for production observability — operators reading 422 spikes
will look at the wrong logs.


### F-api-5: Contract test surface has 5 untested error paths the handler advertises:
1. **invalid_json** (line 108-110): NO test sends malformed JSON body. The
   400 `invalid_json` branch is dead-code from the perspective of test evidence.
2. **top_k out of range** (line 54): NO test sends top_k=0 or top_k=100.
   The 422 path for top_k validation is unverified.
3. **unknown strategy** (line 53): NO test sends `strategy: 'fulltext'` —
   only enum-known keyword/hybrid are tested.
4. **strict() rejects unknown keys** (line 58): NO test sends an extra
   field like `{search_settings: {...}}` — the EXACT scenario plan ADR D1
   is designed to reject in favor of flat shape.
5. **filter value-shape mismatch** (F-api-3): NO test sends
   `{filter: {age: {$gt: "string"}}}` to verify the contract reject path.
6. **Content-Type other than application/json**: NO test sends
   `text/plain` body. Handler relies on `c.req.json()` which is lax —
   415 is never returned (see F-api-7).


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/tests/contract/retrievals.contract.test.ts` line 196
- **Plan reference:** Plan T2.1 § Contract test surface (8 paths) + EC-1 absorption
- **Domain anchor:** Defensive boundary testing — fail-fast at edges
- **Evidence:**

  Test file lines 67-194 contain 8 `it(...)` blocks. Grepping for
  `invalid_json|content-type.*[^j]son|top_k:.*[06-9][0-9]|fulltext|search_settings`
  across the test file returns zero hits.

- **Recommended action:** Add 6 contract tests covering each branch enumerated above. Each branch
enumerated by the handler code MUST have a corresponding test asserting
both status code AND error body shape. Without this, the handler's
defensive code is theoretical — a regression that silently maps
invalid_json to 500 would not break any test.


### F-api-6: `jsonErr` uses `status as 400` cast to coerce the union `400|404|422|501`
into a single literal Hono accepts. This is a SYMPTOM of a typing
mismatch with Hono's `c.json(body, status)` overload — silenced by cast
rather than resolved. A typo that introduced status 5001 would compile.
Secondary issue: error body shape diverges across handlers:
- retrievals: `{error: 'collection_not_found', id: req.collection_id}`
- documents:  `{error: 'collection_not_found', id: input.collection_id}` (same)
- documents:  `{error: 'queue_unavailable', detail: '...'}` (uses `detail`)
- retrievals: `{error: 'invalid_request', detail, path}` (uses `detail` + `path`)
- retrievals: `{error: 'strategy_not_implemented', strategy, available}`
Across the API there is no canonical error envelope. A future SDK
generator (R4.2) cannot type-safely consume these without a discriminated
union per status code. Compare to RFC 7807 Problem Details (`type`,
`title`, `status`, `detail`, `instance`) — adopting it eliminates the cast
and gives clients a single shape to parse.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 67-69
- **Plan reference:** ROADMAP § Princípios + cross-handler consistency observation
- **Domain anchor:** TypeScript type safety + RFC 7807 error shape consistency
- **Evidence:**

  ```ts
  // retrievals.ts:67-69
  function jsonErr(c: Context, status: 400 | 404 | 422 | 501, body: object) {
    return c.json(body, status as 400);  // unsafe cast
  }
  ```
  Body-shape inconsistency across handlers documented in summary above.

- **Recommended action:** Open backlog slice `r4-api-error-envelope-rfc7807` to standardize error
responses. For this slice's hard-fix: replace the `as 400` cast with a
`StatusCode` type from `hono/utils/http-status` so the compiler enforces
the literal union. Defer the RFC 7807 migration to the dedicated slice
but document the inconsistency in plan Risks for downstream consumers.


### F-dom-dp-2: `seedRetrievalCorpus` iterates 5 docs without any try/catch or transaction. If
`pipeline.ingest` fails on doc 3 of 5, docs 1-2 are persisted, the EC-8 chunk count
assertion at the bottom is never reached, and the failure surfaces as an opaque
PipelineError stack trace inside the helper. The test then logs a confusing error
("expected 5, got 2") on the NEXT run if cleanup didn't fire. `setupCleanDb({beforeEach})`
mitigates cross-test leak, but the diagnostic is poor.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 67
- **Plan reference:** EC-9 (accepted-risk — pipeline.ingest sync) + Rule 8 (Error Handling)
- **Domain anchor:** CLAUDE.md § 8 — Fail-Fast / Falhe Claro
- **Evidence:**

  ```ts
  const doc_ids: string[] = [];
  for (const text of SEED_TEXTS) {
    const doc_id = `doc_${createId()}`;
    await pool.query(`INSERT INTO documents ...`);   // <-- no try
    await pipeline.ingest({...});                     // <-- can throw mid-loop
    doc_ids.push(doc_id);
  }
  ```

- **Recommended action:** Wrap the loop in try/catch and rethrow with seed-attempt context:
`throw new Error('seed-corpus failed at doc ${i+1}/${SEED_TEXTS.length}', {cause: e})`.
Optionally use BEGIN/ROLLBACK at the pool level so partial state never persists.


### F-dom-db-1: Handler ALLOWED_OPERATORS surface (`$eq,$gt,$gte,$lt,$lte,$in,$and`) does NOT match
composeFilter's actual surface (`$eq,$ne,$gt,$gte,$lt,$lte,$in,$nin,$and,$or`).
The plan calls this "7-operator MVP" so the NARROWER api surface is INTENTIONAL,
but $ne / $nin / $or are silently rejected at the api boundary even though the
lib composer fully supports them. Surface-mismatch is a future-trap: when R2.1
ships and someone widens the handler allow-list, they may forget that $nin needs
the EC-1 empty-array guard or that $or short-circuits to empty WHERE when all
children are empty (composer line 126).


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 36-44
- **Plan reference:** ADR D3 — 7-operator MVP allow-list (filter surface)
- **Domain anchor:** packages/rag/src/retrievers/filter-composer.ts § composeOperator
- **Evidence:**

  handler: const ALLOWED_OPERATORS = new Set<string>([
    '$eq','$gt','$gte','$lt','$lte','$in','$and']);   // ← 7 ops
  composer: $eq,$ne,$gt,$gte,$lt,$lte,$in,$nin,$and,$or  // ← 10 ops

- **Recommended action:** Add a code comment in retrievals.ts:44 referencing
`packages/rag/src/retrievers/filter-composer.ts` and listing the 3 deferred ops
($ne, $nin, $or) with their R-slice owner. No behavior change needed for r4-api-retrievals.



## LOW findings (7)

### F-xval-4: No new app.test.ts tests were added for the createApp embedder slot
and default fallback. T4.1 plan declares 2 new tests; the slice
commit (4f0e53a) only added retrievals.contract.test.ts. The slot
is exercised indirectly via the retrievals contract test, but the
direct unit-level verification mandated by T4.1 RED is missing.


- **Found by:** review-r4-api-retrievals-cross-validation
- **File:** `packages/api/src/server/app.ts`
- **Plan reference:** T4.1 RED step #1 ("app.test.ts: explicit createApp({embedder: stubEmbedder}) → app uses the stub (verify via mock route)") +
T4.1 RED step #2 ("createApp({}) with OPENAI_API_KEY env unset → uses stub embedder")

- **Evidence:**

  git show 4f0e53a --name-only → no packages/api/src/server/app.test.ts edit.
  Plan T4.1 line 360 declares the file in "Files to edit".
  Plan T4.1 DoD line 391 says "167+ tests GREEN"; close-out commit
  5dd090d reports "173 + 3 todos GREEN" (>167) — so coverage gate
  met numerically, but the specific 2 tests T4.1 RED enumerated do
  not exist as named tests.

- **Recommended action:** Add 2 unit tests to app.test.ts as the plan declared, OR record
in the implementation contract that contract-test coverage of
the same slot is sufficient (the test seam IS exercised, just
from a different angle).


### F-xval-5: Plan describes strategy as "literal union" but implementation uses
`z.enum(['vector', 'keyword', 'hybrid']).default('vector')` which
ACCEPTS keyword/hybrid into the request then rejects post-Zod with
the explicit 501 path. Functionally equivalent and arguably better
(descriptive 501 instead of generic 422 Zod failure), but a small
deviation from the plan wording worth flagging.


- **Found by:** review-r4-api-retrievals-cross-validation
- **File:** `packages/api/src/server/handlers/retrievals.ts`
- **Plan reference:** T2.1 RED test #2 ("501 keyword: ... + body {error: 'strategy_not_implemented', strategy: 'keyword', available: ['vector']}")
vs Plan T2.1 Acceptance Criteria #2 ("Zod schema covers: ... strategy (literal union)")

- **Evidence:**

  retrievals.ts:53 — `strategy: z.enum(['vector', 'keyword', 'hybrid']).default('vector')`.
  Plan T2.1 RED tests #2/#3 expect 501 with `strategy: 'keyword'` field
  echoed back — implementation honors this. Test 2/3 in
  retrievals.contract.test.ts pass.

- **Recommended action:** No code change needed; implementation is better than plan
literally read. Document the choice in the implementation contract
as an intentional refinement of T2.1.


### F-api-7: Handler accepts any Content-Type (or absent one) — `c.req.json()` parses
the body regardless. A client sending `Content-Type: text/xml` with a JSON
body succeeds; the same client sending `Content-Type: application/json`
with XML body returns 400 `invalid_json`. This is inconsistent: either
enforce 415 on non-JSON Content-Type explicitly, or document that the
endpoint is Content-Type-agnostic. Peer handler `documents.ts` has the
same loose stance (line 109-119 `readJsonBody` swallows the parse error
and falls back to `{}` — even MORE loose). Compare to OpenAPI conformance:
a generated SDK will negotiate `application/json`; non-conforming clients
get inconsistent errors.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 107
- **Plan reference:** Plan EC-2 absorbed (whitespace query)
- **Domain anchor:** HTTP RFC 9110 § 8.3 — Content-Type negotiation; 415 Unsupported Media Type
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/retrievals.ts:106-110
  try {
    body = await c.req.json();
  } catch {
    return jsonErr(c, 400, { error: 'invalid_json' });
  }
  ```
  No `c.req.header('content-type')` check upstream.

- **Recommended action:** Add a one-line guard at the top of the handler:
`if (!c.req.header('content-type')?.toLowerCase().includes('application/json')) return jsonErr(c, 415, {error: 'unsupported_media_type', accept: 'application/json'});`
Add a contract test for the 415 path. This is LOW because the current
behavior is not unsafe (still produces JSON errors) — but it IS a small
conformance debt the OpenAPI work (F-api-1) will surface anyway.


### F-dom-dp-1: Handler declares its OWN `RetrievalRequestSchema` (top_k default 5) instead of reusing
lib's `RetrieveParamsSchema` (top_k default 8). The divergence IS intentional per ADR D2
(ROADMAP gate expects 5) and HTTP body uses `collection_id` while lib uses `collection`,
but the two schemas now drift independently — if lib adds a new RetrieveParams field
(e.g., R2.1 keyword params) the handler won't pick it up. Acceptable tactical duplication,
but worth a DRY-debt note in the plan close-out.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 50
- **Plan reference:** ADR D1 (flat body shape) + ADR D2 (top_k default=5)
- **Domain anchor:** packages/rag/src/core/retrieval/retrieve-params.ts § RetrieveParamsSchema
- **Evidence:**

  handler (retrievals.ts:50-58):
    top_k: z.number().int().min(1).max(50).default(5)
  lib (retrieve-params.ts:13):
    top_k: z.number().int().min(0).max(100).default(8)

- **Recommended action:** Add a CHANGELOG note + plan close-out caveat tracking the dual-schema drift.
Consider promoting a shared `HttpRetrieveBodySchema` derived from `RetrieveParamsSchema`
(`.omit({collection}).extend({collection_id: z.string().min(1)})`) in R2.1 when the
strategy enum grows past 'vector'.


### F-dom-dp-3: `buildRetrieveSql` JOINs embeddings WITHOUT filtering by provider/model. Today this is
safe because (a) only ONE embedder per pool deployment and (b) UNIQUE constraint enforces
one embedding per (chunk, provider, model). But the schema ALLOWS multiple embeddings
per chunk across providers — if a future ops swap (e.g., reseed half the corpus with
openai then half with stub) ever lands, retrieval would return mixed scores from
heterogeneous vector spaces and cosine ranking would silently break. Not a defect in this
slice (single-embedder-per-deploy invariant holds), but a latent risk worth ADR
acknowledgement before R2.1 multi-embedder lands.


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/rag/src/retrievers/_internal/build-retrieve-sql.ts` line 50
- **Plan reference:** R0.2 schema (embeddings UNIQUE (chunk_id, provider, model)) + Q7 contract
- **Domain anchor:** insert-chunks-embeddings.ts:65-71 — `ON CONFLICT (chunk_id, provider, model) DO NOTHING`
- **Evidence:**

  ```sql
  FROM embeddings e
    JOIN chunks c ON c.id = e.chunk_id
    JOIN documents d ON d.id = c.document_id
  [WHERE composed filter]   -- no e.provider / e.model predicate
  ```

- **Recommended action:** Either (a) document the single-embedder-per-deploy invariant in CLAUDE.md +
add an integration test asserting a chunks-rows / embeddings-rows 1:1 ratio per
collection, OR (b) add `embedder.provider` + `embedder.model` to the WHERE clause in
R2.1 when multi-embedder becomes plausible. The seed-corpus + production wiring both use
stub-1536 OR openai-text-embedding-3-small-1536, so no current break.


### F-dom-db-2: EC-1 is correctly enforced for `{field: {$in: []}}` and `{$nin: []}` (lines 217-222
throw RetrieverError). But `{$and: []}` and `{$or: []}` silently produce empty WHERE
(composeLogical line 126: `if (nonEmpty.length === 0) return ''`). Semantically
ambiguous — Mongo's `{$and: []}` is true (match-all), `{$or: []}` is false (match-none).
An empty WHERE in this codebase = match-all, which equals Mongo $and semantics but
INVERTS $or semantics. Not exploitable in the 7-op MVP (handler rejects $or), but
becomes a real correctness bug the day someone widens the handler.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/rag/src/retrievers/filter-composer.ts` line 124-128
- **Plan reference:** EC-1 — empty $in / $nin array throws (absorbed)
- **Domain anchor:** composeFilter § composeLogical
- **Evidence:**

  composeLogical lines 124-128:
    const parts = raw.map((child) => composeNode(child, builder, depth + 1));
    const nonEmpty = parts.filter((p) => p.length > 0);
    if (nonEmpty.length === 0) return '';   // ← always match-all

- **Recommended action:** Mirror EC-1 semantics: throw RetrieverError on `{$and: []}` and `{$or: []}` at the
composeLogical boundary. Add a contract test asserting both throw. Out-of-scope for
r4-api-retrievals (handler rejects $or; $and: [] is dishonest but not reachable via
the 7-op MVP). Backlog item: `r4-api-retrievals-followup-empty-logical-array`.


### F-dom-db-3: The api package's `truncateAll()` only TRUNCATEs `collections RESTART IDENTITY
CASCADE`. This works for the current test because chunks.document_id → documents.id
→ collections.id are CASCADE-chained, so the truncate reaches documents + chunks +
embeddings via FK. HOWEVER, the rag package's mirror (`packages/rag/tests/integration/_helpers/db.ts:37`)
explicitly lists all 6 tables (`webhook_deliveries, webhook_endpoints, embeddings,
chunks, documents, collections`). The api shortcut depends on CASCADE working
correctly AND on chunks.collection_id being inferred via documents (it's NOT an FK
— see schema.ts:182 — just a `text` column with NOT NULL). If a future test seeds
a chunk with a `collection_id` pointing to a different (non-cascaded) row, it would
leak across tests. Brittle but currently safe.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/_helpers/db.ts` line 42-45
- **Plan reference:** T5.1 — integration test fixture (setupCleanDb)
- **Domain anchor:** packages/rag/tests/integration/_helpers/db.ts:37 (canonical sibling)
- **Evidence:**

  api/db.ts:44: await pool.query('TRUNCATE TABLE collections RESTART IDENTITY CASCADE');
  rag/db.ts:37: 'TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE'
  schema.ts:182: collection_id: text('collection_id').notNull(),  // ← NO .references()

- **Recommended action:** Align api truncateAll with the rag sibling — explicit table list mirroring 6 tables.
Defensive against future test additions; zero performance cost (TRUNCATE on empty
tables is sub-ms).



## INFO findings (6)

### F-api-8: Plan documents the POST-with-body choice deliberately. The implementation
respects this. NO finding against the implementation — flagging only to
confirm the ADR is consistent and visible. The endpoint IS idempotent in
practice (same body → same results, no server state mutation) but the
verb hides it; caches and CDN layers cannot exploit the read-only nature.
This is a known trade-off in RAG APIs (r2r, Vespa, Weaviate all do the
same — query JSON exceeds practical URL length budget). No action needed
this slice; revisit at SDK generation time (R4.2) whether to expose an
idempotency hint via `Cache-Control: no-cache` response header.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 104
- **Plan reference:** Plan § 'Open Questions resolved' (line 48): 'retrieval is GET-shaped semantically; we use POST for body convenience'
- **Domain anchor:** REST verb semantics + HTTP RFC 9110 § 9 idempotency
- **Evidence:**

  Plan line 48: "POST `/retry` for retrievals (not applicable — retrieval
  is GET-shaped semantically; we use POST for body convenience)"
  Implementation: `app.post('/v1/retrievals', ...)` — consistent.

- **Recommended action:** No action this slice. Optionally add a response header
`Cache-Control: no-store` (since results depend on dynamic chunks +
embedding determinism is not guaranteed across OpenAI model upgrades)
and document the POST-with-body convention in ROADMAP § Princípios so it
transfers to future endpoints (answers, hybrid retrievals).


### F-api-9: NO security regression introduced. The new endpoint is exactly as open
as peers `/v1/collections/*` and `/v1/documents/*` — composition root
registers it unconditionally when a retriever is available, with no
auth/CORS middleware. This is consistent with the slice's explicit
scope-out per ROADMAP § A1 (auth deferred). Confirming the absence of
regression — `/v1/retrievals` does NOT introduce a NEW surface that
future auth would have to retrofit differently from the existing surfaces.


- **Found by:** review-r4-api-retrievals-domain-api-design
- **File:** `packages/api/src/server/app.ts` line 128-138
- **Plan reference:** Plan scope: auth + CORS deferred to backlog `r4-api-auth-baseline`
- **Domain anchor:** Security regression check
- **Evidence:**

  ```ts
  // packages/api/src/server/app.ts:133-138
  if (retriever !== undefined) {
    registerRetrievalsRoutes(app, { collectionsRepo, retriever });
  }
  ```
  No `app.use(authMiddleware)` anywhere; CORS likewise absent across all
  handlers. Confirmed via `grep -rn "app.use\|cors\|auth" packages/api/src/`.

- **Recommended action:** No action this slice. When `r4-api-auth-baseline` lands, the
single chokepoint at composition root (createApp) means a single
`app.use(authVerifier)` line will retrofit all v1 endpoints uniformly.
Architecture is auth-ready.


### F-dom-dp-4: `selectEmbedder` in app.ts is BYTE-IDENTICAL in selection logic to worker-stage-executor.ts
lines 91-95 (`hasOpenAI = (env['OPENAI_API_KEY'] ?? '').length > 0`). Both fall back to
`createStubEmbedder({dimensions: 1536})`. Good — keeps QUERY-time and INGEST-time embedder
provenance aligned (cosine = 1.0 only when same provider+model; UNIQUE idx (chunk, provider,
model) at R0.2). Slight DRY-debt: a shared `selectDefaultEmbedder(env)` helper in
packages/api/src/lib/ would prevent drift if one side changes (e.g., new provider).


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/src/server/app.ts` line 88
- **Plan reference:** ADR D6 (injectable embedder; mirrors worker-stage-executor.ts rc.12 rule)
- **Domain anchor:** packages/api/src/worker-stage-executor.ts:91-95
- **Evidence:**

  app.ts:88-92 vs worker-stage-executor.ts:91-95 (same selection rule, same default dim).

- **Recommended action:** Optional R2.1 polish: extract `selectDefaultEmbedder(env: Record<string,string|undefined>)`
into `packages/api/src/lib/select-embedder.ts` so the rule lives in one place.
Not slice-blocking — defer.


### F-dom-dp-5: Stub embedder is referentially-transparent (pure SHA-256 hash + arithmetic, no shared
mutable state). Both `seedRetrievalCorpus` and `retrievals-pg.integration.test.ts` build
independent `createStubEmbedder({dimensions: 1536})` instances; because the algorithm is
deterministic (same text → same vector), EC-6 cosine=1.0 holds even though the two
embedder objects are distinct. EC-7 Promise.all(5) is safe because the pure stub +
pg.Pool (connection-per-query) introduce no shared mutable state on the JS side. No
defect; documenting to make the invariant explicit in case someone refactors stub to
cache vectors per instance (would break EC-6 across instances).


- **Found by:** review-r4-api-retrievals-domain-data-pipeline
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 50
- **Plan reference:** EC-6 (cosine = 1.0 self-similarity) + EC-7 (concurrency safety)
- **Domain anchor:** stub-embedder.ts:33-55 (seededVector is pure — no closure mutation)
- **Evidence:**

  seed-corpus.ts:50  embedder = createStubEmbedder({ dimensions: 1536 });  // instance A
  retrievals-pg.integration.test.ts:40  embedder = createStubEmbedder({ dimensions: 1536 });  // instance B
  Pure-function determinism guarantees A.embed(t) === B.embed(t) elementwise.

- **Recommended action:** Add a comment to stub-embedder.ts:65 reinforcing "MUST remain pure — no per-instance
caching" to protect EC-6 across the corpus-vs-query embedder boundary.


### F-dom-db-4: The Goal-gate integration test does NOT `SET enable_seqscan = off` before running
the retrieval query. With only 5 chunks, the Postgres planner will use a sequential
scan (HNSW kicks in around ~1000 rows). So this test does NOT prove HNSW index is
wired correctly end-to-end through the api handler. R1.4 has a dedicated HNSW
hostile-planner test (`vector-retriever.integration.test.ts:369: SET LOCAL
enable_seqscan = off`) that already covers the index-correctness contract. The api
integration test is a Goal-SMART proof (the api delegates correctly + ScoredChunk
shape round-trips), NOT a HNSW-correctness proof. Plan should explicitly cite the
R1.4 hostile-planner test as the upstream HNSW gate.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/retrievals-pg.integration.test.ts` line 33-99
- **Plan reference:** Goal SMART — 5 chunks seeded, top-5 with score > 0.7
- **Domain anchor:** packages/rag/tests/integration/retrievers/vector-retriever.integration.test.ts:262-369
- **Evidence:**

  r4-api retrievals-pg test: zero `SET enable_seqscan` calls; 5 seeded chunks → seqscan plan
  r1.4 vector-retriever test (canonical HNSW proof): `await client.query('SET LOCAL enable_seqscan = off');`

- **Recommended action:** Add a one-line comment in retrievals-pg.integration.test.ts referencing
`packages/rag/tests/integration/retrievers/vector-retriever.integration.test.ts`
as the HNSW-correctness upstream gate. NO new test needed (R1.4 already covers it;
duplicating here violates DRY). Optionally add an HNSW-via-handler test at R2.1
time when the corpus naturally grows beyond seqscan threshold.


### F-dom-db-5: seed-corpus INSERT column list matches R0.2 schema exactly (14 columns including
sha256_hash sentinel `sha-${doc_id}` + idempotency_key NULL). Verified against
schema.ts lines 63-131. The `sha256_hash: 'sha-${doc_id}'` choice is a non-empty
arbitrary marker (NOT the sentinel `''` default that excludes from dedupe), so
these test fixtures DO participate in the partial unique index `documents_collection_sha256_unique`.
Since `${doc_id}` is a cuid2 (always unique), no collision risk; but the choice
means re-running this seed inside the same test (without truncate) would 23505 on
identical `${doc_id}`. Acceptable — `setupCleanDb` runs `beforeEach`.


- **Found by:** review-r4-api-retrievals-domain-database
- **File:** `packages/api/tests/integration/_helpers/seed-corpus.ts` line 71-77
- **Plan reference:** Q7 BREAKING (rc.12) — caller owns documents row creation
- **Domain anchor:** packages/rag/src/vectorstore/schema.ts § documents
- **Evidence:**

  seed-corpus.ts:74-76: INSERT INTO documents (...sha256_hash, idempotency_key) VALUES (..., $5, NULL)
  schema.ts:95: sha256_hash: text('sha256_hash').notNull().default(''),
  schema.ts:123-125: sha256Unique partial idx WHERE sha256_hash != ''

- **Recommended action:** None — schema match is correct. Add a 1-line comment in seed-corpus.ts noting that
`sha-${doc_id}` is a NON-sentinel marker (intentional), to spare future readers
from re-discovering the sentinel-default convention.



## Handoff decision

Implementation has BLOCKER and/or > 2 HIGH findings. Loop back to `/implement` to address.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-retrievals-2026-06-07/architecture.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/review-r4-api-retrievals-cross-validation.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/review-r4-api-retrievals-domain-api-design.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/review-r4-api-retrievals-domain-data-pipeline.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/review-r4-api-retrievals-domain-database.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/tests.md`
- `.claude/agents/review-r4-api-retrievals-2026-06-07/wiring.md`
