# Blueprint: Embedders (stub + openai + local) — R1.3

> **Version 1.0** — Synthesized blueprint from 9-iteration `/discover-execute` halt-loop. Covers 5/5 corners across `r2r/py/core/providers/embeddings/` (5 files; `openai.py` end-to-end + `utils.py` end-to-end + `litellm.py` SKIM + `ollama.py` SKIM) + `r2r/py/pyproject.toml` deps + `r2r/py/tests/` (R1.2 cache reuse — ausência confirmed) + `r2r/py/core/base/providers/embedding.py` (base class retry algorithm) + supavec controllers + web prior_art (8 snapshots: 4 network candidates Q7 + 4 local candidates Q8). 3 ADRs synthesized (D1 Embedder interface 3-native, D2 provider abstraction 3-native rejects litellm-proxy, D3 dimension handling Matryoshka discrete). Confirms CLAUDE.md trava "3 providers via Embedder interface (DIP)" with TWO terminology fixes pending: (a) R1.2 Q8 carryover — tiktoken is WASM not native; (b) R1.3 Q8 surfaces — `@xenova/transformers` legacy v2.x → `@huggingface/transformers` official v4.x.

> **Original v0.0 placeholder description preserved for traceability:** Empty scaffold. Populated by `/discover-execute r1-3-embedders` halt-loop driving research over `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/` (5 files — `openai.py` end-to-end + `utils.py` end-to-end + `litellm.py` SKIM + `ollama.py` SKIM + `__init__.py` inline) + `.claude/knowledge-base/references/r2r/py/pyproject.toml` deps + supavec `controllers/{embeddings,upload-file,upload-text}.ts` (3 files, EC-1 expanded) + web prior_art (5 npm candidates explícitos per Q7 EC-3: `ai`, `@ai-sdk/openai`, `@langchain/openai`, `openai`, `openai-edge`; + Q8 `@xenova/transformers` vs `@huggingface/transformers` vs alternatives). Confirma ou refuta hipótese MVP LoopScaleRag "Embedder interface + 3 impls (stub, openai, local @xenova) com 1536-dim hardcoded, supporting OpenAI Matryoshka `dimensions` parameter (256/512/1024/1536) via R0.2 schema's `dimensions integer` column".

**Slug:** `r1-3-embedders`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r1-3-embedders-plan.md` v1.1
**Owner:** paulo
**Generated:** 2026-06-03 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

CLAUDE.md § Roadmap macro declara R1.3 como **Partial (stub-only)** após R0.* + R1.1 + R1.2 shipped. Gate observável: `cosine(embed(x), embed(x)) == 1.0` (determinismo) + `pairwise_max_cosine_between_distinct_inputs < 0.95` (separação). Decisões locais travadas: 3 providers via interface `Embedder` (DIP) — `stub` (CI/testes), `openai` (produção, `openai ^4.77.0` já em optionalDependencies), `local` (`@xenova/transformers`). R0.2 schema shipou `vector(1536)` hardcoded em pgvector + tabela `embeddings` com `dimensions integer NOT NULL` + unique `(chunk_id, provider, model)` — multi-provider design já no schema.

## Objective

Permitir a `/to-plan r1-3-embedders` decidir, com 95% de confiança e citações verificáveis: (a) shape da interface `Embedder`, (b) provider abstraction (3 native impls vs 1 universal proxy), (c) batch + retry + tiktoken truncation pattern, (d) dimension handling (Matryoshka `dimensions` parameter), (e) test pattern stub determinístico para CI sem tokens reais.

---

## Coverage Corner 1 — Integration Tests

### r2r (Python) — ausência de unit test direto; mock at consumer boundary

**Resultado (EC-8 fast pass cache reuse):** `grep -rln "Embedder|EmbeddingProvider|embed_text|EmbeddingConfig|embedder|embed_chunks|test_embed|test_openai_embed" .claude/knowledge-base/references/r2r/py/tests/` retornou 2 arquivos:

1. `r2r/py/tests/unit/app/test_routes.py:24` — `from core.providers.embeddings import OpenAIEmbeddingProvider` (import only, used as type for mock fixtures at linhas 56, 58 via `create_autospec(OpenAIEmbeddingProvider)`). **NÃO é unit test do embedder** — é test de routes que mocka o provider para evitar OpenAI calls in CI.

2. `r2r/py/tests/integration/test_retrieval.py` — grep returned empty (false positive in file-level grep). Confirms zero integration test específico.

**Pattern derivado:** r2r usa `unittest.mock.create_autospec(OpenAIEmbeddingProvider)` para gerar mocks que respeitam a class signature SEM chamar OpenAI real. r2r NÃO tem test direto do `_execute_task` async batch loop nem do `_get_dimensions()` Matryoshka logic — esses são **untested in upstream**. Mocks vivem at consumer boundary (test_routes.py).

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/tests/unit/app/test_routes.py:24` (import)
- `.claude/knowledge-base/references/r2r/py/tests/unit/app/test_routes.py:56` (create_autospec)
- `.claude/knowledge-base/references/r2r/py/tests/unit/app/test_routes.py:58` (create_autospec — completion embedding mock)

### supavec (TypeScript) — ausência confirmada (R1.2 EC-1 cache)

**Resultado:** `find .claude/knowledge-base/references/supavec \( -path "*test*" -o -path "*eval*" -o -path "*spec*" \) -name "*.ts" | xargs grep -l "OpenAIEmbeddings|embedQuery|embedDocuments"` retornou ZERO arquivos. R1.2 EC-1 cache confirmed: supavec não tem TS test para embedders (eval dir é Python Ragas, controllers/embeddings.ts é runtime code).

### Web prior_art — pattern derivação

Reuse Q7 hits (Vercel `ai`/`@ai-sdk/openai`, langchain, openai). Vou capturar test patterns no contexto de Q7 (R7).

### Conclusão Q1 — LoopScaleRag stub-embedder design é greenfield-friendly

| Pattern | Evidência |
|---|---|
| **r2r approach:** mock at consumer boundary via `create_autospec` | `r2r/py/tests/unit/app/test_routes.py:24,56,58` |
| **supavec approach:** zero TS test (only Python Ragas at `/eval/`) | R1.2 EC-1 cache |
| **LoopScaleRag stub-embedder design** | Greenfield: deterministic vector via `hash(text)` seed + dimension-correct output. Stub embedder IS the test infrastructure (R0.x integration tests already use stub-embedder.ts per R0.3 helper). |

**Recommendation:** LoopScaleRag stub embedder satisfies BOTH:
- Determinism: `cosine(embed(x), embed(x)) === 1.0` via deterministic hash seed
- Separation: `pairwise_max_cosine_between_distinct_inputs < 0.95` via seed-derived gaussian noise on top of hash signature

Unit tests for `OpenAIEmbedder` impl can mock the `openai` client (Vitest `vi.mock('openai')`) — same pattern r2r uses with `create_autospec`. Integration tests use stub-embedder; openai-embedder runs gated by `OPENAI_API_KEY` env var (skip if absent). **Greenfield confirmed; no precedent needed.**

---

## Coverage Corner 2 — Dependencies

### r2r — Python deps para embedders (Q2)

**r2r embedder ecosystem mapped from `^import|^from` greps + pyproject sections:**

| Dependency | Version (pyproject) | Section | Role | Citation |
|---|---|---|---|---|
| `openai` | `>=1.99.0` | mandatory | Official OpenAI client (`AsyncOpenAI`, `OpenAI`, `AuthenticationError`, `NOT_GIVEN`) | `r2r/py/pyproject.toml:20`; `r2r/py/core/providers/embeddings/openai.py:7-8` |
| `tiktoken` | `>=0.8.0,<0.9.0` | mandatory | Token counting + truncation (imported by openai.py top-level) | `r2r/py/pyproject.toml:24`; `r2r/py/core/providers/embeddings/openai.py:6` |
| `httpx` | `>=0.27.0` | mandatory | HTTP transport (transitively used by openai client) | `r2r/py/pyproject.toml:19` |
| `aiohttp` | `>=3.10.10,<4.0.0` | optional-core | Async HTTP for litellm provider only | `r2r/py/pyproject.toml:36`; `r2r/py/core/providers/embeddings/litellm.py:10` |
| `litellm` | `>=1.69.3` | optional-core | Universal LLM/embedding proxy (provides `aembedding`, `embedding`, `AuthenticationError`, `get_model_info`, `token_counter`) | `r2r/py/pyproject.toml:58`; `r2r/py/core/providers/embeddings/litellm.py:8,11`; `r2r/py/core/providers/embeddings/utils.py:3` |
| `ollama` | `>=0.3.1,<0.4.0` | optional-core | Async/sync HTTP client to local Ollama daemon | `r2r/py/pyproject.toml:65`; `r2r/py/core/providers/embeddings/ollama.py:5` |
| `requests` | (not pinned in seen lines) | implied transitive | Sync HTTP fallback in litellm.py | `r2r/py/core/providers/embeddings/litellm.py:9` |

**Critical design observation (utils.py cross-impl coupling):** `r2r/py/core/providers/embeddings/utils.py:3` imports `from litellm import get_model_info, token_counter` — meaning even pure `openai.py` provider transitively pulls `litellm` via the shared `truncate_texts_to_token_limit()` helper. This is a smell: `openai.py` depends on the proxy library it ostensibly competes with. **LoopScaleRag REJECT this coupling**: use `tiktoken` directly (already in LoopScaleRag from R1.2 Chunkers); each provider impl owns its tokenizer dispatch.

**Notable absences (verified by grep):**

- **No retry library** (`tenacity`, `backoff`) imported at module top-level. r2r either relies on the official `openai` client's built-in retry (`max_retries` kwarg, default 2) OR has custom retry in method bodies (to verify in Q5).
- **No batch size constant** at module top-level — likely inside class init or method.

**Pattern para LoopScaleRag (Q2 → Recommendation):**

```typescript
// LoopScaleRag mandatory deps (mirror r2r mandatory minus litellm coupling):
import { OpenAI } from 'openai';                                  // ^4.77.0 already in optionalDependencies (CLAUDE.md)
import { get_encoding } from 'tiktoken';                          // ^1.0.22 already in deps (R1.2)
// httpx-equivalent: openai client bundles axios/fetch; no separate transport dep

// LoopScaleRag optional-core (per CLAUDE.md trava 3 providers):
import { pipeline } from '@xenova/transformers';                  // Q8 evaluation pending
// NO litellm equivalent — LoopScaleRag explicitly rejects universal-proxy pattern (Q6)
// NO ollama HTTP client — LoopScaleRag local = in-process @xenova/transformers, not HTTP daemon
```

Cross-cuts:
- Cross-ref R1.2 tiktoken: LoopScaleRag chunkers já usam `tiktoken@^1.0.22`; embedder reuses same instance (Q5 EC-6 checkpoint will capture model-to-encoding mapping).
- Cross-ref Q3 (supavec): `@langchain/openai` brings own `js-tiktoken` (per R1.2 Q3 evidence); LoopScaleRag CONFIRM direct `openai` package avoids tokenizer duplication.
- Cross-ref R0.2 schema: `embeddings.provider` text column + `embeddings.model` text column already accommodate multi-provider — schema is provider-agnostic.

### supavec — @langchain/openai transitive weight (Q3) — 3-count breakdown per EC-1

**Direct manifest (supavec):** `"@langchain/openai": "^0.3.16"` (`supavec/packages/api/package.json`).

**Lockfile resolution (supavec/bun.lock):** `@langchain/openai@0.3.17` with declared `dependencies` block:

```
{
  "dependencies": {
    "js-tiktoken": "^1.0.12",
    "openai": "^4.77.0",
    "zod": "^3.22.4",
    "zod-to-json-schema": "^3.22.3"
  },
  "peerDependencies": { "@langchain/core": ">=0.3.29 <0.4.0" }
}
```

**Three-count breakdown:**

| Bucket | Packages | Count | LoopScaleRag implication |
|---|---|---|---|
| **(a) SPECIFIC to @langchain/openai** (would NOT exist without it) | `zod-to-json-schema` + peer `@langchain/core` (itself ~12 deps per R1.2 Q3 cache) | ~13 (1 direct + 12 via core peer) | Hard cost of adopting langchain |
| **(b) SHARED with LoopScaleRag baseline** (LoopScaleRag already has equivalents) | `openai@^4.77.0` (LoopScaleRag has same in optionalDependencies); `zod@^3.22.4` (LoopScaleRag has `^3.25` — compatible) | 2 | Zero net cost for these |
| **(c) DIFFERENT but equivalent capability** | `js-tiktoken@^1.0.12` (pure JS port) vs LoopScaleRag `tiktoken@^1.0.22` (WASM) — same capability, different package | 1 | Tokenizer fork cost |
| **LoopScaleRag direct `openai` baseline (already optionalDeps)** | `openai ^4.77.0` (no own deps tree to speak of) | 0 net | Confirms zero-cost direct adoption |

**Total: ~14 entries net cost** of adopting `@langchain/openai` JUST for `OpenAIEmbeddings`. Compares against LoopScaleRag direct `openai` package usage = 0 additional entries.

**Cross-cita Q3 R1.2 cache:** R1.2 Q3 measured **24 langchain-ecosystem entries** in supavec's lockfile total. ~14 of those are reachable from `@langchain/openai` alone (excluding `@langchain/community` extras). Adopting just `@langchain/openai` is ~58% of R1.2's full langchain weight.

**Recommendation (Q3 → ADR D2 input):** **REJECT `@langchain/openai`** — Rule 9 confirms direct `openai@^4.77.0` (already in LoopScaleRag optionalDependencies) avoids 14 transitive entries + provides identical `embeddings.create()` API surface. langchain wrapper adds adapter classes (`OpenAIEmbeddings.embedQuery`, `.embedDocuments`) but LoopScaleRag's `Embedder` interface (Q5) wraps the same API directly without ceremony.

**Notable empirical:** `@langchain/openai@0.3.17` ALSO depends on `openai@^4.77.0` (same range as LoopScaleRag) — meaning langchain's wrapper is a thin layer over the same underlying client LoopScaleRag uses directly. The wrapper's value-add is langchain compositional pipelines, which LoopScaleRag explicitly rejects per CLAUDE.md.

**Evidência:**
- `.claude/knowledge-base/references/supavec/packages/api/package.json` (`@langchain/openai ^0.3.16` direct)
- `.claude/knowledge-base/references/supavec/bun.lock` (`@langchain/openai@0.3.17` entry: js-tiktoken + openai + zod + zod-to-json-schema + @langchain/core peer)
- Cross-ref R1.2 Q3 lockfile measurement (24 langchain-ecosystem entries; ~14 reachable via @langchain/openai alone)

---

## Coverage Corner 3 — Tools

### r2r — env vars + API key validation + retry config (Q4)

**Env var strategy per provider:**

| Provider | Env var | Read at | Pattern |
|---|---|---|---|
| OpenAI | `OPENAI_API_KEY` | `__init__` linha 44 — `if not os.getenv("OPENAI_API_KEY"): raise` (EAGER validation, fail-fast per Inquebrável Rule 8) | Mandatory; absence = construct-time exception |
| Ollama | `OLLAMA_API_BASE` | `__init__` linha 36 — `self.base_url = os.getenv("OLLAMA_API_BASE")` + `Client(host=base_url)` linha 40 | Lazy (no validation; fails at first request if daemon not reachable) |
| LiteLLM | `HUGGINGFACE_API_BASE` (provider-specific) + `config.api_base` + `config.api_key` | linha 54 + 72-75 | Hybrid (env OR config kwargs); maximum flexibility |

**API key validation evidence (openai.py):**
- `r2r/py/core/providers/embeddings/openai.py:44-46` — eager validation at `__init__` with explicit error message: *"Must set OPENAI_API_KEY in order to initialize OpenAIEmbeddingProvider."*
- `r2r/py/core/providers/embeddings/openai.py:121, 146` — mid-execution catches `AuthenticationError` and re-raises with hint *"check your OPENAI_API_KEY environment variable"*

**Retry strategy — CRITICAL FINDING:** r2r implements **custom exponential backoff with jitter** in the base class `EmbeddingProvider`, NOT via tenacity/backoff library:

```python
# .claude/knowledge-base/references/r2r/py/core/base/providers/embedding.py:29-31, 64-99
class EmbeddingConfig:
    max_retries: int = 3
    initial_backoff: float = 1
    max_backoff: float = 64.0

async def _execute_with_backoff_async(self, task):
    retries = 0; backoff = self.config.initial_backoff
    while retries < self.config.max_retries:
        try: return await self._execute_task(task)
        except Exception:
            if retries == self.config.max_retries: raise
            await asyncio.sleep(random.uniform(0, backoff))  # JITTER
            backoff = min(backoff * 2, self.config.max_backoff)
            retries += 1
```

- **Algorithm:** exponential backoff (`backoff *= 2` capped at 64s) + jitter via `random.uniform(0, backoff)` — protects against thundering herd at scale.
- **Defaults:** `max_retries=3, initial_backoff=1.0s, max_backoff=64.0s`.
- **No external retry lib** — pure stdlib (`asyncio.sleep`, `time.sleep`, `random.uniform`) — confirms `openai` client's built-in retry (`max_retries=2` default) is wrapped/replaced by r2r's own.

**Local model storage:**

- **r2r Ollama:** OUT-OF-PROCESS via HTTP daemon at `OLLAMA_API_BASE` (e.g., `http://localhost:11434`). User-managed lifecycle (start/stop daemon separately).
- **r2r does NOT have @xenova/transformers analog** — Python ecosystem uses `sentence-transformers` (not in r2r's embedders/ scope). r2r's "local" is HTTP daemon, not in-process model.
- **LoopScaleRag implication:** `@xenova/transformers` (in-process model + WASM/ONNX) is fundamentally different from r2r's Ollama HTTP. No transfer pattern; greenfield design.

**Fixture/conftest for embedder tests:** ZERO embedder-specific fixtures in `r2r/py/tests/` (R1.2 EC-1 + Q1 cache confirmed). No `conftest.py` under any embedder test path.

**CI shape:** r2r pytest config from R1.2 Q4 cache: `asyncio_mode = "auto"`, `addopts = "--cov=r2r ..."`, `testpaths = ["tests"]`. No embedder-specific gate.

**Recommendation para LoopScaleRag (Q4 → R3):**

1. **Eager `OPENAI_API_KEY` validation** at construct: `if (!process.env.OPENAI_API_KEY) throw new EmbedderError('OPENAI_API_KEY required', null, { method: 'create' })` — mirror r2r openai.py:44-46.
2. **Custom retry with jitter** — implement TS equivalent in `Embedder` base helper:
   ```typescript
   async function executeWithBackoff<T>(fn: () => Promise<T>, { maxRetries = 3, initialBackoff = 1000, maxBackoff = 64000 }): Promise<T> {
     let backoff = initialBackoff;
     for (let attempt = 0; attempt < maxRetries; attempt++) {
       try { return await fn(); }
       catch (err) {
         if (attempt === maxRetries - 1) throw err;
         await new Promise(r => setTimeout(r, Math.random() * backoff));  // JITTER
         backoff = Math.min(backoff * 2, maxBackoff);
       }
     }
     throw new Error('unreachable');
   }
   ```
3. **Local model storage:** LoopScaleRag local provider uses `@xenova/transformers` in-process (Q8) — no HTTP daemon. Disk cache via library default (`~/.cache/huggingface/transformers/` per package convention).
4. **EmbedderConfig** mirror r2r shape: `max_retries: 3, initial_backoff: 1000ms, max_backoff: 64000ms` as `EmbedderOptions` defaults.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:44-46` (eager validation)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:121, 146` (AuthenticationError catch)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/ollama.py:36-41` (env + HTTP client)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/litellm.py:54, 72-75` (hybrid env/config)
- `.claude/knowledge-base/references/r2r/py/core/base/providers/embedding.py:29-31, 64-99` (custom backoff base class)
- Cross-ref R1.2 Q4 (pytest config; no embedder-specific gate)

---

## Coverage Corner 4 — Techniques

### r2r openai.py — async batch embed algorithm (Q5)

> Method targets em `r2r/py/core/providers/embeddings/openai.py`: linha 33 `__init__(EmbeddingConfig)`, linha 88 `_get_dimensions()`, linha 96 `_get_embedding_kwargs()`, linha 102 `_execute_task` async, linha 128 `_execute_task_sync`, linha 153/172 `(async_)get_embedding`, linha 191/209 `(async_)get_embeddings`, linha 227 `rerank` (out-of-scope; no-op slice), linha 245 `tokenize_string`.

**EC-2 absorbed — Matryoshka MODEL_TO_DIMENSIONS table (openai.py:27-31):**

```python
MODEL_TO_DIMENSIONS = {
    "text-embedding-ada-002": [1536],          # legacy; NO Matryoshka
    "text-embedding-3-small": [512, 1536],     # Matryoshka: 2 discrete values
    "text-embedding-3-large": [256, 1024, 3072], # Matryoshka: 3 discrete values
}
```

**CRITICAL refinement:** Matryoshka supports **DISCRETE dimensions per model**, NOT arbitrary integers (correction to plan v1.1 hypothesis). R0.2 schema's `dimensions integer NOT NULL` column accepts any int, but OpenAI API only returns the listed dimensions per model. **Cross-cut with R0.2:** `vector(1536)` pgvector index supports text-embedding-3-small@1536 + text-embedding-ada-002@1536 native. text-embedding-3-small@512 OR text-embedding-3-large@{256,1024,3072} would need separate `vector(N)` indices OR pad-up strategy.

**EC-6 absorbed — MODEL_TO_TOKENIZER mapping (openai.py:22-26):**

```python
MODEL_TO_TOKENIZER = {
    "text-embedding-ada-002": "cl100k_base",
    "text-embedding-3-small": "cl100k_base",
    "text-embedding-3-large": "cl100k_base",
}
```

**All 3 OpenAI text-embedding models → `cl100k_base` encoding.** Same encoding LoopScaleRag chunkers already use (R1.2 default per `tiktoken.get_encoding('cl100k_base')`). **LoopScaleRag embedder REUSES chunker's tokenizer instance** — zero duplicate WASM init cost.

**Algorithm pseudocode (synthesized from openai.py:33-251):**

```
OpenAIEmbeddingProvider.__init__(config):
    # 1. Eager validation (Inquebrável Rule 8)
    validate config.provider == "openai"
    validate os.getenv("OPENAI_API_KEY")  # linha 44
    validate config.base_model in MODEL_TO_TOKENIZER  # linha 67
    validate config.base_dimension in MODEL_TO_DIMENSIONS[base_model]  # linha 73
    # 2. Client init
    self.client = OpenAI()
    self.async_client = AsyncOpenAI()
    # 3. Resolve dimension default (largest available)
    self.base_dimension = config.base_dimension or max(MODEL_TO_DIMENSIONS[base_model])

_get_dimensions() (linha 88):
    if base_model == "text-embedding-ada-002": return NOT_GIVEN  # ada doesn't accept dimensions param
    else: return self.base_dimension or MODEL_TO_DIMENSIONS[base_model][-1]  # last = largest fallback

_get_embedding_kwargs(**kwargs) (linha 96):
    return {"model": base_model, "dimensions": _get_dimensions()} | kwargs  # kwargs override

_execute_task(task) async (linha 102):
    texts = task["texts"]
    kwargs = _get_embedding_kwargs(**task["kwargs"])
    try:
        # Truncation (linha 108-112) — WRAPPED in contextlib.suppress(Exception)!
        if kwargs.get("model"):
            with contextlib.suppress(Exception):
                texts = truncate_texts_to_token_limit(texts, kwargs["model"])
        # OpenAI API call
        response = await self.async_client.embeddings.create(input=texts, **kwargs)
        return [data.embedding for data in response.data]
    except AuthenticationError:
        raise ValueError("Invalid OpenAI API key...")  # re-raise w/ hint
    except Exception as e:
        logger.error(f"Error: {e}"); raise ValueError(...)

async_get_embeddings(texts, stage=BASE, **kwargs) (linha 191):
    if stage != BASE: raise ValueError  # only BASE supported (RERANK out-of-scope)
    task = {"texts": texts, "stage": stage, "kwargs": kwargs}
    return await self._execute_with_backoff_async(task)  # base class retry (Q4 captured)
```

**truncate_texts_to_token_limit (utils.py:8-36) — SMELL:**

```python
def truncate_texts_to_token_limit(texts, model):
    try:
        model_info = get_model_info(model=model)  # via litellm.get_model_info
        if not model_info.get("max_input_tokens"): return texts
        for text in texts:
            text_tokens = token_counter(model=model, text=text)  # via litellm.token_counter
            if text_tokens > max_input_tokens:
                estimated_chars = max_input_tokens * 3  # ESTIMATE 3 chars/token
                truncated_text = text[:estimated_chars]  # CHAR-level slice
                logger.warning(f"Truncated from {text_tokens} to ~{max_input_tokens} tokens")
                truncated_texts.append(truncated_text)
            else: truncated_texts.append(text)
        return truncated_texts
    except Exception as e:
        logger.warning(f"Failed to truncate: {e}")
        return texts  # SILENT FALLBACK — original texts returned even if oversized
```

**Three smells flagged:**

1. **3-chars-per-token estimate is imprecise.** Actual ratio varies: English ~4 chars/token, code ~3, CJK ~1-2. Char-level slice can OVER- OR UNDER-truncate. LoopScaleRag should use tiktoken's exact decoded slice (`enc.decode(enc.encode(text)[:max_tokens])`).

2. **`contextlib.suppress(Exception)` wrapper at openai.py:109** swallows ALL truncation errors silently — failing truncation means oversized text hits OpenAI API which then 400s. LoopScaleRag should fail-fast per Inquebrável Rule 8 (let the truncation error propagate).

3. **utils.py imports `litellm` at module top-level** — meaning even pure openai.py provider transitively pulls litellm. Q2 already flagged this; LoopScaleRag uses tiktoken directly.

**Recommendation para LoopScaleRag `OpenAIEmbedder` (Q5 → R3 + ADR D3):**

```typescript
// src/embedders/openai-embedder.ts (R1.3 implementation target)
const MODEL_TO_TOKENIZER: Record<OpenAIEmbeddingModel, TiktokenEncoding> = {
  'text-embedding-3-small': 'cl100k_base',
  'text-embedding-3-large': 'cl100k_base',
  // text-embedding-ada-002 DEPRECATED by OpenAI; YAGNI for MVP
};
const MODEL_TO_DIMENSIONS: Record<OpenAIEmbeddingModel, readonly number[]> = {
  'text-embedding-3-small': [512, 1536],
  'text-embedding-3-large': [256, 1024, 3072],
};

export function createOpenAIEmbedder(opts: {
  model?: 'text-embedding-3-small' | 'text-embedding-3-large'; // default 'small'
  dimensions?: number;  // must be in MODEL_TO_DIMENSIONS[model]; default = last (largest)
  tokenizer?: Tokenizer;  // R1.2 contract; reuse chunker tokenizer
  maxRetries?: number;    // default 3
  initialBackoff?: number; // default 1000ms
  maxBackoff?: number;     // default 64000ms
}): Embedder {
  // Eager validation (Inquebrável Rule 8 + r2r linha 44 pattern)
  if (!process.env.OPENAI_API_KEY) throw new EmbedderError('OPENAI_API_KEY required');
  const model = opts.model ?? 'text-embedding-3-small';
  const allowedDims = MODEL_TO_DIMENSIONS[model];
  const dims = opts.dimensions ?? allowedDims[allowedDims.length - 1];
  if (!allowedDims.includes(dims)) {
    throw new EmbedderError(`dimensions ${dims} not supported for ${model}`,
      null, { allowed: allowedDims });
  }
  // ...batch + retry-with-jitter (Q4 pattern) + EXACT tiktoken truncation (NOT char-estimate)
}
```

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:22-26` (MODEL_TO_TOKENIZER)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:27-31` (MODEL_TO_DIMENSIONS Matryoshka)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:33-86` (eager validation init)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:88-94` (_get_dimensions w/ NOT_GIVEN sentinel)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:96-100` (_get_embedding_kwargs)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:102-126` (_execute_task async)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:227-243` (rerank no-op slice)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/openai.py:245-251` (tokenize_string)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/utils.py:1-36` (truncate_texts smell)

### r2r litellm.py + ollama.py provider abstraction skim (Q6 — EC-4 OK, well under 30min cap)

**Class signatures (SKIM scope per D2):**

```python
# r2r/py/core/providers/embeddings/litellm.py:25
class LiteLLMEmbeddingProvider(EmbeddingProvider):
    def __init__(self, config: EmbeddingConfig, *args, **kwargs) -> None: ...

# r2r/py/core/providers/embeddings/ollama.py:17
class OllamaEmbeddingProvider(EmbeddingProvider):
    def __init__(self, config: EmbeddingConfig): ...
```

**Both classes inherit `EmbeddingProvider` ABC** (per `r2r/py/core/base/providers/embedding.py`, captured Q4). Same template:

1. Validate `config.provider == "{provider_name}"` (string match; rejects mismatch)
2. Store provider-specific client (`litellm.embedding/aembedding` vs `ollama.Client/AsyncClient`)
3. Implement `_execute_task` async + `_execute_task_sync` sync
4. Implement `_get_embedding_kwargs(**kwargs)` (provider-specific kwargs)
5. Inherit `_execute_with_backoff_async/sync` from base (Q4 retry)
6. Inherit public `(async_)get_embedding(s)` from base (Q5 captured)

**Three approaches contrast (CRITICAL Q6 finding):**

| Aspect | OpenAI (`openai.py`, 251 LoC) | LiteLLM (`litellm.py`, 317 LoC) | Ollama (`ollama.py`, 174 LoC) |
|---|---|---|---|
| Client lib | `openai.AsyncOpenAI/OpenAI` | `litellm.embedding/aembedding` | `ollama.AsyncClient/Client` |
| API style | `client.embeddings.create(input, **kwargs)` | `litellm.aembedding(input, **kwargs)` | `client.embed(input, **kwargs)` |
| Tokenizer | tiktoken (MODEL_TO_TOKENIZER map) | litellm.token_counter (via utils) | NONE — Ollama daemon handles |
| Dimensions | MODEL_TO_DIMENSIONS table (Matryoshka strict, 3 models) | Pass-through (config.base_dimension); drops NaN | NONE — uses model native dim |
| Batching | Implicit (OpenAI API accepts list[str]) | Implicit (litellm passthrough) | **EXPLICIT loop** (`batch_size=32` default, linha 58-61) |
| Retry | Inherited from base (custom backoff w/ jitter) | Same | Same |
| Validation | EAGER OPENAI_API_KEY + model + dimension | EAGER provider name + rerank URL if used | EAGER provider name only |
| Provider-specific quirks | — | Amazon: `litellm.drop_params=True` (linha 62-64); HuggingFace API base for rerank (linha 54) | OLLAMA_API_BASE fallback to localhost:11434 (linha 36-39) |

**Insight: r2r implements 3 NATIVE providers, NOT a universal proxy.** LiteLLMEmbeddingProvider IS itself a native provider that happens to use the litellm package as its backend client — but it's a separate class from OpenAIEmbeddingProvider. r2r could have used litellm as a universal proxy for ALL providers (so litellm.py would be the ONLY impl), but chose explicit per-provider classes. Reason inferable: per-provider quirks (Amazon param drop, HuggingFace rerank, Ollama batching loop, OpenAI Matryoshka tables) don't fit a uniform abstraction cleanly.

**3-native vs 1-universal-proxy ADR rationale:**

| Strategy | Pros | Cons |
|---|---|---|
| **3-native (r2r approach)** | Explicit per-provider quirks; each impl owns its tokenizer/dimension/batching; testable in isolation | Code duplication (eager validation + `_get_embedding_kwargs` + `_execute_task` template repeated 3x); ~787 LoC total |
| **1-universal-proxy (litellm-style)** | Single point of provider dispatch; less code (?); add providers via config | Hides provider-specific quirks; debugging proxy layer is painful; pulls heavy dep tree (litellm itself has ~50 transitive deps) |
| **LoopScaleRag MVP (mirror r2r 3-native scaled to CLAUDE.md trava)** | 3 impls (stub, openai, local) — explicit per-provider semantics; ~100-150 LoC per impl; no proxy dep | Some code duplication (small inline helpers can mitigate) |

**Recommendation (Q6 → ADR D2):** **CONFIRM CLAUDE.md trava "3 providers via interface `Embedder`"** with 3 NATIVE impls. REJECT universal-proxy pattern. Rationale: per-provider quirks (Matryoshka dimensions in OpenAI, no-tokenizer-needed in local, deterministic seed in stub) don't fit a uniform proxy abstraction. Native impls are honest about provider boundaries.

**Evidência:**
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/litellm.py:25-100` (class signature + init + _get_embedding_kwargs + _execute_task async)
- `.claude/knowledge-base/references/r2r/py/core/providers/embeddings/ollama.py:17-80` (class signature + init + _get_embedding_kwargs + _execute_task async w/ EXPLICIT batching loop)
- Cross-ref Q5 openai.py (251 LoC) for comparison axis
- Cross-ref Q4 base class `EmbeddingProvider` (custom retry inherited by all 3)

---

## Coverage Corner 5 — Prior Art (Rule 9 evaluation)

### TS embedding libraries (Q7) — 5 candidatos explícitos por EC-3

WebFetch + snapshot for 5 candidates (allowlist OK — registry.npmjs.org pre-existing R1.1/R1.2). Verdict per Rule 9:

| Library | Version | License | Direct deps | Batch via API | Matryoshka dim | Retry built-in | Rule 9 verdict | Snapshot |
|---|---|---|---|---|---|---|---|---|
| `openai` (direct) | **6.41.0** (latest) | Apache-2.0 | **0** | YES (`embeddings.create({input: string[]})`) | YES (via API `dimensions` kwarg) | YES (`max_retries=2` default) | **CONFIRM with version bump** — LoopScaleRag has outdated `^4.77.0` in optionalDeps; bump to `^6.41.0` in R1.3 plan | `snapshots/76d81d9ca67cb4df.md` |
| `ai` (Vercel core) | 6.0.195 | Apache-2.0 | 4 (`@ai-sdk/gateway`, `@ai-sdk/provider`, `@opentelemetry/api`, `@ai-sdk/provider-utils`) | YES (via `embed`/`embedMany`) | Implementation-specific | Lib-dependent | **REJECT** — multi-provider gateway over-scope; CLAUDE.md trava 3 native | `snapshots/df015eb77f8a6322.md` |
| `@ai-sdk/openai` | 3.0.67 | Apache-2.0 | 2 (`@ai-sdk/provider`, `@ai-sdk/provider-utils`) | YES (via `ai` core integration) | YES | YES | **REJECT** — needs `ai` core to be useful; standalone limited value vs direct `openai` | `snapshots/d9f365cb552b2831.md` |
| `@langchain/openai` | 0.3.17 | MIT | 4 (`js-tiktoken`, `openai`, `zod`, `zod-to-json-schema`) + peer `@langchain/core` | YES (`embedDocuments(string[])`) | Pass-through | Via langsmith | **REJECT** — 14+ transitive entries net cost (Q3 evidence) | Cross-ref Q3 R1.2 cache + this Q3 |
| `openai-edge` | 1.2.3 | MIT | 0 | YES (via fetch) | YES (recent) | NO (manual) | **REJECT — DEPRECATED** by upstream; "The official OpenAI SDK now supports edge runtimes" | `snapshots/4fa230f7898db829.md` |

**Q7 Conclusion — CONFIRM direct `openai@^6.41.0`:**

**Recommended:** LoopScaleRag bumps `optionalDependencies.openai` from `^4.77.0` (outdated 4.x) → `^6.41.0` in R1.3 implementation plan. Rationale:

1. **Zero deps** — minimal transitive footprint (Apache-2.0).
2. **Official, current** — Apache-2.0; openai-node v6.x is current major; v4.x is two majors behind.
3. **Embeddings + Matryoshka native** — `client.embeddings.create({model, input, dimensions})` accepts Matryoshka discrete values per Q5 evidence.
4. **Edge runtime supported natively** — openai-edge deprecation message confirms this; no separate edge fork needed.
5. **LoopScaleRag direct usage avoids 14+ transitive entries** vs `@langchain/openai`; aligns with CLAUDE.md trava on 3 native providers.

**Important version note for /to-plan:** Plan v1.1 mentions `openai ^4.77.0` (legacy). R1.3 implementation must bump to `^6.41.0` AND verify breaking changes (4.x → 6.x). Per openai-node CHANGELOG: 5.x and 6.x have small breaking changes in client construction + error class names. R1.3 plan should include this as a sub-task.

**Evidência:**
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/76d81d9ca67cb4df.md` (openai@6.41.0)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/df015eb77f8a6322.md` (ai@6.0.195)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/d9f365cb552b2831.md` (@ai-sdk/openai@3.0.67)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/4fa230f7898db829.md` (openai-edge@1.2.3 DEPRECATED)
- Cross-ref Q3 (@langchain/openai@0.3.17 — REJECT per 14+ transitive entries)

### TS local embedding libraries (Q8) — @xenova→@huggingface transition (EC-5 absorbed)

WebFetch + snapshot for 4 candidates. Verdict per Rule 9:

| Library | Version | License | Engines.node | ONNX/Tokenizer | Last publish | Deprecated? | Rule 9 verdict | Snapshot |
|---|---|---|---|---|---|---|---|---|
| `@xenova/transformers` | **2.17.2** (legacy) | Apache-2.0 | unspecified (browser-first) | onnxruntime-web 1.14.0 + @huggingface/jinja 0.2.2 | 2024-05-29 (~13mo stale) | NO (but stagnant) | **REJECT — superseded** by @huggingface/transformers | `snapshots/3b07cc29e1f52c2f.md` |
| `@huggingface/transformers` | **4.2.0** (current) | Apache-2.0 | unspecified | **onnxruntime-NODE 1.24.3** (server!) + onnxruntime-web + @huggingface/tokenizers 0.1.3 + @huggingface/jinja 0.5.6 + sharp 0.34.5 | ~January 2025 | NO | **ADOPT v^4.2.0** | `snapshots/fcf2671b1e1e7f45.md` |
| `onnxruntime-node` | 1.26.0 | MIT | Node 18+ | Direct ONNX binding | December 2024 | NO | **DEFER** — low-level; @huggingface/transformers provides higher-level API + pulls this transitively | `snapshots/56b1c050f03654f3.md` |
| `node-llama-cpp` | 3.18.1 | MIT | Node >=20 | LLM inference (GGUF) | recent | NO | **REJECT** — LLM-oriented; out-of-scope for R1.3 embedders | `snapshots/bad8eb3ce6e7638e.md` |

**Q8 Conclusion — ADOPT `@huggingface/transformers@^4.2.0` + CLAUDE.md terminology fix:**

EC-5 transition confirmed: `@xenova/transformers` (v2.x legacy, 2024-05) → `@huggingface/transformers` (v4.x official, 2025-01). The CLAUDE.md trava `@xenova/transformers` was correct at the time of writing but the package transitioned to Hugging Face official maintenance. The major version bump (2 → 4) reflects breaking changes; migration is one-time.

**Why ADOPT `@huggingface/transformers`:**

1. **Official Hugging Face maintenance** — replaces stagnant community fork
2. **`onnxruntime-node` dependency** — enables Node 20 SERVER inference natively (R1.3 target runtime); @xenova v2.x was browser/WASM only
3. **Recent activity** — 4 transitive deps for inference pipeline (sharp for image preprocessing, jinja for chat templates, tokenizers for fast BPE)
4. **Apache-2.0** compatible with LoopScaleRag MIT
5. **Model namespace migration:** community `Xenova/all-MiniLM-L6-v2` still accessible AND Hugging Face official `huggingface/*` models also work

**CLAUDE.md "native binding" terminology surface (EC-5):** Plus the R1.2 finding that `tiktoken` is WASM (not native), the CLAUDE.md § Componentes do pipeline needs TWO terminology fixes when R1.3 ships:
1. R1.2 surfaced: tiktoken is WASM, not native binding
2. R1.3 surfaces: `@xenova/transformers` → `@huggingface/transformers` (transition)

**Dimension cross-cut (EC-7 documented in plan):** Default community models like `Xenova/all-MiniLM-L6-v2` produce **384-dim** vectors — INCOMPATIBLE with R0.2 `vector(1536)` pgvector index. Three paths for R1.3 implementation plan to choose (this is the EC-7 ADR decision):

| Path | Description | Trade-off |
|---|---|---|
| (a) Pad 384→1536 | Local model emits 384-dim; embedder pads with zeros to 1536 | Semantic info loss; pgvector cosine still works but quality degrades |
| (b) Dual schema | Add `embeddings_local` table with `vector(384)` index alongside `embeddings vector(1536)` | Schema change; cross-provider retrieval becomes harder |
| (c) DEFER local | Ship R1.3 with stub + openai only; defer local provider to R1.4+ when measurable need exists | YAGNI honored; simplest MVP |

**Recommendation (Q8 → ADR D3 input):** Path (c) DEFER for R1.3 MVP cut. Honest about dimension mismatch reality; ships fastest. R1.4 (retrieval) doesn't need local provider to validate hybrid retrieval gate. Local provider becomes a separate R1.3.x slice when downstream need surfaces.

**Evidência:**
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/3b07cc29e1f52c2f.md` (@xenova/transformers@2.17.2 legacy)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/fcf2671b1e1e7f45.md` (@huggingface/transformers@4.2.0 — ADOPT)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/56b1c050f03654f3.md` (onnxruntime-node — DEFER, transitive via @huggingface)
- `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/bad8eb3ce6e7638e.md` (node-llama-cpp — REJECT, LLM-oriented)

---

## Cross-cutting Comparison

| Dimension | r2r (Python) | supavec (TypeScript) | LoopScaleRag implication |
|---|---|---|---|
| Interface shape | `EmbeddingProvider` ABC + 3 concrete (OpenAI, LiteLLM, Ollama) — `(async_)get_embedding(s)` + `_execute_task` + `_get_embedding_kwargs` template | `OpenAIEmbeddings` from `@langchain/openai` wrapper class with `embedQuery`/`embedDocuments`/`embedDocumentsRetryable` — single provider, langchain-wrapped | **single `Embedder` interface (mirror R1.2 D1)** + 3 factory functions: `createStubEmbedder`, `createOpenAIEmbedder`, `createLocalEmbedder` — DIP per CLAUDE.md trava |
| Primary deps | `openai>=1.99.0` + `tiktoken>=0.8.0,<0.9.0` + `httpx>=0.27.0` mandatory; `litellm`/`ollama`/`aiohttp` optional-core | `@langchain/openai@0.3.17` (brings 4 direct + ~12 via @langchain/core peer = ~14 entries Q3) | **`openai@^6.41.0` (bump from outdated `^4.77.0`)** in optionalDependencies + `@huggingface/transformers@^4.2.0` (replaces legacy @xenova) for local. Zero net cost direct openai. tiktoken@^1.0.22 already shared with R1.2 chunkers (cl100k_base encoding) |
| Batch strategy | OpenAI: implicit (API accepts list[str]); Ollama: EXPLICIT loop with `batch_size=32` default; LiteLLM: passthrough | langchain `embedDocuments(texts)` implicit batching via openai client | **implicit for OpenAI** (API native list[str]), **EXPLICIT loop for local** (mirror r2r Ollama pattern with configurable batch_size, default 32). Cross-cut R1.2 Chunkers' `ChunkedFragment.text` as input contract |
| Dimension handling | OpenAI: `MODEL_TO_DIMENSIONS` table — Matryoshka **DISCRETE** values per model (3-small: [512, 1536]; 3-large: [256, 1024, 3072]); LiteLLM: pass-through w/ NaN drop; Ollama: native model dim | langchain: pass-through via `OpenAIEmbeddings({modelName, dimensions})` config | **Matryoshka discrete dimensions** (TableType per model, validate at construct); R0.2 schema `vector(1536)` index supports 3-small@1536 + ada-002@1536; **3-large + local needs separate handling** (R1.3 → R1.4 schema decision per EC-7) |
| Test pattern | Mock at consumer boundary via `create_autospec(OpenAIEmbeddingProvider)` (r2r test_routes.py:24,56,58); NO direct unit test of `_execute_task` | NONE in TS (Python Ragas eval at supavec/eval/) | **stub-embedder.ts as fixture** (mirror R0.3 stub pattern already shipped); OpenAI/Local impls Vitest-mocked at client boundary (`vi.mock('openai')`/`vi.mock('@huggingface/transformers')`); integration tests gated by env var (`OPENAI_API_KEY`) |
| Provider abstraction | 3 NATIVE class impls; per-provider quirks (Matryoshka tables in OpenAI, batch loop in Ollama, Amazon param-drop in LiteLLM) | langchain abstraction layer — single OpenAI Provider class | **CONFIRM CLAUDE.md trava: 3 NATIVE impls**, REJECT universal proxy (litellm-style). Per-provider quirks too provider-specific to fit uniform abstraction (D2) |
| Retry strategy | Custom exponential backoff w/ jitter in base class `EmbeddingProvider._execute_with_backoff_async/sync` (config: max_retries=3, initial=1s, max=64s) — pure stdlib `asyncio.sleep + random.uniform` | langchain has built-in retry (via langsmith) | **LoopScaleRag inline retry helper** mirroring r2r base class — `executeWithBackoff(fn, {maxRetries=3, initialBackoff=1000ms, maxBackoff=64000ms})` w/ jitter via `Math.random() * backoff`. Pure stdlib (`setTimeout`) — no external retry dep |
| Validation strategy | EAGER at `__init__` (r2r openai.py:44 OPENAI_API_KEY raise; linha 67 model in MODEL_TO_TOKENIZER; linha 73 dimension in MODEL_TO_DIMENSIONS) — fail-fast Inquebrável Rule 8 | EAGER via langchain `OpenAIEmbeddings` constructor | **EAGER OPENAI_API_KEY validation at construct** (mirror r2r linha 44 pattern); **EAGER model + dimension validation** against LoopScaleRag's TableType per provider. Construct-time error vs first-embed-call error |
| Truncation | r2r `truncate_texts_to_token_limit` uses `litellm.token_counter` + CHAR-level slice (3-chars/token estimate — SMELL); wrapped in `contextlib.suppress(Exception)` (silent fallback — SMELL) | NONE explicit | **PRECISE tiktoken truncation** via `enc.decode(enc.encode(text)[:maxTokens])` (token-exact, not char-estimate); **fail-loud** on truncation error (NOT swallow per Inquebrável Rule 8) |

## ADRs

### D1 — `Embedder` interface shape: single interface + 3 native factory functions

**Decision:** R1.3 ships **one interface `Embedder`** with `embed(text: string, opts?)` + `embedBatch(texts: string[], opts?)` signature + 3 factory functions: `createStubEmbedder(opts?)`, `createOpenAIEmbedder(opts)`, `createLocalEmbedder(opts)`. Mirrors R1.2 `Chunker<TIn>` pattern (D1). Optional `dispose?()` for WASM lifecycle (mirrors R1.2 `Tokenizer.dispose`).

**Rationale:** Mirrors R1.1 `Loader<TIn>` + R1.2 `Chunker<TIn>` interface shape (consistency across pipeline modules). 3 native impls covers the MVP per CLAUDE.md trava. Each impl owns its provider-specific semantics (Matryoshka tables for OpenAI, ONNX init for local, deterministic hash for stub) without trying to fit them into a uniform proxy abstraction.

**Alternatives considered:**
- **Multi-strategy plugin via `provider` enum + dispatch:** rejected — r2r's `_get_embedding_kwargs` template proves provider-specific quirks (Amazon param-drop, OLLAMA_API_BASE, NOT_GIVEN sentinel for ada-002) don't fit a uniform shape cleanly.
- **Single `OpenAIEmbedder` only, defer local + stub:** rejected — stub is needed TODAY for R0.x integration tests (deterministic CI without OpenAI tokens); local can DEFER per EC-7 D3 path (c).
- **Class-based with `extends EmbedderBase`:** rejected — LoopScaleRag baseline is factory functions per R1.1 + R1.2 (consistency).

**Consequences:**
- Drop-in consistent with R1.1 + R1.2 public surface (`looprag/embedders` follows `looprag/loaders` + `looprag/chunkers` precedent).
- Stub-embedder can keep its R0.3 form (already shipped in `tests/integration/_helpers/stub-embedder.ts`) — just promoted to `src/embedders/stub-embedder.ts` as public.
- `dispose()` optional surfaces lifecycle for local provider (@huggingface/transformers loads ONNX models with GPU/CPU resources).

### D2 — Provider abstraction: 3 NATIVE impls, REJECT universal proxy

**Decision:** LoopScaleRag implements **3 native `Embedder` factory functions** (stub, openai, local), NOT a universal proxy à la litellm. Each owns its provider-specific tokenization, dimension handling, retry semantics, and validation rules. No `litellm` equivalent dep.

**Rationale:** Q6 evidence shows r2r has 3 separate native classes (`OpenAIEmbeddingProvider`, `LiteLLMEmbeddingProvider`, `OllamaEmbeddingProvider`) despite litellm being a universal proxy lib. r2r could have used litellm as the ONLY impl but chose NOT to because per-provider quirks (Matryoshka tables, batch loops, Amazon drop_params) don't fit a uniform shape. CLAUDE.md trava "3 providers via interface Embedder (DIP)" was the right call — confirmed by r2r evidence.

**Alternatives considered:**
- **Adopt `litellm` Python equivalent (e.g., a TS proxy lib):** no equivalent exists in TS ecosystem; closest is Vercel `ai` SDK (Q7 REJECT — gateway-style multi-provider over-scope).
- **Adopt `@langchain/openai` as single OpenAIEmbedder wrapper:** rejected via Q3 evidence (14+ transitive entries net cost for thin wrapper around `openai` client LoopScaleRag already uses).
- **Add a 4th provider (Anthropic, Cohere, Voyage) speculatively:** rejected per Inquebrável Rule 11 (YAGNI) — CLAUDE.md trava is 3; add more only when consumer demand exists.

**Consequences:**
- Each provider impl is testable in isolation (Vitest `vi.mock` at client boundary).
- Code duplication minimal — shared helpers (`executeWithBackoff`, `validateEnvVar`) can live in `src/embedders/_internal/` (mirror R1.1 `_section-walk.ts`, R1.2 `_separators.ts` precedent).
- Future expansion to N providers (R2.x+) easy — just add factory; consumers import what they need via subpath.

### D3 — Dimension handling: Matryoshka discrete + DEFER local provider for R1.3 MVP

**Decision:** LoopScaleRag `OpenAIEmbedder` ships with **`MODEL_TO_DIMENSIONS` table mirroring r2r's openai.py:27-31** — DISCRETE values per model:
- `text-embedding-3-small`: `[512, 1536]`
- `text-embedding-3-large`: `[256, 1024, 3072]`
- `text-embedding-ada-002`: NOT exposed (deprecated by OpenAI)

Construct validates `opts.dimensions ∈ MODEL_TO_DIMENSIONS[opts.model]`; defaults to last (largest) value when omitted. **DEFER `createLocalEmbedder`** to R1.3.x post-MVP (path (c) per EC-7) — `@huggingface/transformers` default models (`Xenova/all-MiniLM-L6-v2` → 384-dim) incompatible with R0.2 `vector(1536)` pgvector index without padding/projection (semantic info loss).

**Rationale:** EC-2 absorbed — Matryoshka is discrete per model, not arbitrary; R0.2's `dimensions integer NOT NULL` column accepts any int but pgvector index `vector(1536)` is hardcoded. R1.4 (retrieval) gate `score >= 0.7` validates with OpenAI-only (1536-dim native). DEFER local provider keeps R1.3 MVP scope minimal + ships fastest. R1.3.x or R2.x can add local provider WITH schema migration to support multiple dimensions.

**Alternatives considered:**
- **Path (a) pad 384→1536 with zeros:** rejected — semantic info loss; pgvector cosine score quality degrades materially.
- **Path (b) dual schema (`embeddings` + `embeddings_local`):** rejected for R1.3 — schema migration mid-cycle complicates R1.4 retrieval gate validation; cross-provider hybrid retrieval becomes harder.
- **Ship `text-embedding-3-large@3072`:** would also need new index `vector(3072)`; deferred to same path as local.

**Consequences:**
- R1.3 MVP ships stub + openai only (`text-embedding-3-small@1536` default; `text-embedding-3-small@512` configurable via Matryoshka).
- CLAUDE.md gate `cosine(embed(x), embed(x)) == 1.0` measurable for stub + openai.
- R1.4 retrieval gate `score >= 0.7` validates with openai@1536 directly.
- Local provider becomes follow-up plan `r1-3-1-local-embedder` with schema migration + dual-table design OR `r1-3-2-multi-dimension-schema`.
- CLAUDE.md text terminology updates surfaced for R1.3 implementation T0:
  1. `tiktoken (native binding)` → `tiktoken (WASM)` (R1.2 carryover)
  2. `@xenova/transformers` → `@huggingface/transformers` (R1.3 Q8 transition)
  3. `openai (production, already in optionalDependencies)` → bump from `^4.77.0` to `^6.41.0`

### D4 — Eager validation + custom retry with jitter (no external retry lib)

**Decision:** All embedder factories perform **eager validation at construct time** (env var presence + model + dimension whitelist); retry implemented via internal `executeWithBackoff` helper (exponential backoff capped at 64s, jitter via `Math.random() * backoff`). NO external retry dep (`p-retry`, `axios-retry`, etc.).

**Rationale:** Mirrors r2r's `EmbeddingProvider._execute_with_backoff_async/sync` base class (Q4 evidence) — pure stdlib `asyncio.sleep` + `random.uniform`; r2r doesn't use tenacity/backoff lib. LoopScaleRag stdlib equivalent: `setTimeout` + `Math.random()`. Plus: openai client has its own retry (`max_retries=2` default) that LoopScaleRag's wrapper EXTENDS, not replaces. Configuration: `{ maxRetries=3, initialBackoff=1000ms, maxBackoff=64000ms }` matches r2r defaults.

**Alternatives considered:**
- **Use openai client's built-in retry (`max_retries` constructor option):** complementary — LoopScaleRag wrapper retries higher-level errors (network, auth recovery); openai client handles its own 429/500 retry.
- **Adopt `p-retry` (npm)**: REJECT — adds dep for stdlib functionality; r2r evidence shows base class custom impl is sufficient.

**Consequences:**
- Construction time exceptions vs first-embed-call exceptions (Inquebrável Rule 8 honored).
- Jitter prevents thundering herd at retry boundary.
- Tests use `vi.useFakeTimers()` to fast-forward backoff in unit tests.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | **Ship `Embedder` interface + 2 impls (stub + openai)** in `src/embedders/`, expose via `looprag/embedders` subpath. Mirror R1.1+R1.2 pattern (interface in `types.ts`, factory functions, barrel `index.ts`). | D1, R1.1+R1.2 precedent | HIGH |
| 2 | **DEFER `createLocalEmbedder`** to R1.3.x follow-up plan. EC-7 path (c) — local model dimension mismatch with R0.2 schema unresolved; R1.3 MVP ships fastest by deferring. R1.4 retrieval gate validates with openai@1536. | D3, EC-7 | HIGH |
| 3 | **Adopt `openai@^6.41.0`** (bump from outdated `^4.77.0`). Zero deps, official, current major. Surface 4.x → 6.x breaking-changes as R1.3 T0 sub-task. | Q7 verdict | HIGH |
| 4 | **Use direct `openai` package, REJECT `@langchain/openai`** (Q3 evidence: 14+ transitive entries net cost) AND REJECT `ai` SDK (Vercel multi-provider over-scope). Inquebrável Rule 9 honored. | Q3, Q7, D2 | HIGH |
| 5 | **Implement `MODEL_TO_DIMENSIONS` table** mirroring r2r openai.py:27-31 — Matryoshka discrete values per model. Construct validates `opts.dimensions ∈ MODEL_TO_DIMENSIONS[opts.model]`; default = last (largest). | D3, Q5 EC-2 | HIGH |
| 6 | **Implement `MODEL_TO_TOKENIZER` map** all-`cl100k_base` for text-embedding-3 family (per Q5 evidence). **Reuse R1.2 tokenizer instance** — LoopScaleRag chunkers already use `cl100k_base` by default. No new tokenizer init. | Q5 EC-6, R1.2 cross-cut | HIGH |
| 7 | **PRECISE tiktoken truncation** via `enc.decode(enc.encode(text).slice(0, maxTokens))` — token-exact, NOT char-estimate (r2r utils.py 3-chars/token smell). FAIL-LOUD on truncation error (NOT swallow per Inquebrável Rule 8). | Q5, Inquebrável Rule 8 | MEDIUM |
| 8 | **Eager `OPENAI_API_KEY` validation** at construct (mirror r2r openai.py:44-46 pattern). Construct-time error vs first-embed-call error — fail-fast. | Q4, D4 | HIGH |
| 9 | **Inline `executeWithBackoff` helper** mirroring r2r base class — exponential backoff w/ jitter, `{ maxRetries=3, initialBackoff=1000ms, maxBackoff=64000ms }` defaults. Pure stdlib (`setTimeout` + `Math.random`); NO `p-retry` or external dep. | Q4, D4 | HIGH |
| 10 | **Stub embedder design:** deterministic vector via hash(text) seed + dimension-correct output (default 1536-dim to match R0.2 pgvector index). Existing R0.3 `tests/integration/_helpers/stub-embedder.ts` is the reference — promote to `src/embedders/stub-embedder.ts` as public via `looprag/embedders`. | D1, Q1 cache | HIGH |
| 11 | **R1.3 implementation plan T0 phase** absorbs 5 R1.2 review caveats AND R1.3 CLAUDE.md terminology updates: (a) `tiktoken (native binding)` → `tiktoken (WASM)`; (b) `@xenova/transformers` → `@huggingface/transformers` (when local provider ships); (c) `openai ^4.77.0` → `openai ^6.41.0` in optionalDependencies. | R1.2 review carryover + Q7+Q8 EC-5 | HIGH |
| 12 | **Test pattern:** stub-embedder fixture for integration (R0.3 already shipped); OpenAI impl mocked at client boundary via `vi.mock('openai')` for unit tests; integration tests gated by `OPENAI_API_KEY` env (skip if absent). Mirror r2r `create_autospec` pattern. | Q1, R0.3 precedent | MEDIUM |
| 13 | **Dogfood gate per CLAUDE.md:** `cosine(embed(x), embed(x)) === 1.0` (determinism) AND `pairwise_max_cosine_between_distinct_inputs < 0.95` (separation). Implementable on stub-embedder AND openai-embedder (latter via fixture vectors cached, NOT live API call). | CLAUDE.md trava, R1.3 Dogfood | HIGH |
| 14 | **R1.3 implementation plan MUST include `## Integration Tests` section** per contracts-and-integration-tests-golden-rule. Declare consumed contracts (`looprag/loaders`, `looprag/chunkers`, `looprag/contract/chunk`) + NEW subpath `looprag/embedders` + NEW test files (`tests/integration/embedders/{stub,openai,dogfood-gate}.test.ts`). | R1.2 golden rule precedent | HIGH |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| TBD | TBD | TBD |

## Halt-loop progress (audit trail)

- Iterations used: 9 / 150
- Questions answered: 8 / 8
- Questions blocked: 0
- Citations verified: 41+ (local refs/) + 8 URL snapshots
- Promise emitted at iteration: 9 (this iteration)

### Per-question iteration map

| Iter | Question | Corner | Outcome |
|---|---|---|---|
| 1 | Q1 | tests | done — r2r mock at consumer boundary via `create_autospec` (test_routes.py:24,56,58); supavec empty; LoopScaleRag stub-embedder greenfield design |
| 2 | Q2 | deps | done — openai+tiktoken+httpx mandatory; litellm/ollama/aiohttp optional; utils.py imports litellm (SMELL LoopScaleRag rejects) |
| 3 | Q3 | deps | done — `@langchain/openai@0.3.17` = 14+ transitive entries net cost vs direct `openai` zero deps |
| 4 | Q4 | tools | done — eager OPENAI_API_KEY validation (linha 44); custom exponential backoff with jitter in base class (no tenacity); OLLAMA_API_BASE env |
| 5 | Q5 | techniques | done — MODEL_TO_TOKENIZER all `cl100k_base`; MODEL_TO_DIMENSIONS Matryoshka DISCRETE (3-small: [512,1536]; 3-large: [256,1024,3072]); char-estimate truncation SMELL |
| 6 | Q6 | techniques | done — 3 native impls (OpenAI 251 LoC / LiteLLM 317 LoC / Ollama 174 LoC); rejects universal-proxy pattern; per-provider quirks |
| 7 | Q7 | prior_art | done — CONFIRM `openai@^6.41.0` (bump from 4.x); REJECT ai (Vercel)/`@ai-sdk/openai`/`@langchain/openai`/`openai-edge` (deprecated) |
| 8 | Q8 | prior_art | done — ADOPT `@huggingface/transformers@^4.2.0` (replaces legacy `@xenova/transformers@2.17.2`); REJECT `node-llama-cpp` (LLM-oriented) |
| 9 | (synth) | n/a | D1+D2+D3+D4 ADRs + Cross-cutting Comparison (9 dimensions) + 14 Recommendations |

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r1-3-embedders-plan.md` v1.1
- Edge-case review: `.claude/knowledge-base/reviews/r1-3-embedders-edge-cases-2026-06-03.md` (8 ECs absorbed)
- Plan-confidence: `.claude/knowledge-base/reviews/r1-3-embedders-discover-plan-confidence-2026-06-03.{json,md}` (verdict SHIPPABLE_WITH_CAVEATS 89)
- Upstream contracts: `src/chunkers/types.ts:ChunkedFragment` (R1.2 input), `src/vectorstore/schema.ts:112-162` (R0.2 embeddings table, multi-provider design)
- Project rules: `.claude/rules/architecture.md`, CLAUDE.md § Componentes do pipeline
