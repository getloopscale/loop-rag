# Blueprint: R1.5 Pipeline orchestrator (ingest + query + answer)

> **Version 1.0 BLUEPRINT_COMPLETE** — Synthesizes the orchestration shape, LlmProvider interface contract, and e2e test pattern for R1.5 by investigating r2r (Python deep RAG orchestrator with provider injection) and supavec (TypeScript controller-shape RAG using Vercel AI SDK — rejected per CLAUDE.md #6) plus prior_art on OpenAI chat completions API + citation extraction algorithms. Informs `/to-plan r1-5-pipeline-orchestrator` for the implementation slice that lands R1.5 Pipeline orchestrator + LlmProvider DIP + 2 factories MVP (stub + openai).

**Slug:** `r1-5-pipeline-orchestrator`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r1-5-pipeline-orchestrator-plan.md` v1.1
**Owner:** paulohenriquevn
**Generated:** 2026-06-04 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

R1.4.x.2 shipped (`v0.0.0-rc.7`, commit `e744b65`) closing all retrieval-side caveats. CLAUDE.md `## Roadmap macro` R1.5 row declares the next slice as `Pipeline orchestrator (ingest + query + answer)` with Goal SMART gate `e2e_assertions_passing >= 3` covering (a) `ingest(file)` returns doc_id + chunk_count > 0, (b) `query(question)` returns top-1 chunk containing answer fact, (c) `answer(question)` returns `answer` + `citations[]` where `citations[0].chunk_id == top-1.id`.

CLAUDE.md pergunta em aberto #6 (LLM provider for answer API) was RESOLVED 2026-06-04 (commit `f22d89e`) via 3 sub-decisions: (a) R1.5 INCLUDES `generateAnswer()` end-to-end (not deferred to R3.1); (b) `LlmProvider` interface (DIP) — pattern mirrors R1.3 Embedders; (c) 2 factories MVP — `createStubLlmProvider` (CI/testes; echo + synthetic citations) + `createOpenAILlmProvider` (production via `openai ^6.41.0` already in optionalDependencies). Vercel AI SDK was REJECTED for consistency arquitetural + citations RAG-specific shape; Anthropic provider DEFERRED to R1.5.x per Rule 11 YAGNI.

## Objective

What this blueprint enables the reader to decide:

> **For R1.5 implementation: (1) the canonical pipeline orchestrator shape — class? function? object with bound methods? — informed by r2r (heavyweight) and supavec (lightweight) precedents; (2) where the `LlmProvider` interface contract should live (`src/llm-providers/types.ts` vs `src/pipeline/types.ts`); (3) the e2e integration test pattern that exercises all 3 Goal SMART gates with a deterministic stub LLM provider; (4) which existing R1.1-R1.4 public exports the orchestrator consumes vs reuses internally.**

---

## Coverage Corner 1 — Integration Tests

> Populated by Q4 (r2r) + Q5 (supavec). Tests corner is mandatory per cycle-discover.md.

### r2r — end-to-end RAG integration test pattern

#### Test shape (CLIENT-DRIVEN HTTP/SDK, not direct service-class)

r2r integration tests use `R2RClient` (Python SDK) hitting a running r2r server at `http://localhost:7272` — they do NOT instantiate `RetrievalService` or `IngestionService` directly. Tests assume the server is up (separate `docker-compose up` step). Verbatim fixtures (`.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py:9-25`):

```python
@pytest.fixture(scope="session")
def config():
    class TestConfig:
        base_url = "http://localhost:7272"
        superuser_email = "admin@example.com"
        superuser_password = "change_me_immediately"
    return TestConfig()

@pytest.fixture(scope="session")
def client(config):
    """Create a client instance and log in as a superuser."""
    client = R2RClient(config.base_url)
    client.users.login(config.superuser_email, config.superuser_password)
    return client
```

#### Two representative scenarios (EC-4 focused-Read)

**1. `test_rag_with_filter`** (`.../test_retrieval.py:74-99`) — AAA shape:

```python
def test_rag_with_filter(client: R2RClient):
    # Arrange: seed doc with unique metadata
    suffix = str(uuid.uuid4())
    client.documents.create(
        raw_text=f"Aristotle was a Greek philosopher, contributions to philosophy were in logic, {suffix}.",
        metadata={"tier": "test"},
    )
    # Act: rag query with filter
    results = client.retrieval.rag(
        query="What were aristotle's contributions to philosophy?",
        rag_generation_config={"stream": False, "max_tokens": 100},
        search_settings={
            "filters": {"metadata.tier": {"$eq": "test"}},
            "use_semantic_search": True,
            "limit": 3,
        },
    ).results
    # Assert: completion present (LOOSE — no fact-content assertion)
    assert results.completion is not None, "RAG response missing 'completion'"
```

**2. `test_agent_rag_tool_usage`** (`.claude/knowledge-base/references/r2r/py/tests/integration/test_agent.py:35-51`) — citation pattern + tool-call assertion:

```python
def test_agent_rag_tool_usage(client, test_collection):
    # Arrange: unique doc with traceable content
    unique_id = str(uuid.uuid4())
    unique_content = f"Quantum entanglement is a physical phenomenon that occurs when pairs of particles interact. {unique_id}"
    doc_id = client.documents.create(raw_text=unique_content).results.document_id
    # Act: agent forced to use RAG tool
    response = client.retrieval.agent(
        message={"role": "user", "content": "According to the document, what is quantum entanglement? You must use the search_file_knowledge tool."},
        rag_tools=["search_file_knowledge"],
        rag_generation_config={"stream": False, "max_tokens_to_sample": 150},
    )
    # Assert: citations[].payload.document_id matches seeded doc + tool_calls includes search_file_knowledge
    assert "citations" in response.results.messages[-1].metadata, "Response should contain citations"
    assert len(response.results.messages[-1].metadata["citations"]) > 0
    assert str(doc_id) == response.results.messages[-1].metadata["citations"][0]["payload"]["document_id"]
    assert str("search_file_knowledge") == response.results.messages[-1].metadata["tool_calls"][-1]["name"]
    # Clean up
    client.documents.delete(id=doc_id)
```

#### r2r citation envelope (verbatim from test assertions)

```
response.results.messages[-1].metadata = {
  "citations": [
    {"payload": {"document_id": "...", "...": "..."}},
    ...
  ],
  "tool_calls": [
    {"name": "search_file_knowledge", "...": "..."},
    ...
  ],
}
```

Citations are NESTED under `metadata.citations[].payload.document_id` — payload-shaped envelope, NOT a flat `{chunk_id, text, score}` shape.

#### LLM mocking — NONE

r2r tests hit REAL LLM (OpenAI / Anthropic / LiteLLM) via the running server. No stub provider, no LLM mock. Tests rely on natural-language assertions: `assert "Aristotle" in response...content` (test_agent_basic_response `.../test_agent.py:12`) OR loose `assert ... is not None`. This is the OPPOSITE of what our Goal SMART gate (c) requires — we need DETERMINISTIC e2e tests.

#### Implications for R1.5 e2e test pattern

| Dimension | r2r pattern | R1.5 target pattern |
|---|---|---|
| Test framework | pytest | vitest (already in use R0.x-R1.4) |
| Driver | `R2RClient` HTTP SDK | Direct method calls on `createAnswerPipeline(deps)` (lib-pure) |
| Server requirement | running `localhost:7272` | NONE (lib-internal) |
| Auth | superuser login | NONE (no multi-tenant in R1.5) |
| Fixtures | `client` session-scope | `setupCleanDb` + `getPool` + `makeChunkRow` factories (R0.3 helpers — REUSE) |
| LLM mocking | NONE — live LLM | `createStubLlmProvider` — DETERMINISTIC (our advantage; we own LlmProvider DIP) |
| Citation assertion shape | `metadata.citations[].payload.document_id` | `citations[0].chunk_id` (flat) per Goal SMART gate (c) |
| Multi-turn | conversation_id threading | OUT OF SCOPE for R1.5 baseline (R3.x future) |

**Borrow:** AAA structure (Arrange = `client.documents.create(...)` analog = `seedCorpus(pool, ...)`; Act = `rag(...)` analog = `pipeline.answer(...)`; Assert = citation envelope check).
**Reject:** HTTP client driver + running-server requirement + live LLM.
**Invent (R1.5-specific):** `createStubLlmProvider` echo + synthetic citations factory; e2e test seeds 3-5 chunks, queries with stub LLM, asserts top-1 citation chunk_id matches seeded fact-chunk.

### supavec — RAGAS evaluation pattern

#### RAGAS metrics chosen (verbatim)

`.claude/knowledge-base/references/supavec/eval/evaluate_rag_with_ragas.py:160`:

```python
result = evaluate(
    dataset=evaluation_dataset,
    metrics=[LLMContextRecall(), Faithfulness(), FactualCorrectness()],
    llm=evaluator_llm,
)
```

| Metric | What it measures | Source |
|---|---|---|
| `LLMContextRecall` | Fraction of REFERENCE answer's claims that retrieved contexts support | `ragas.metrics` import line 5 |
| `Faithfulness` | Fraction of GENERATED answer's claims grounded in retrieved contexts | `ragas.metrics` import line 5 |
| `FactualCorrectness` | F1-like comparison of generated answer vs reference | `ragas.metrics` import line 5 |

#### Dataset shape

Each evaluation sample is a 4-tuple (`.../evaluate_rag_with_ragas.py:130-137`):

```python
dataset.append({
    "user_input": query,
    "retrieved_contexts": retrieved_contexts,  # from /search endpoint
    "response": response,                       # from /chat endpoint
    "reference": reference,                     # human-curated ground truth
})
```

10 sample queries are hardcoded (`.../evaluate_rag_with_ragas.py:76-87`) — all about indoor radon measurements in Chiang Mai. Pairs with 10 expected_responses (line 89-100). Specific to a single test corpus (`FILE_ID` env var).

#### Evaluator LLM (LLM-as-judge)

`gpt-4o-mini` wraps via `LangchainLLMWrapper(ChatOpenAI(model="gpt-4o-mini"))` (`.../evaluate_rag_with_ragas.py:152-153`). RAGAS metrics use the evaluator LLM to JUDGE whether claims are supported — non-deterministic + expensive (10 queries × 3 metrics × LLM calls each ≈ 30+ OpenAI calls per eval run).

#### CI workflow (verbatim)

`.claude/knowledge-base/references/supavec/.github/workflows/rag-evaluation.yml:1-69`:

- **Trigger**: PRs touching `packages/api/**`, `eval/**`, or the workflow file itself (line 5-9)
- **Setup**: Python 3.11 + cache pip deps (line 19-30)
- **Env required**: `SUPAVEC_BASE_URL`, `SUPAVEC_API_KEY`, `OPENAI_API_KEY`, `FILE_ID` — all from GitHub secrets (line 39-43)
- **Execution**: `python evaluate_rag_with_ragas.py > evaluation_results.txt 2>&1` (line 46)
- **Upload artifact**: `rag-evaluation-results-{PR#}.txt` retained 30 days (line 48-54)
- **Pass criteria** (line 56-69): GREP-based — fails on `"Error during RAGAS evaluation"`; passes on `"RAG EVALUATION RESULTS"`; warns otherwise. **NO quantitative threshold** — eval scores are uploaded for human review, not enforced.

#### EC-7 ambiguity note (verbatim, no over-claim)

RAGAS is **Python** in a **TypeScript** repo. Possible interpretations:

| Interpretation | Evidence |
|---|---|
| (a) supavec prefers Python for eval tooling | NONE — no statement in repo confirms this |
| (b) RAGAS is Python-only; convenience choice | RAGAS framework imports (`from ragas import ...`) ARE Python-only; no JS port exists at supavec authoring time. Eval script uses `requests` (Python HTTP client) to call Supavec API (TypeScript Express) — interop bridge. |
| (c) Eval runs out-of-CI; Python just happens | REFUTED — workflow file exists at `.github/workflows/rag-evaluation.yml` and runs in PR CI |

**Honest verdict (EC-7 absorbed):** ambiguous between (a) and (b). RAGAS being Python-only is FACT; whether supavec ACTIVELY prefers Python for eval (vs accepting RAGAS-imposed Python) is NOT established by the evidence. **DO NOT claim "supavec prefers Python eval".**

#### R1.5 mapping to `e2e_assertions_passing >= 3` Goal SMART gate

| Goal SMART gate (R1.5) | RAGAS analog | R1.5 baseline choice |
|---|---|---|
| (a) `ingest(file)` returns doc_id + chunk_count > 0 | NOT a RAGAS metric (RAG eval assumes ingest done) | Direct call assertion: `expect(result.docId).toMatch(/^doc_/); expect(result.chunkCount).toBeGreaterThan(0)` |
| (b) `query(question)` returns top-1 chunk containing answer fact | Closest to `LLMContextRecall` (but deterministic): top-1 must contain seeded fact substring | Direct: `expect(top1.text).toContain(SEEDED_FACT)` — no LLM-as-judge |
| (c) `answer(question)` returns `answer` + `citations[]` with `citations[0].chunk_id == top-1.id` | RAGAS has no equivalent — citations[].chunk_id mapping is OUR domain | Direct: `expect(citations[0].chunk_id).toBe(top1.id)` |

**Reservation status:** R1.5 uses DETERMINISTIC top-1 + chunk_id assertions (above table). Full RAGAS suite (LLMContextRecall + Faithfulness + FactualCorrectness with LLM-as-judge) DEFERRED to R2.3 Evaluation harness per CLAUDE.md Roadmap. Rule 11 YAGNI — R1.5 cannot afford 30+ OpenAI calls per CI run; deterministic stub-LLM is the right baseline.

---

## Coverage Corner 2 — Dependencies

### Cross-project LLM dependency comparison

#### r2r (Python — `.claude/knowledge-base/references/r2r/py/pyproject.toml`)

| Dep | Version | Location | Citation |
|---|---|---|---|
| `openai` | `>=1.99.0` | **REQUIRED production** (line 20) | `.../r2r/py/pyproject.toml:20` |
| `tiktoken` | `>=0.8.0,<0.9.0` | REQUIRED production (line 24) | `.../r2r/py/pyproject.toml:24` |
| `anthropic` | `>=0.49.0` | Optional `core` extra (line 39) | `.../r2r/py/pyproject.toml:39` |
| `litellm` | `>=1.69.3` | Optional `core` extra (line 58) | `.../r2r/py/pyproject.toml:58` |
| `google-genai` | `>=0.6.0,<0.7.0` | Optional `core` extra (line 55) | `.../r2r/py/pyproject.toml:55` |
| `mistralai` | `>=1.5.2` | Optional `core` extra (line 60) | `.../r2r/py/pyproject.toml:60` |

r2r treats `openai` as MUST-HAVE for the lib to function (not optional). Other providers (Anthropic, LiteLLM, Google, Mistral) live in the optional `core` extra. Users opt in by installing `r2r[core]`. r2r does NOT use Vercel AI SDK.

#### supavec (TypeScript — `.claude/knowledge-base/references/supavec/packages/api/package.json`)

| Dep | Version | Location | Citation |
|---|---|---|---|
| `ai` | `^4.2.9` | REQUIRED production (line 22) | `.../supavec/packages/api/package.json:22` |
| `@ai-sdk/google` | `^1.2.4` | REQUIRED production (line 15) | `.../supavec/packages/api/package.json:15` |
| `langchain` | `0.3.8` | REQUIRED production (line 27) | `.../supavec/packages/api/package.json:27` |
| `@langchain/community` | `0.3.22` | REQUIRED production (line 16) | `.../supavec/packages/api/package.json:16` |
| `@langchain/openai` | `^0.3.16` | REQUIRED production (line 17) | `.../supavec/packages/api/package.json:17` |
| `openai` (direct) | NOT PRESENT | — | (no direct dep — transitive via langchain) |
| `anthropic` | NOT PRESENT | — | — |

`.claude/knowledge-base/references/supavec/apps/web/package.json`:

| Dep | Version | Location |
|---|---|---|
| `@ai-sdk/openai` | `^1.1.5` | REQUIRED production (line 20) |
| `@ai-sdk/react` | `^1.1.17` | REQUIRED production (line 21) |
| `ai` | `^4.1.45` (different version than API!) | REQUIRED production (line 47) |

supavec carries Vercel AI SDK in BOTH api + web with DIFFERENT versions (`^4.1.45` vs `^4.2.9`) — version drift risk in a monorepo. langchain is heavyweight: 3 separate `@langchain/*` packages + the umbrella `langchain` itself.

#### TheoRag current state (for R1.5 strategy comparison)

| Dep | Version | Location | Reference |
|---|---|---|---|
| `openai` | `^6.41.0` | `optionalDependencies` (R1.3 ADR D5) | `package.json` |
| `tiktoken` | `^1.0.22` | REQUIRED production | R1.2 |
| `pgvector` | `^0.2.1` | REQUIRED production | R1.4.x |
| `drizzle-orm` | `^0.45.0` | REQUIRED production | R0.2 |

NO `anthropic`, NO `ai` (Vercel SDK), NO `langchain`, NO `@langchain/*`, NO `mistralai`, NO `google-genai`.

#### R1.5 dependency strategy

| Question | Decision |
|---|---|
| Add `openai` as REQUIRED for R1.5 (matches r2r)? | **NO** — keep in `optionalDependencies` (R1.3 ADR D5). `createStubLlmProvider` runs zero-dep; only `createOpenAILlmProvider` needs `openai` and consumers opt in by having `openai` already installed for embedders. Consistent with R1.3 pattern. |
| Add `anthropic`? | **NO** — DEFERRED to R1.5.x per CLAUDE.md #6 resolution (Rule 11 YAGNI; zero current consumer). |
| Add `ai` (Vercel)? | **NO** — REJECTED per CLAUDE.md #6 + Q3 cost-of-rejection analysis. |
| Add `langchain` family? | **NO** — TheoRag owns its loader/chunker/embedder/retriever pipeline (R1.1-R1.4 shipped). langchain abstraction would force a competing pipeline shape. |
| Bump `openai` version above R1.3's `^6.41.0`? | **NO change** — already at `^6.41.0`. Chat completions API has been stable since v4.x; no version bump needed for R1.5. |

**Net: R1.5 introduces ZERO new dependencies.** Pure code addition using existing `openai ^6.41.0` (chat completions API) + existing R1.4 retriever + R1.3 embedder.

---

## Coverage Corner 3 — Tools

> **DEFERRED per cycle-discover.md v1.1 D5 DEFER-CORNER convention.**
>
> Rationale: TheoRag is a lib-pure project — no docker-compose nor dev infra introduced by R1.5 (uses existing `docker-compose.yaml` from R0.x). Q3 (techniques) includes inline Grep for compose paths in supavec / r2r as comparative side-data within the techniques investigation, but no dedicated Q is justified per the budget cap (5-10 Qs total). Tools corner explicitly deferred until a dedicated tools-shaped slice arises (e.g., R4.x platform / R4.5 cloud runtime).
>
> No subsection content required by halt-condition (c) when explicit DEFER-CORNER marker is present.

---

## Coverage Corner 4 — Techniques

### Q1 — r2r ingest orchestration pipeline shape

**Architectural split: service + workflow factory (NOT orchestrator inside service).** `IngestionService` is a class that EXPOSES the pipeline steps as ASYNC GENERATOR methods, with provider injection via constructor (`.claude/knowledge-base/references/r2r/py/core/main/services/ingestion_service.py:42-52`):

```python
class IngestionService:
    def __init__(self, config: R2RConfig, providers: R2RProviders) -> None:
        self.config = config
        self.providers = providers  # carries database, embedding, ingestion, file providers
```

The orchestrator is a CLOSURE FACTORY in `simple_ingestion_factory(service)` at `.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py:25` that returns an inner `async def ingest_files(input_data)` coroutine wiring the steps in order. This split means:

- The SERVICE knows HOW to do each step (provider calls, error wrapping).
- The WORKFLOW knows the ORDER + STATUS TRANSITIONS (PARSING → AUGMENTING → EMBEDDING → STORING → SUCCESS).

#### Service method signatures (6 entries) — verbatim from r2r

| # | Method | Path:line | Signature (Python) | Return type |
|---|---|---|---|---|
| 1 | `ingest_file_ingress` | `.../ingestion_service.py:54` | `async def ingest_file_ingress(self, file_data: dict, user: User, document_id: UUID, size_in_bytes, metadata: Optional[dict] = None, version: Optional[str] = None, *args, **kwargs) -> dict` | `dict` (sync result; pre-ingest validation) |
| 2 | `parse_file` | `.../ingestion_service.py:216` | `async def parse_file(self, document_info: DocumentResponse, ingestion_config: dict | None) -> AsyncGenerator[DocumentChunk, None]` | async generator |
| 3 | `augment_document_info` | `.../ingestion_service.py:293` | `async def augment_document_info(self, document_info: DocumentResponse, chunked_documents: list[dict]) -> None` | None (mutates document_info) |
| 4 | `embed_document` | `.../ingestion_service.py:338` | `async def embed_document(self, chunked_documents: list[dict], embedding_batch_size: int = 8) -> AsyncGenerator[VectorEntry, None]` | async generator |
| 5 | `store_embeddings` | `.../ingestion_service.py:425` | `async def store_embeddings(self, embeddings: Sequence[dict | VectorEntry], storage_batch_size: int = 128) -> AsyncGenerator[str, None]` | async generator (yields storage status) |
| 6 | `finalize_ingestion` | `.../ingestion_service.py:526` | `async def finalize_ingestion(self, document_info: DocumentResponse) -> None` | None |

#### Ordered DAG (the workflow's actual call sequence)

`.claude/knowledge-base/references/r2r/py/core/main/orchestration/simple/ingestion_workflow.py:26-91`:

```
parse_ingest_file_input(input_data)            # IngestionServiceAdapter.parse_ingest_file_input (validation)
  ↓
create_document_info_from_file(...)            # sync DocumentInfo
  ↓
update_document_status(... , PARSING)          # broadcast
  ↓
parse_file(document_info, ingestion_config)    # async-generator → list[DocumentChunk]
  ↓
update_document_status(... , AUGMENTING)
  ↓ (optional, gated by config.ingestion.skip_document_summary)
augment_document_info(document_info, extractions)
  ↓
update_document_status(... , EMBEDDING)
  ↓
embed_document(extractions)                    # async-generator → list[VectorEntry]
  ↓
update_document_status(... , STORING)
  ↓
store_embeddings(embeddings)                   # async-generator → exhausted via `async for _ in ...`
  ↓
finalize_ingestion(document_info)
  ↓
update_document_status(... , SUCCESS)
  ↓
(collection assignment side-effects: _ensure_collections_exists + assign_document_to_collection_relational)
```

#### Error model

`R2RException` (`.claude/knowledge-base/references/r2r/py/core/main/services/ingestion_service.py:73-119`) for client-side validation errors (status_code=400/409). `R2RDocumentProcessingError` (`.../ingestion_service.py:244-291`) wraps processing exceptions with `document_id` + `error_message` context + preserves original `cause` via `from e` — mirror of our `LoaderError`/`ChunkerError`/`EmbedderError` shape per Inquebrável Rule 8.

#### Observability hooks

- `update_document_status(document_info, status)` is the only side-channel observability — emits to `documents_handler` in the DB. Status enum: `PARSING / AUGMENTING / EMBEDDING / STORING / SUCCESS / FAILED` (`IngestionStatus`).
- No tracing spans; no metrics emission. Logger only (`logger = logging.getLogger()`).

#### R1.5 implications (for ADR synthesis later)

- **Two-class shape (service + workflow factory)** is heavier than TheoRag lib-pure context warrants. For our lib: collapse into a SINGLE orchestrator function or class with bound providers (R1.4 `createVectorRetriever` pattern). R1.5 doesn't need status broadcast (no DB-status persistence in lib scope; consumer's job).
- **Provider composition via `R2RProviders` object** is r2r's analog of our injected `Embedder`/`Retriever`/etc. Our orchestrator likely takes them as object: `createPipeline({loader, chunker, embedder, retriever, llmProvider})`.
- **Async-generator return types** (`AsyncGenerator[VectorEntry, None]`) for streaming match our existing `AsyncIterable<LoadedChunk>` from R1.1 + `AsyncIterable<ChunkedFragment>` from R1.2 + `embedBatch` from R1.3. R1.5 can preserve the AsyncIterable shape end-to-end for streaming readiness (R3.3 future).

### Q2 — r2r AgentFactory + LlmProvider injection + binding-point analysis

#### (a) Verbatim r2r observations

**AgentFactory.create_agent** (`.claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py:60-245`) is a `@staticmethod` factory that returns one of 8 concrete agent classes based on `mode` ("rag" / "research"), `is_streaming = generation_config.stream`, and `use_xml_format` flags. Verbatim signature:

```python
@staticmethod
def create_agent(
    mode: Literal["rag", "research"],
    database_provider,
    llm_provider,
    config,  # AgentConfig
    search_settings,  # SearchSettings
    generation_config,  # GenerationConfig
    app_config,  # AppConfig
    knowledge_search_method,
    content_method,
    file_search_method,
    max_tool_context_length: int = 32_768,
    rag_tools: Optional[list[str]] = None,
    research_tools: Optional[list[str]] = None,
    tools: Optional[list[str]] = None,  # deprecated
):
```

**RetrievalService.__init__** (`.../retrieval_service.py:248-257`) — does NOT bind `llm_provider` as a direct attribute. Just stores composite `providers` object:

```python
class RetrievalService(Service):
    def __init__(self, config: R2RConfig, providers: R2RProviders):
        super().__init__(config, providers)
```

**RetrievalService.completion** (`.../retrieval_service.py:963-975`) accesses LLM via composite namespace `self.providers.llm`:

```python
async def completion(self, messages: list[dict], generation_config: GenerationConfig, *args, **kwargs):
    return await self.providers.llm.aget_completion(
        [message.to_dict() for message in messages],
        generation_config, *args, **kwargs,
    )
```

**RetrievalService.rag** (`.../retrieval_service.py:985-1003+`) is the top-level RAG entry — orchestrates search + LLM call internally without re-accepting `llm_provider`:

```python
async def rag(
    self,
    query: str,
    rag_generation_config: GenerationConfig,
    search_settings: SearchSettings = SearchSettings(),
    system_prompt_name: str | None = None,
    task_prompt_name: str | None = None,
    include_web_search: bool = False,
    **kwargs,
) -> Any:
    """A single RAG method that can do EITHER a one-shot synchronous RAG or
    streaming SSE-based RAG, depending on rag_generation_config.stream."""
```

**R2RRAGAgent.__init__** (`.claude/knowledge-base/references/r2r/py/core/agent/rag.py:115-162`) — `llm_provider` typed as discriminated union of 4 concrete classes:

```python
class R2RRAGAgent(RAGAgentMixin, R2RAgent):
    def __init__(
        self,
        database_provider: DatabaseProvider,
        llm_provider: (
            AnthropicCompletionProvider
            | LiteLLMCompletionProvider
            | OpenAICompletionProvider
            | R2RCompletionProvider
        ),
        config: RAGAgentConfig,
        ...
    ):
        R2RAgent.__init__(self, database_provider=..., llm_provider=llm_provider, ...)
```

Agent base class (inherited via `R2RAgent.__init__` at line 139-145) binds `llm_provider` as instance attribute — usage proven by RAGAgentMixin pattern.

#### (b) Binding-point analysis (EC-2 absorbed)

| Layer | How llm_provider is held | Pattern |
|---|---|---|
| `RetrievalService` | Composite namespace `self.providers.llm` (no direct attribute) | Construtor-bound via providers object |
| `R2RRAGAgent` (+ siblings) | Direct instance attribute `self.llm_provider` (set via base class) | Construtor-bound (direct) |
| `AgentFactory.create_agent` | Static parameter (not stored) | Per-call (factory passes to agent constructor) |

**Takeaway for R1.5:** the orchestrator class (analog to `RetrievalService` + `R2RRAGAgent`) should be **construtor-bound** — `createPipeline({llmProvider})` returns object that calls `this.llmProvider.generate(...)` inside `.answer()`. Per-call binding (passing `llmProvider` to each `.answer()` call) would force test harness to thread it everywhere — verbose + violates R1.4 `createVectorRetriever` precedent.

#### (c) Inferred TypeScript proposal (EC-5 absorbed — INSPIRATION not direct-port)

Python's duck-typed discriminated union (4 concrete provider classes) doesn't map 1-to-1 to TypeScript. R1.5 should declare a SINGLE `LlmProvider` interface (consistent with R1.3 Embedders precedent). Inferred shape:

```ts
// src/llm-providers/types.ts (PROPOSAL — not direct port of r2r)
export interface LlmProvider {
  generate(messages: Message[], opts?: GenerateOptions): Promise<LlmResponse>;
  // Streaming hooks DEFERRED per Rule 11 YAGNI (R3.3 future)
}

export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmResponse {
  text: string;
  usage?: { promptTokens: number; completionTokens: number };
}

export class LlmProviderError extends Error { /* mirror EmbedderError */ }
```

R1.5 Pipeline class:

```ts
// src/pipeline/answer.ts (PROPOSAL)
export function createAnswerPipeline(deps: {
  retriever: Retriever;
  llmProvider: LlmProvider;
  // ... loader/chunker/embedder for ingest side
}): AnswerPipeline {
  return {
    async answer(question: string, opts?: AnswerOptions): Promise<Answer> {
      const chunks = await deps.retriever.retrieve({ query: question, top_k: 5, ... });
      const messages = buildMessages(question, chunks);
      const result = await deps.llmProvider.generate(messages);
      return { text: result.text, citations: extractCitations(result.text, chunks) };
    },
  };
}
```

The `LlmProvider` interface goes to `src/llm-providers/types.ts` (consistent with R1.3 Embedders' `src/embedders/types.ts`); Pipeline class goes to `src/pipeline/answer.ts`. Subpath exports `@usetheo/rag/llm-providers` + `@usetheo/rag/pipeline` per CLAUDE.md "Decisões travadas" row.

### Q3 — supavec controller-shape pipeline + Vercel AI SDK API surface

> Per CLAUDE.md #6 resolved 2026-06-04, AI SDK was rejected by project owner; Q3 here documents honest comparison NOT re-litigation.

#### Controller-shape (verbatim observations)

Each supavec endpoint is a self-contained Express handler function — NO shared orchestrator class, NO provider injection layer. Each controller instantiates its OWN dependencies inline at request time:

| Controller | Path | Pattern |
|---|---|---|
| `chat` | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/chat.ts:12-169` | `export const chat = async (req, res) => { vectorStore = new SupabaseVectorStore(...); similaritySearchResults = await vectorStore.similaritySearch(...); generateText({model: google("gemini-2.0-flash"), prompt})` |
| `search` | `.../controllers/search.ts:114` | Same inline instantiation; `similaritySearchWithScore(query, k)` |
| `embeddings` (getEmbeddings) | `.../controllers/embeddings.ts:107-151` | Same — `vectorStore.similaritySearchWithScore(query, k)` for re-embedding |
| `uploadFile` | `.../controllers/upload-file.ts:34, 117-128` | `new PDFLoader(tempFilePath); documents = await loader.load(); splitter = new RecursiveCharacterTextSplitter(...)` |

**Architectural takeaway:** supavec is a thin HTTP wrapper around langchain + Vercel AI SDK + Supabase. There is NO `Pipeline` class. Each endpoint composes the same building blocks inline (langchain `OpenAIEmbeddings`, langchain `SupabaseVectorStore`, AI SDK `generateText`). Heavy LangChain reliance — supavec is effectively a "langchain-as-pipeline" deployment, not a custom orchestrator.

#### Vercel AI SDK API surface used (verbatim)

`.../chat.ts:9` imports: `import { generateText, pipeDataStreamToResponse, streamText } from "ai";`

Plus `.../chat.ts:8`: `import { google } from "@ai-sdk/google";` — provider adapter for Google Gemini.

**Non-streaming path** (`.../chat.ts:127-132`):

```ts
const { text: answer } = await generateText({
  model: google("gemini-2.0-flash"),
  prompt,
  temperature: 0.1,
  maxTokens: 1024,
});
```

**Streaming path** (`.../chat.ts:77-122`):

```ts
pipeDataStreamToResponse(res, {
  execute: async (dataStream) => {
    dataStream.writeData({ status: "initialized", timestamp: Date.now() });
    const result = streamText({
      model: google("gemini-2.0-flash"),
      prompt,
      temperature: 0.1,
      maxTokens: 1024,
    });
    result.mergeIntoDataStream(dataStream);
    await result.consumeStream();
    dataStream.writeData({ status: "completed", timestamp: Date.now() });
  },
  onError: (error) => { ... },
});
```

AI SDK API shape observed:
- `generateText({model, prompt, temperature, maxTokens}) → Promise<{text}>` — terse, options-bag
- `streamText({model, ...}) → StreamingResult` with `.mergeIntoDataStream()` + `.consumeStream()` helpers
- `pipeDataStreamToResponse(res, {execute, onError})` — Express-aware wrapper for SSE streaming
- `model = google("gemini-2.0-flash")` — provider call returns model handle, not a session

#### Citation extraction in supavec

**There is no structured citation extraction.** `.../chat.ts:140-143` returns:

```ts
const apiResponse = { success: true, answer };
```

`answer` is the raw LLM text. The retrieved chunks (`similaritySearchResults`) are merged into the prompt context (`.../chat.ts:45-47`):

```ts
const context = similaritySearchResults.map((doc) => doc.pageContent).join("\n\n");
```

But the response has NO `citations[]` array, NO `chunk_id` mapping, NO source attribution. The system prompt asks for a single declarative sentence (`.../chat.ts:51-75`) — designed for QA answers, not RAG provenance. This is a meaningful gap: supavec does NOT achieve our Goal SMART gate (c) "`citations[0].chunk_id == top-1.id`".

#### Cost-of-rejection analysis (per ADR D5 — EC-6 anti-relitigation)

**What we'd gain by adopting Vercel AI SDK:**
- Multi-provider out-of-the-box (`@ai-sdk/google`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, etc. — one import per provider, same `generateText` API)
- Built-in streaming primitives (`streamText`, `pipeDataStreamToResponse`) — relevant for R3.3 future streaming gate
- Less code to write per provider (no `_internal/execute-with-backoff.ts` retry equivalent — AI SDK has its own)

**What motivated rejection (re-validates #6):**
- AI SDK's API surface optimizes for chat completion + tool calling — does NOT structure citations (proven by supavec gap above). Our RAG-specific Goal SMART gate (c) requires citations[] mapping; AI SDK forces us to layer custom extraction on top regardless of provider — same code as if we owned `LlmProvider`.
- AI SDK is a non-trivial dep (Vercel's bundle + provider sub-packages). `openai ^6.41.0` is already in optionalDependencies (R1.3) — using it directly costs zero new deps for the OpenAI provider; adding AI SDK is a dep paralela.
- Coupling to AI SDK's API shape — version churn would force migration; owning `LlmProvider` interface insulates R1.5+ from upstream changes (R1.4 ParamBuilder pattern precedent).
- Inconsistency with R1.3 Embedders DIP pattern — adopting AI SDK for LLM but custom `Embedder` interface for embeddings is asymmetric.

**Verdict (EC-6 anti-relitigation lock):** AI SDK rejection per CLAUDE.md #6 is RE-VALIDATED by Q3 evidence. supavec's controller-shape + AI SDK reliance does NOT structurally close our citations Goal SMART gate. R1.5 must implement `LlmProvider` interface + own citation extraction (Q8 next). Recommendations for #6 reversal require strategic review with the owner, NOT a blueprint addendum.

#### Architectural takeaway for R1.5

supavec's INLINE provider instantiation (`new SupabaseVectorStore(new OpenAIEmbeddings(...))` inside each handler) is a near-anti-pattern for a lib — R1.5 should NOT replicate this. Each invocation re-instantiates clients, re-pays connection setup, re-tokenizes prompts. r2r's provider-bound class shape (Q1+Q2 evidence) is the correct precedent for TheoRag's lib-pure context. Use supavec only as a NEGATIVE example of "what happens when there's no orchestrator abstraction".

---

## Coverage Corner 5 — Prior_art (cycle-discover.md v1.1)

### Q7 — Canonical OpenAI chat completions API contract

Snapshot at `.claude/knowledge-base/discoveries/snapshots/r1-5-pipeline-orchestrator/9cc0f638d82017c918432d76b5a0b9f6f09d9077fcfe46473172727615c867f2.md`.

Source: `github.com/openai/openai-node` pinned at `v6.41.0` (R1.3 ADR D5 lock — `openai ^6.41.0` already in `package.json#optionalDependencies`). Snapshot extracted from local `node_modules/openai/resources/chat/completions/completions.d.ts` (byte-equivalent to upstream tagged release).

#### Key canonical types (from snapshot)

```ts
// REQUEST — discriminated union of 6 role variants
export type ChatCompletionMessageParam =
  | ChatCompletionDeveloperMessageParam
  | ChatCompletionSystemMessageParam
  | ChatCompletionUserMessageParam
  | ChatCompletionAssistantMessageParam
  | ChatCompletionToolMessageParam
  | ChatCompletionFunctionMessageParam;     // @deprecated

// RESPONSE envelope
export interface ChatCompletion {
  id: string;
  choices: Array<{ finish_reason: 'stop'|'length'|'tool_calls'|'content_filter'|'function_call';
                   index: number; message: ChatCompletionMessage; }>;
  created: number;
  model: string;
  object: 'chat.completion';
  usage?: CompletionUsage;
}

export interface ChatCompletionMessage {
  content: string | null;          // null when tool-only
  refusal: string | null;
  role: 'assistant';
  annotations?: Array<{ type: 'url_citation'; url_citation: {...} }>;
  tool_calls?: Array<ChatCompletionMessageToolCall>;
}
```

#### Canonical error class hierarchy (from snapshot)

`node_modules/openai/core/error.d.ts:1-73`:

```
Error
└── OpenAIError
    ├── APIError<Status, Headers, Body>
    │   ├── APIUserAbortError              (AbortSignal abort)
    │   ├── APIConnectionError              (network failure; .cause = original Error)
    │   │   └── APIConnectionTimeoutError
    │   ├── BadRequestError                 (400)
    │   ├── AuthenticationError             (401)
    │   ├── PermissionDeniedError           (403)
    │   ├── NotFoundError                   (404)
    │   ├── ConflictError                   (409)
    │   ├── UnprocessableEntityError        (422)
    │   ├── RateLimitError                  (429)
    │   └── InternalServerError             (5xx)
    ├── LengthFinishReasonError              (finish_reason === 'length')
    ├── ContentFilterFinishReasonError       (finish_reason === 'content_filter')
    └── SubjectTokenProviderError
```

#### Inferred `LlmProvider` interface for R1.5 (consolidates Q2 + Q7)

```ts
// src/llm-providers/types.ts (PROPOSAL)
export interface LlmProvider {
  generate(messages: Message[], opts?: GenerateOptions): Promise<LlmResponse>;
  dispose?(): void;  // mirror Embedder.dispose? (R1.3)
}

// R1.5 narrows to 3 role variants (defer tool/function/developer until R1.5.x)
export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;            // mirror OpenAI's `model` field
  temperature?: number;
  maxTokens?: number;        // friendly name; mapped to OpenAI's max_completion_tokens
  signal?: AbortSignal;      // EC-4 absorption pattern from R1.3 execute-with-backoff
}

export interface LlmResponse {
  text: string;
  finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call';
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  raw?: unknown;             // escape hatch for advanced consumers (R3.1 will use this)
}

// EC-8 absorption: fail-fast domain error mirror of EmbedderError shape
export class LlmProviderError extends Error {
  override readonly name = 'LlmProviderError';
  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) { super(message); }
}
```

#### Error wrapping strategy (R1.5)

`createOpenAILlmProvider` catches the OpenAI SDK error hierarchy and wraps in `LlmProviderError` with `cause` preserved + structured `context` for diagnosis:

| OpenAI error | R1.5 wrapper context | Retry? |
|---|---|---|
| `RateLimitError` | `{ status: 429, retryable: true }` | YES via `_internal/execute-with-backoff.ts` (R1.3 helper — already exists) |
| `APIConnectionError` / `APIConnectionTimeoutError` | `{ retryable: true, cause }` | YES |
| `AuthenticationError` (401) | `{ status: 401, retryable: false }` | NO |
| `BadRequestError` (400) | `{ status: 400, retryable: false }` | NO |
| `ContentFilterFinishReasonError` | `{ finishReason: 'content_filter', retryable: false }` | NO |
| `LengthFinishReasonError` | `{ finishReason: 'length', retryable: false }` | NO — surface so caller can decide to ask for longer max_tokens |
| `APIUserAbortError` | `{ aborted: true }` | NO — bubble up; AbortSignal honored |

Pattern mirrors R1.3 `createOpenAIEmbedder` — reuse `executeWithBackoff` for retryable errors; LlmProviderError preserves the SDK error in `cause` for forensic debugging.

### Q8 — Citation extraction algorithm: r2r extract_citations + RAGAS faithfulness

#### r2r algorithm: MARKER-BASED (regex + short_id prompt injection)

**Step 1 — Format search results with marker prefixes** (`.claude/knowledge-base/references/r2r/py/shared/utils/base_utils.py:25-49`):

```python
def id_to_shorthand(id: str | UUID):
    return str(id)[:7]                              # truncate UUID to 7 chars

def format_search_results_for_llm(results: AggregateSearchResult) -> str:
    lines = []
    if results.chunk_search_results:
        lines.append("Vector Search Results:")
        for c in results.chunk_search_results:
            lines.extend((
                f"Source ID [{id_to_shorthand(c.id)}]:",
                (c.text or ""),
            ))
    # Also handles graph, web, document — same Source ID [{shorthand}] prefix pattern
```

**Step 2 — Prompt instructs LLM to cite using these markers.** The system/task prompt (loaded from `core/providers/database/prompts/rag.yaml`) tells the model to wrap citations in `[short_id]` brackets when referring to source material.

**Step 3 — Extract via regex** (`.claude/knowledge-base/references/r2r/py/core/utils/__init__.py:29-52`):

```python
def extract_citations(text: str) -> list[str]:
    """Extract citation IDs enclosed in brackets like [abc1234]."""
    if text is None or text == "":
        return []
    CITATION_PATTERN = re.compile(r"\[([A-Za-z0-9]{7,8})\]")   # 7 OR 8 chars
    sids = []
    for match in CITATION_PATTERN.finditer(text):
        sid = match.group(1)
        sids.append(sid)
    return sids
```

Plus `extract_citation_spans` (`.../utils/__init__.py:55-87`) for position-aware extraction (start/end indices), used for SSE streaming citation rendering.

**Step 4 — Track + deduplicate** via `CitationTracker` class (`.../utils/__init__.py:90+`) — `is_new_citation` + `is_new_span` methods prevent duplicate emissions during streaming.

**Step 5 — Resolve short_id → original chunk** via `SearchResultsCollector` (referenced by retrieval_service.py:43). The collector maintains a forward index from shorthand → full source object.

#### RAGAS Faithfulness — LLM-as-judge (NOT for production citation extraction)

Per Q5 evidence, RAGAS `Faithfulness` metric uses an evaluator LLM (`gpt-4o-mini` wrapped via `LangchainLLMWrapper`) to judge whether claims in the generated response are GROUNDED in retrieved contexts. This is OFFLINE EVALUATION, not online citation extraction. Citation extraction itself in supavec is NONE — `chat.ts` returns just `{answer}` without any citation marker scheme (Q3 evidence).

#### Three citation strategies — comparison

| Strategy | Cost per answer() | Determinism | Where it fits | Source |
|---|---|---|---|---|
| **Marker-based (r2r-style)** | 0 extra LLM calls (regex post-processing) | Deterministic given LLM follows prompt | Production runtime citation tracking | r2r `extract_citations` + `format_search_results_for_llm` |
| **Structured output (OpenAI `response_format: { type: 'json_schema' }`)** | 1 LLM call (same as answer) with stricter schema; may slightly increase cost / tokens | High — model FORCED to emit citation array | Production runtime when marker discipline is unreliable | OpenAI SDK (`response_format` field in `ChatCompletionCreateParams` — see Q7 snapshot) |
| **LLM-as-judge (RAGAS Faithfulness)** | N extra LLM calls (N = claims per answer) | Non-deterministic (judge LLM stochastic) | OFFLINE eval, never production | RAGAS `Faithfulness` (Q5 evidence) |

#### R1.5 baseline recommendation: MARKER-BASED (mirrors r2r)

For R1.5 Goal SMART gate (c) `citations[0].chunk_id == top-1.id`:

**Algorithm:**

1. Generate short_id per retrieved chunk: `id.slice(0, 7)` (TS equivalent of r2r's `str(uuid)[:7]`). cuid2 IDs from R0.1 are URL-safe alphanumeric — regex compatible.
2. `formatChunksForPrompt(chunks: ScoredChunk[]): string` — prepend each chunk with `[<short_id>] {text}` lines.
3. System prompt instructs LLM to cite using `[short_id]` markers (`createOpenAILlmProvider` + `createStubLlmProvider` both follow this convention; stub emits deterministic synthetic markers).
4. `extractCitations(text: string): string[]` — regex `/\[([a-z0-9]{7,8})\]/gi` (mirrors r2r pattern, narrower charset since cuid2 is lowercase-alpha-num).
5. Resolve short_id → full chunk_id via `Map<shortId, ScoredChunk>` built at format time.

```ts
// src/pipeline/_internal/citations.ts (PROPOSAL)
export function formatChunksForPrompt(chunks: ScoredChunk[]): {
  text: string;
  shortIdMap: Map<string, ScoredChunk>;
} {
  const shortIdMap = new Map<string, ScoredChunk>();
  const lines: string[] = [];
  for (const chunk of chunks) {
    const shortId = chunk.id.slice(-7);              // last 7 chars of cuid2 prefix
    shortIdMap.set(shortId, chunk);
    lines.push(`[${shortId}] ${chunk.text}`);
  }
  return { text: lines.join('\n\n'), shortIdMap };
}

export function extractCitations(
  text: string,
  shortIdMap: Map<string, ScoredChunk>,
): Citation[] {
  const pattern = /\[([a-z0-9]{7,8})\]/gi;
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const match of text.matchAll(pattern)) {
    const shortId = match[1].toLowerCase();
    if (seen.has(shortId)) continue;
    seen.add(shortId);
    const chunk = shortIdMap.get(shortId);
    if (chunk) {
      citations.push({ chunk_id: chunk.id, score: chunk.score });
    }
  }
  return citations;
}
```

**Why marker-based for R1.5:**
- Zero extra LLM calls (matches "use existing libs RESPONSIBLY" per Rule 9)
- Deterministic — `createStubLlmProvider` can emit `[xyz1234]` markers verbatim from input, yielding fully testable e2e flow without live LLM
- Matches Goal SMART gate (c) shape: `citations[].chunk_id` flat array, not r2r's nested `metadata.citations[].payload.document_id` envelope

#### R3.1 upgrade path (DEFERRED — Rule 11 YAGNI)

When R3.1 ships, evaluate adding `response_format: { type: 'json_schema' }` as an OPT-IN per-provider feature. This forces the OpenAI SDK to emit a structured `{ text: string, citations: { chunk_id: string }[] }` JSON object, eliminating marker-discipline failures. Gated by `LlmProvider.supportsStructuredOutput?: boolean` capability flag. NOT required for R1.5 baseline because (a) stub provider gives full determinism; (b) marker discipline failures are observable via Goal SMART gate (c) failing in CI — fail-loud not fail-silent.

**OUT OF SCOPE for R1.5:** LLM-as-judge faithfulness scoring (RAGAS) — DEFERRED to R2.3 Evaluation harness slice per CLAUDE.md Roadmap.

---

## Cross-cutting Comparison

| Dimension | r2r (Python) | supavec (TypeScript) |
|---|---|---|
| Integration-test style | pytest + R2RClient HTTP SDK; live LLM; metadata.citations[].payload.document_id envelope (Q4: `.../test_retrieval.py:74-99`, `.../test_agent.py:35-51`) | RAGAS Python eval calling Supavec API; PR-CI workflow + LLM-as-judge (Q5: `.../evaluate_rag_with_ragas.py:160`, `.github/workflows/rag-evaluation.yml`) |
| Primary LLM deps | `openai >=1.99.0` REQUIRED prod + `anthropic >=0.49.0` + `litellm >=1.69.3` in `core` extra (Q6: `pyproject.toml:20,39,58`) | `ai ^4.2.9` (Vercel) + `@ai-sdk/google ^1.2.4` + `@langchain/openai ^0.3.16` + `langchain 0.3.8` (Q6: `packages/api/package.json:15-27`) |
| Orchestration shape | TWO-CLASS: `IngestionService` (provider-bound, async-generator methods) + `simple_ingestion_factory(service)` closure wires order + status transitions (Q1: `.../ingestion_service.py:42-526` + `.../ingestion_workflow.py:25-91`) | NO orchestrator. Each Express handler instantiates deps INLINE: `new SupabaseVectorStore(new OpenAIEmbeddings(...))` per request (Q3: `chat.ts:26-37`, `search.ts:138-194`) |
| LlmProvider injection | RetrievalService = composite namespace `self.providers.llm` (no direct attribute); Agents = direct attribute `self.llm_provider`; Factory = per-call (Q2: `.../retrieval_service.py:248-257, 963-975` + `.../rag.py:115-162`) | AI SDK `generateText({model: google("gemini-2.0-flash"), prompt})` — model is provider-call result, no class-level binding (Q3: `chat.ts:127-132`) |
| Citation extraction | MARKER-BASED: `id_to_shorthand(id) = str(id)[:7]` + prompt `Source ID [{shorthand}]:` injection + regex `\[([A-Za-z0-9]{7,8})\]` extract + CitationTracker dedup (Q8: `base_utils.py:25-49` + `utils/__init__.py:29-87`) | NONE. `chat.ts:140-143` returns `{success, answer}` — no citations array, no source mapping. Gap relative to our Goal SMART (c) (Q3: `chat.ts:140`) |

## ADRs

### D1 — Orchestrator shape: SINGLE class (no service+workflow split)

**Decision:** R1.5 implements ONE `createAnswerPipeline(deps): AnswerPipeline` factory function returning an object with bound methods (`ingest`, `query`, `answer`) — mirroring R1.4's `createVectorRetriever({pool, embedder}): Retriever` precedent. No `IngestionService`/`ingestion_workflow` two-class split.

**Rationale:** r2r's two-class shape (Q1: service-with-async-generators + closure-factory-wires-order) makes sense for r2r because: (a) r2r is a service-mode product with DB-persisted status transitions (PARSING → AUGMENTING → ... → SUCCESS), and (b) the workflow runs in Hatchet/Celery workers separable from the service. **Neither applies to TheoRag's lib-pure scope.** Our pipeline is invoked in-process by consumer code; status transitions are not persisted; observability is the consumer's responsibility (R2.4). Per Inquebrável Rule 10 (KISS) + Rule 11 (YAGNI), a single factory + bound methods is the minimal sufficient shape.

**Alternatives considered:**
- (a) Two-class shape (`PipelineService` + `pipelineWorkflow`) per r2r — REJECTED per the analysis above (no DB status persistence in lib scope; no separate workers)
- (b) Free-function orchestrator (no factory, no closure) — REJECTED because dependency injection requires a closure or factory; free functions would force consumers to thread deps through every call site (verbose; violates R1.4 precedent)
- (c) Per-call provider passing (supavec-style — instantiate deps in each call) — REJECTED per Q3 cost-of-rejection: each invocation re-instantiates clients, re-pays setup cost; near-anti-pattern for lib-pure context

**Consequences:**
- Symmetry with R1.4 (`createVectorRetriever`), R1.3 (`createOpenAIEmbedder`), R1.2 (`createRecursiveCharacterChunker`), R1.1 (`createUnpdfLoader`) — consistent factory pattern across the lib
- Public surface: 1 NEW subpath `@usetheo/rag/pipeline` exporting `createAnswerPipeline`, `AnswerPipeline`, `AnswerParams`, `Answer`, `Citation`, `PipelineError`
- AsyncIterable streaming compatible (R3.3 future): `answer()` returns `Promise<Answer>` baseline; `streamAnswer()` deferred to R3.3 (Rule 11 YAGNI)

### D2 — LlmProvider DIP: dedicated subpath `@usetheo/rag/llm-providers` (NOT folded into pipeline)

**Decision:** `LlmProvider` interface + `createStubLlmProvider` + `createOpenAILlmProvider` ship as a separate domain dir `src/llm-providers/` with its own public subpath export `@usetheo/rag/llm-providers`. The Pipeline factory CONSUMES the interface; it does not OWN it.

**Rationale:** Mirrors R1.3 precedent — `Embedder` interface lives at `src/embedders/types.ts` with subpath `@usetheo/rag/embedders`; embedder factories ship independently of any consumer. R1.4 retrievers also follow this — `Retriever` interface at `src/retrievers/types.ts` decoupled from any pipeline. Folding `LlmProvider` into `src/pipeline/types.ts` would couple the provider abstraction to the orchestrator, blocking future reuse (a hypothetical chat-only consumer that doesn't need ingest/query would still have to depend on Pipeline types).

Q2 binding-point analysis confirms this is the r2r pattern too: `R2RRAGAgent.__init__` accepts `llm_provider` typed as a DISCRIMINATED UNION of provider classes that live in `core.providers.*` — separate from any agent or service. TheoRag adopts the same architectural separation, narrowed via interface (TS) rather than union (Python).

**Alternatives considered:**
- (a) Co-located in `src/pipeline/types.ts` — REJECTED per the coupling analysis above
- (b) Internal-only `_internal/llm-provider.ts` (no public subpath) — REJECTED because external consumers MUST be able to construct their own LlmProvider (e.g., R3.1 will add Anthropic; downstream consumers may want custom providers for testing or alternate gateways)
- (c) Public surface but no `LlmProvider` interface (just concrete `createOpenAILlmProvider` exported) — REJECTED because Goal SMART gate (c) requires stub LLM for deterministic CI; without DIP, testability collapses

**Consequences:**
- Public surface: 1 NEW subpath `@usetheo/rag/llm-providers` exporting `LlmProvider`, `Message`, `GenerateOptions`, `LlmResponse`, `LlmProviderError`, `createStubLlmProvider`, `createOpenAILlmProvider`
- R3.1 adds `createAnthropicLlmProvider` to the SAME subpath without touching the Pipeline orchestrator
- Stub LLM provider is the canonical deterministic-test provider for any consumer (not just our integration tests)

### D3 — Citation extraction: MARKER-BASED regex (mirrors r2r) for R1.5 baseline; structured-output DEFERRED to R3.1

**Decision:** R1.5 implements marker-based citation extraction in `src/pipeline/_internal/citations.ts`. `formatChunksForPrompt(chunks)` prepends each chunk with `[<short_id>]` markers (last 7 chars of cuid2 chunk id, lowercase-alpha-num); `extractCitations(text, shortIdMap)` runs regex `/\[([a-z0-9]{7,8})\]/gi` to recover the chunk_ids from the LLM's emission. Structured output via OpenAI `response_format: { type: 'json_schema' }` DEFERRED to R3.1.

**Rationale:** Q8 evidence:
- r2r marker-based is **proven** (5+ year production product). Cheap (0 extra LLM calls), deterministic given prompt-compliance.
- Structured output (JSON schema) is more robust but costs ~1 LLM call worth of extra tokens + reduces composability (forces specific OpenAI feature; harder to extend to Anthropic/local providers).
- LLM-as-judge (RAGAS Faithfulness) is for OFFLINE eval only — never for production runtime.
- TheoRag's cuid2 chunk_ids are URL-safe lowercase-alpha-num — regex-compatible.
- `createStubLlmProvider` can emit markers VERBATIM from input prompt for full e2e determinism.

**Alternatives considered:**
- (a) Structured output via OpenAI `response_format` from day 0 — REJECTED for R1.5 baseline because (i) couples to OpenAI-specific feature, blocking Anthropic future without re-architecture; (ii) stub provider needs marker fallback anyway; (iii) Rule 11 YAGNI
- (b) LLM-as-judge online (parse + verify each citation with a 2nd LLM call) — REJECTED: triples cost; defeats Goal SMART gate (c) determinism
- (c) No citations at all (supavec gap) — REJECTED: violates Goal SMART gate (c) explicitly

**Consequences:**
- `src/pipeline/_internal/citations.ts` is a NEW internal module (not public surface)
- R3.1 can ADD structured-output as an opt-in via `LlmProvider.supportsStructuredOutput?: boolean` capability flag without breaking marker baseline
- Prompt-discipline failures (LLM emits wrong format) surface via Goal SMART gate (c) failing in CI — fail-loud not fail-silent

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | R1.5 `/to-plan` creates `src/llm-providers/` with `LlmProvider` interface + `createStubLlmProvider` (deterministic echo with synthetic `[shortId]` markers) + `createOpenAILlmProvider` (chat completions via openai SDK + retry-with-jitter from existing `_internal/execute-with-backoff.ts`). Subpath `@usetheo/rag/llm-providers`. | Q2 + Q7 + D2 + architecture.md DIP | HIGH (blocks R1.5 begin) |
| 2 | R1.5 `/to-plan` creates `src/pipeline/` with `createAnswerPipeline({loader, chunker, embedder, retriever, llmProvider})` factory exposing `ingest`, `query`, `answer` methods. Subpath `@usetheo/rag/pipeline`. | Q1 + Q3 + D1 + R1.4 factory precedent | HIGH (blocks R1.5 begin) |
| 3 | R1.5 `/to-plan` creates `src/pipeline/_internal/citations.ts` with marker-based extraction (per D3). Includes `formatChunksForPrompt`, `extractCitations`, `Citation` type. | Q8 + D3 | HIGH |
| 4 | R1.5 e2e integration test at `tests/integration/pipeline/e2e.test.ts` exercises Goal SMART gates (a)+(b)+(c) using `createStubLlmProvider`. Reuses R0.3 helpers (`setupCleanDb`, `getPool`, `makeChunkRow`). NO live OpenAI in baseline CI. | Q4 + Q5 + testing.md pyramid | HIGH (Goal SMART gate) |
| 5 | R1.5 dogfood gate: `bash scripts/dogfood-pipeline-e2e.sh` writes evidence `e2e_assertions_passing == 3` per CLAUDE.md Roadmap. | CLAUDE.md R1.5 row | HIGH |
| 6 | Keep `openai ^6.41.0` in `optionalDependencies` (no version bump, no upgrade to REQUIRED). Zero new deps. | Q6 + R1.3 ADR D5 + Rule 9 | HIGH |
| 7 | DEFER `createAnthropicLlmProvider` to R1.5.x post-merge — wait for 2nd concrete consumer per Rule 11 YAGNI. | CLAUDE.md #6 resolution + Rule 11 | MEDIUM |
| 8 | DEFER structured-output citation extraction (`response_format: { type: 'json_schema' }`) to R3.1. Marker-based is sufficient baseline. | D3 + Rule 11 | MEDIUM |
| 9 | DEFER full RAGAS evaluation suite (LLMContextRecall + Faithfulness + FactualCorrectness) to R2.3 Evaluation harness slice per CLAUDE.md Roadmap. | Q5 + CLAUDE.md R2.3 row | LOW |
| 10 | DEFER live-OpenAI semantic gate (R1.4 review F-tests-1 carryover) to R1.5 implementation but env-gated like R1.3 dogfood-embeddings — pre-existing skip pattern, not introduced regression. | R1.4 review F-tests-1 + R1.3 dogfood pattern | MEDIUM |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| (none yet) | | |

## Halt-loop progress (audit trail)

- Iterations used: 9 / 25
- Questions answered: 8 / 8
- Questions blocked: 0
- Citations verified: all cited reference paths under the references tree + 1 snapshot exist (verified via grep + path.exists() at iteration 9)
- Promise emitted at iteration: 9

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r1-5-pipeline-orchestrator-plan.md` v1.1
- Plan-confidence report: `.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-discover-plan-confidence-2026-06-04.json` (SHIPPABLE 94.5)
- Edge-cases report: `.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-edge-cases-2026-06-04.md`
- Project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`, `.claude/rules/cycle-discover.md`, `.claude/rules/contracts-and-integration-tests-golden-rule.md`
- CLAUDE.md decision: pergunta resolvida #6 (LlmProvider DIP, 2026-06-04)
