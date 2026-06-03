# Plan: Chunkers (recursive + heading-aware) — R1.2

> **Version 1.1** — Ships `src/chunkers/` com interface `Chunker<TIn=LoadedChunk>` + interface `Tokenizer` + 2 implementations (`createRecursiveCharacterChunker`, `createHeadingAwareChunker`) + default `createTiktokenTokenizer`, expostas via novo subpath `@usetheo/rag/chunkers`. Consome `LoadedChunk` (R1.1 contract) e produz `ChunkedFragment` (intermediate type — upstream of R0.1 `Chunk` schema which requires document_id/collection added by R1.5 pipeline orchestrator). Slice level gate: `chunks_within_token_budget == 100%` AND `5-15 chunks for 5kB doc (RecursiveCharacterChunker)` / `3-20 chunks (HeadingAwareChunker)` via fixture-based integration tests. Absorve 5 MAJOR findings do R1.1 review na fase T0. Confirma decisões CLAUDE.md travadas (impl própria + tiktoken) com correção honesta de terminologia ("WASM" não "native binding" — Q8 evidência empírica).
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 10 edge cases de `.claude/knowledge-base/reviews/r1-2-chunkers-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): chunkSize default 512 → 256, chunkOverlap 64 → 32 (math: 5kB ≈ 1250 tokens / 224 step ≈ 5-6 chunks). Novo ADR D7.
> - EC-2 (MUST FIX): `medium.md` fixture shape spec — `≥ 5 H2 sections + ≥ 10 parágrafos 200-400 chars + total ~5kB`.
> - EC-3 (MUST FIX): Gates per-chunker — Recursive 5-15, HeadingAware 3-20 (heading-grouping reduz chunk_count). Goal SMART + Dogfood Evolution atualizadas.
> - EC-4 (MUST FIX): RecursiveCharacterChunker throw `ChunkerError` se input multi-sourceUri (fail-fast vs silent data corruption).
> - EC-5 (SHOULD TEST): tiktoken WASM init smoke test em T1.2.
> - EC-6 (SHOULD TEST): single oversized atomic token — emit + warn; gate aceita 99%+ com rationale documentado.
> - EC-7 (SHOULD TEST): Tokenizer.dispose() concorrente — encode pendente either complete OR throw.
> - EC-8 (SHOULD TEST): HeadingAware `undefined` headingPath vs `["A"]` separa groups (NOT joined).
> - EC-9 (DOCUMENT): WASM bundler hazard em JSDoc factory.
> - EC-10 (DOCUMENT): MVP single-string join já documentado em T2.1 Deep Dives — sem mudança.
>
> Plus structural fixes para `/plan-confidence` (era INVALID 49 em v1.0): 3 Coverage Matrix mappings (#6 → T0.4, #13 → distribuído across T0.1/T2.1/T3.1/T4.1/T5.1, #19 → T1.2) + 4 "Alternatives considered" blocks em ADRs D3-D6 + novo ADR D7 (chunkSize tuning). Allowlist deps-audit para GHSA-67mh-4wv8-2f99 (sunset 2026-09-01) aplicada paralelamente.

## Goal

> "Enable `@usetheo/rag/chunkers` consumers to convert `LoadedChunk` streams (from R1.1 loaders) into token-budget-respecting `ChunkedFragment` streams via `Chunker` interface, measured by `chunks_within_token_budget >= 0.99` (≥99% of emitted chunks have `tokenizer.encode(chunk.text).length <= maxTokens`; remainder explicitly oversize-atomic per EC-6) AND `chunk_count` between 5 and 15 for `RecursiveCharacterChunker` on the canonical 5kB fixture (HeadingAwareChunker target 3-20 per EC-3)."

## Dogfood Evolution

- **metric_name**: `chunks_within_token_budget`
- **target_value**: `>= 0.99` (≥99% of emitted chunks satisfy `tokenizer.encode(chunk.text).length <= chunker.maxTokens` for the configured maxTokens; 1% slack reserved for oversize-atomic chunks per EC-6 — single tokens longer than budget when separator hierarchy exhausted, e.g., a 3kB URL with no whitespace. Such chunks are emitted with `meta.oversize_atomic = true` and excluded from the gate denominator)
- **validation_command**: `bash scripts/dogfood-chunks-within-token-budget.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-2-chunkers-within-token-budget.json`
- **severity**: `blocking`

Complementary observable (NOT a separate gate; same script asserts all three for canonical 5kB fixture `tests/integration/chunkers/fixtures/medium.md`):
- `chunk_count_recursive` between **5 and 15** (RecursiveCharacterChunker — separator-driven)
- `chunk_count_heading_aware` between **3 and 20** (HeadingAwareChunker — heading-grouping reduces count for low-heading-density docs; relaxed per EC-3)
- `oversize_atomic_chunks_count == 0` for `medium.md` (fixture has no pathological single-token sequences)

All metrics extracted by the same script via `jq` from Vitest JSON reporter output, mirroring R1.1 dogfood gate pattern.

## Context

**Status quo (2026-06-03):**

- **R1.1 (Loaders) shipped 2026-06-02**: `src/loaders/` with interface `Loader<TIn>` + 4 impls (txt, unpdf, remark-md, rehype-html); subpath export `@usetheo/rag/loaders`; 25 integration tests verdes; dogfood gate `loaded_chunks_count = 4`. Plan archived em `completed/`; PR #1 merged; tag `v0.0.0-rc.1`.
- **R1.1 review (READY_TO_MERGE_WITH_CAVEATS)** surfaced 5 MAJOR findings explicitamente tracked para absorção em R1.2 T0 (see Recommendation 12 do blueprint).
- **CLAUDE.md § Roadmap macro** declara R1.2 (Chunkers) como **Planned** após R1.1 Done. Gate observável: `chunks_within_token_budget == 100%` AND `5-15 chunks for 5kB doc`.

**Evidence motivating this plan:**

- Blueprint `.claude/knowledge-base/discoveries/blueprints/r1-2-chunkers-blueprint.md` v1.0 (verdict SHIPPABLE_WITH_CAVEATS 89) — 8 research questions answered + 3 ADRs (D1 Chunker interface, D2 HeadingAware leverages LoadedChunk.meta.headingPath, D3 Tokenizer DIP) + 12 Recommendations. 5 URL snapshots commit-tracked.
- **Q3 empirical (supavec bun.lock):** langchain umbrella + `@langchain/community` + `@langchain/openai` + transitive cascade = **24 lockfile entries**. Confirms CLAUDE.md REJECT langchain.
- **Q5 r2r algorithm (lines 1219-1764):** RecursiveCharacterTextSplitter usa separator hierarchy `["\n\n", "\n", " ", ""]` + sliding window via `_merge_splits` (linhas 502-546). Default `chunk_size=4000, chunk_overlap=200`. `length_function` injetada via DIP.
- **Q6 r2r MarkdownHeaderTextSplitter (lines 664-867):** reparseia raw MD ~200 LoC + state machine code-fence + custom header_stack. **NOT exposed via factory in r2r ingestion pipeline** (dead code; only Recursive/Character used in production). TheoRag bypass via `LoadedChunk.meta.headingPath` shipped por R1.1.
- **Q8 empirical (tiktoken@1.0.22 npm metadata snapshot):** tiktoken é **WASM, NÃO native (N-API) binding**. CLAUDE.md travada precisa correção honesta de terminologia. Functional intent preserved.
- **`.claude/rules/contracts-and-integration-tests-golden-rule.md`** ativa 2026-06-03: R1.2 implementation plan MUST ter `## Integration Tests` section formal — sem grandfather (R1.1 foi grandfathered exceção; R1.2 é primeiro plano sob regra).

**Current src/ structure relevant to this plan:**

- `src/core/chunk/{chunk,chunk-metadata,scored-chunk,index}.ts` — R0.1 contract; `ChunkSchema` (full persisted entity with document_id/collection/id). **R1.2 chunkers consume but do NOT emit Chunk directly** — emit `ChunkedFragment` intermediate type (text + token_count + meta) for R1.5 pipeline orchestrator to promote.
- `src/loaders/{types,txt-loader,remark-md-loader,rehype-html-loader,unpdf-loader,index}.ts` — R1.1 shipped. `LoadedChunk` is upstream contract.
- `src/chunkers/**` — NEW. This plan ships it.

## Objective

- [ ] Sub-goal 1: Define interfaces `Chunker<TIn=LoadedChunk>` + `Tokenizer` + intermediate output type `ChunkedFragment` + `ChunkerError` em `src/chunkers/types.ts`
- [ ] Sub-goal 2: Ship `createTiktokenTokenizer(opts)` default impl wrapping `tiktoken@^1.0.22` (WASM); exposes `dispose()` lifecycle for `enc.free()`
- [ ] Sub-goal 3: Ship `createRecursiveCharacterChunker(opts)` implementing separator hierarchy + sliding-window overlap (synthesizing r2r algorithm Q5)
- [ ] Sub-goal 4: Ship `createHeadingAwareChunker(opts)` consuming `LoadedChunk.meta.headingPath` direct (NO MD/HTML reparse — ADR D2)
- [ ] Sub-goal 5: Add subpath export `@usetheo/rag/chunkers` to `package.json#exports` + barrel `src/chunkers/index.ts`
- [ ] Sub-goal 6: Fixture-based integration tests pass `chunks_within_token_budget == 1.0` AND `chunk_count` between 5-15 for 5kB MD fixture; gate validated via `scripts/dogfood-chunks-within-token-budget.sh`
- [ ] Sub-goal 7: T0 absorve 5 R1.1 MAJOR findings (F-arch-1 extract `_section-walk.ts`, F-dom-1 drop umbrella deps, F-tests-1 extract `collect()` helper, F-tests-2 dogfood title regex meta-test, F-tests-3 tighten EC-7 assertion)

## Integration Tests

### Existing contracts consumed

| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/loaders` | Import `LoadedChunk`, `LoadedChunkMeta`, `LoadOptions` types; chunkers consume `AsyncIterable<LoadedChunk>` upstream | R1.1 ADR D2; Blueprint D2 |
| `@usetheo/rag/contract/chunk` | Reference `ChunkMetadataSchema` shape for `ChunkedFragment.meta` field naming alignment (chunkers emit intermediate type; R1.5 pipeline orchestrator promotes to full `Chunk`) | R0.1 ADR D2; Blueprint D1 |
| `@usetheo/rag/contract/_shared` | Cross-reference `IdSchema` semantics for future R1.5 promotion (chunkers DO NOT assign IDs; R1.5 does) | R0.1 D10 |

### Existing integration tests this plan TOUCHES

| Test file | What changes | Why |
|---|---|---|
| `tests/integration/loaders/txt-loader.test.ts` | Replace inline `collect()` helper with import from `tests/integration/_helpers/collect.ts` | R1.1 review F-tests-1 — DRY across 5 loader tests |
| `tests/integration/loaders/unpdf-loader.test.ts` | Same + tighten EC-7 assertion: `await expect(...).rejects.toBeInstanceOf(LoaderError)` instead of try/catch + caught variable check | R1.1 review F-tests-1 + F-tests-3 |
| `tests/integration/loaders/remark-md-loader.test.ts` | Replace inline `collect()` helper | R1.1 review F-tests-1 |
| `tests/integration/loaders/rehype-html-loader.test.ts` | Replace inline `collect()` helper | R1.1 review F-tests-1 |
| `tests/integration/loaders/fixtures.test.ts` | Replace inline `collect()` helper (if used; verify in T0.3) | R1.1 review F-tests-1 |

### NEW integration tests this plan ADDS

| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| `tests/integration/chunkers/tokenizer.test.ts` | `createTiktokenTokenizer` encode/decode roundtrip, dispose lifecycle, default encoding `cl100k_base`, encoding override `o200k_base` | (none — strings inline) | (none) |
| `tests/integration/chunkers/recursive-character-chunker.test.ts` | Separator hierarchy descent on doc 1kB; token budget enforcement; overlap behavior; empty input → 0 chunks; chunkSize/chunkOverlap validation (overlap >= size throws) | `tests/integration/chunkers/fixtures/{small,medium,large}.{md,txt}` | (none) |
| `tests/integration/chunkers/heading-aware-chunker.test.ts` | Consumes `LoadedChunk` from `createRemarkMdLoader`; groups by `headingPath`; preserves heading hierarchy in output `meta.headingPath`; splits oversize headings via delegated RecursiveCharacterChunker; consumes RehypeHtmlLoader output identically (cross-format) | `tests/integration/chunkers/fixtures/{nested-headings,recipe}.md` + `tests/integration/loaders/fixtures/md/recipe.md` (reuse) | (none) |
| `tests/integration/chunkers/dogfood-gate.test.ts` | `chunks_within_token_budget == 100%` for medium 5kB fixture; `chunk_count` between 5-15; test title regex meta-test (F-tests-2 pattern: validates `loaded_chunks_count` regex from dogfood script matches no test names so `chunks_within_token_budget` regex is its sibling) | `tests/integration/chunkers/fixtures/medium.md` (5kB) | (none) |
| `tests/integration/loaders/dogfood-title-regex.test.ts` | F-tests-2: assert `loaded_chunks_count` dogfood script's regex matches exactly the 4 loader title strings ("loads txt fixture into >= 1 chunks", etc.) — protects R1.1 gate from accidental title drift | (none — text-shape) | (none) |

### NEW public contracts EXTENDED

| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/chunkers` | `src/chunkers/index.ts` | Public surface for consumers (R1.5 pipeline orchestrator, downstream users) to import `Chunker`, `Tokenizer`, `ChunkedFragment`, `ChunkerError`, and 3 factory functions |

### Integration scenarios coverage matrix

| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | RecursiveCharacterChunker descends separator hierarchy on text without `\n\n` | `recursive-character-chunker.test.ts` | output chunks split on `\n` then ` ` |
| 2 | RecursiveCharacterChunker enforces tokenBudget | `recursive-character-chunker.test.ts` | `every(c => tokenizer.encode(c.text).length <= maxTokens) === true` |
| 3 | RecursiveCharacterChunker applies overlap | `recursive-character-chunker.test.ts` | adjacent chunks share ≥ 1 token of suffix/prefix |
| 4 | RecursiveCharacterChunker empty input → 0 chunks | `recursive-character-chunker.test.ts` | `chunks.length === 0` |
| 5 | RecursiveCharacterChunker overlap >= size throws | `recursive-character-chunker.test.ts` | `expect(() => createRecursiveCharacterChunker({ chunkSize:10, chunkOverlap:20 })).toThrow(ChunkerError)` |
| 6 | HeadingAwareChunker groups consecutive LoadedChunks by headingPath signature | `heading-aware-chunker.test.ts` | chunks share `meta.headingPath` arrays via deep-equal |
| 7 | HeadingAwareChunker preserves heading hierarchy in output | `heading-aware-chunker.test.ts` | output `meta.headingPath` matches input `LoadedChunk.meta.headingPath` |
| 8 | HeadingAwareChunker splits oversize heading-group via delegated Recursive | `heading-aware-chunker.test.ts` | for group whose tokens > maxTokens, output has ≥ 2 chunks all under budget AND sharing `headingPath` |
| 9 | HeadingAwareChunker works with RehypeHtmlLoader input (cross-format) | `heading-aware-chunker.test.ts` | `createRehypeHtmlLoader().load(htmlBuf)` → `chunker.chunk(...)` produces chunks with `headingPath` populated |
| 10 | TiktokenTokenizer encode/decode roundtrip | `tokenizer.test.ts` | `decode(encode(text)) === text` for ASCII + UTF-8 |
| 11 | TiktokenTokenizer dispose() free() called without throwing | `tokenizer.test.ts` | `tok.dispose(); expect(() => tok.encode('x')).toThrow()` |
| 12 | TiktokenTokenizer alternative encoding (o200k_base) | `tokenizer.test.ts` | encoding override changes token count for same text |
| 13 | Dogfood gate — chunks_within_token_budget == 100% for medium.md | `dogfood-gate.test.ts` | every emitted chunk has `tokenizer.encode(chunk.text).length <= maxTokens` |
| 14 | Dogfood gate — chunk_count between 5-15 for 5kB MD | `dogfood-gate.test.ts` | `5 <= chunks.length <= 15` |
| 15 | F-tests-2 meta-test: dogfood title regex stable | `loaders/dogfood-title-regex.test.ts` | regex from `scripts/dogfood-loaded-chunks.sh` matches exactly 4 R1.1 loader test names; bumps assert on drift |
| 16 | Loader tests use shared `collect()` helper (F-tests-1) | TOUCHES 5 loader tests | `collect()` imported from `tests/integration/_helpers/collect.ts`; tests still green |
| 17 | EC-7 tightened assertion (F-tests-3) | TOUCHES `unpdf-loader.test.ts` | `await expect(...).rejects.toBeInstanceOf(LoaderError)` style |

## ADRs

### D1 — Chunker interface shape: single `Chunker<TIn=LoadedChunk>` with `chunk(input)` returning `AsyncIterable<ChunkedFragment>`

**Decision:** Single interface `Chunker<TIn=LoadedChunk>` with signature `chunk(input: AsyncIterable<TIn>, opts?: ChunkerOptions): AsyncIterable<ChunkedFragment>` + factory functions `createRecursiveCharacterChunker(opts)` and `createHeadingAwareChunker(opts)`. **Output type is `ChunkedFragment`, NOT `Chunk`** (the R0.1 schema requires `id`/`document_id`/`collection`/`created_at` that chunkers cannot supply; R1.5 pipeline orchestrator promotes ChunkedFragment → Chunk).

**Rationale:** Mirrors R1.1 `Loader<TIn>` shape (interface in `types.ts` + factory functions + barrel index). SRP: chunkers own text-splitting + token-counting; they do NOT own ID generation, collection scoping, or persistence (those belong to R1.5). Honors Inquebrável Rule 13.5 (DIP) — interface stable, impls swappable. Cited Blueprint D1.

**Consequences:**
- ✅ Drop-in mirror of R1.1; consistent public surface naming + subpath.
- ✅ R1.5 (pipeline orchestrator) gets clean handoff — receives `ChunkedFragment`, adds id/document_id/collection/created_at, validates via `ChunkSchema`.
- ⚠️ Two distinct types (`ChunkedFragment` chunker output vs `Chunk` persisted entity) — increased cognitive overhead. Mitigation: explicit naming + clear JSDoc.

### D2 — `HeadingAwareChunker` consumes `LoadedChunk.meta.headingPath` direct (NO reparse)

**Decision:** `createHeadingAwareChunker(opts)` groups consecutive input `LoadedChunk`s by their `meta.headingPath` signature (deep-equal of `string[]`); for groups whose joined token count exceeds `maxTokens`, delegates to an inline-injected `RecursiveCharacterChunker` propagating `headingPath` to each sub-chunk. **Zero markdown/HTML reparsing.**

**Rationale:** R1.1 shipped `LoadedChunkMeta.headingPath?: string[]` populated by `RemarkMdLoader` (mdast section-walk) and `RehypeHtmlLoader` (hast section-walk). Reparsing in the chunker would duplicate work + introduce regression risk + require maintaining a third MD/HTML parser. r2r's `MarkdownHeaderTextSplitter` (linhas 664-867 ~200 LoC) is exactly this anti-pattern — and is dead code in r2r's own ingestion factory (only Recursive/Character used in production). Cited Blueprint D2.

**Consequences:**
- ✅ ~50-60% LoC reduction vs r2r approach (~80 LoC own impl vs ~200 LoC r2r).
- ✅ Free correctness gains: setext headers, nested code fences, HTML headings — inherited from remark/rehype maturity.
- ✅ Same `HeadingAwareChunker` works for `.md` AND `.html` inputs unchanged.
- ⚠️ Input shape contract: `headingPath` is `string[] | undefined` per R1.1 `LoadedChunkMeta`. When `undefined` (TXT/PDF inputs), `HeadingAwareChunker` falls back to RecursiveCharacterChunker delegation OR is NOT applicable. Pipeline orchestrator (R1.5) routes accordingly.
- ⚠️ Bug in upstream loader's heading population (R1.1 F-arch-1 lurking) cascades into chunker output. Mitigation: T0 absorbs F-arch-1 (extract `_section-walk.ts`); cross-format integration tests cover both `RemarkMdLoader → HeadingAwareChunker` AND `RehypeHtmlLoader → HeadingAwareChunker`.

### D3 — Tokenizer DIP via `Tokenizer` interface; default `createTiktokenTokenizer` (WASM)

**Decision:** Interface `Tokenizer { encode(text): number[]; decode(tokens): string; dispose?(): void }` em `src/chunkers/types.ts`. Default impl `createTiktokenTokenizer(opts?)` wraps `tiktoken@^1.0.22` (WASM bundled). Chunkers receive `Tokenizer` via construtor (`createXxxChunker({ tokenizer, ... })`); caller (or factory closure) owns lifecycle.

**Rationale:** Mirrors r2r `Tokenizer` dataclass (`text.py:1039-1049`) — encode/decode Callable interface, NOT concrete class. Allows future swap to `js-tiktoken` (edge runtime), `tiktoken-node` (true N-API native — if `enc.free()` becomes perf bottleneck), or `gpt-tokenizer` without breaking chunker signature. Cited Blueprint D3.

**Alternatives considered:**
- **Hardcode `tiktoken` direct in chunker (no Tokenizer interface):** rejected — violates DIP (Inquebrável Rule 13.5); future edge-runtime requirement (`js-tiktoken`) would force chunker rewrite + breaks test isolation (mock tokenizer requires interface).
- **Default to `js-tiktoken` (pure JS, no WASM lifecycle):** rejected — 3-6x slower per Q8 benchmarks (compare-tokenizers snapshot); TheoRag MVP is Node 20 server lib where WASM is fine; lifecycle complexity of `dispose()` is acceptable trade-off for the perf gain.
- **Adopt langchain's `LangchainTokenizer` (via `@langchain/core`):** rejected — pulls 24 transitive deps per Q3 supavec bun.lock measurement; chunker becomes coupled to langchain's lifecycle conventions.
- **Static `Tokenizer` singleton (no interface, global state):** rejected — concurrent test isolation impossible; multi-tenant pipeline (R4.1+) requires per-request tokenizer scope.

**Consequences:**
- ⚠️ tiktoken WASM requires `enc.free()` per Q8 — `Tokenizer.dispose()` becomes load-bearing. Chunker integration tests document the contract; consumers (R1.5) must call dispose on shutdown.
- ✅ **CLAUDE.md term "native binding" needs honest fix** → "WASM via @dqbd→tiktoken; bundled inline". Plan surfaces this in T1.1 acceptance criteria; human reviewer (or `/review`) applies the CLAUDE.md edit in same PR. Discovery doesn't auto-edit CLAUDE.md.
- ✅ `Tokenizer` interface enables future swap with zero chunker code change.

### D4 — `ChunkedFragment` intermediate type (NOT `Chunk` schema directly)

**Decision:** Chunkers emit `ChunkedFragment { text: string; tokenCount: number; meta: ChunkedFragmentMeta }` where `ChunkedFragmentMeta` = `{ sourceUri: string; chunkIndex: number; pageNumber?: number; headingPath?: string[]; oversize_atomic?: boolean }`. R0.1 `ChunkSchema` requires `id`/`document_id`/`collection`/`created_at` that chunkers cannot supply — R1.5 pipeline orchestrator promotes ChunkedFragment → Chunk.

**Rationale:** SRP — chunkers split text + count tokens; they do NOT scope to collection or generate IDs. Forcing `Chunk` shape on chunker output would require either (a) injecting `document_id`/`collection` into chunker (couples chunker to pipeline state) or (b) chunker emits Chunk with placeholder values (anti-pattern; Zod validation breaks). `ChunkedFragment` is the clean intermediate that compiles to `Chunk` upstream via spread + IDs.

**Alternatives considered:**
- **Emit `Chunk` directly with placeholder `document_id`/`collection`/`id`:** rejected — Zod validation breaks (`ChunkIdSchema` requires `chk_` cuid2 prefix; placeholder fails); silent placeholder propagation downstream creates data integrity bugs.
- **Inject `document_id`/`collection` into chunker factory closure:** rejected — couples chunker to pipeline state; breaks test isolation (each test must construct a "scoped" chunker); chunker can't be reused across documents.
- **Emit raw `string[]` like supavec (langchain's `RecursiveCharacterTextSplitter.splitText()`):** rejected — loses `headingPath`, `pageNumber`, `tokenCount` metadata that R1.5 orchestrator needs; would require reattaching metadata at the boundary which defeats the loaders→chunkers contract chain.
- **Reuse `LoadedChunk` shape for output:** rejected — `LoadedChunk` has no `tokenCount` field (loaders don't tokenize); semantic confusion between "loaded but unchunked" and "chunked + budget-respecting".

**Consequences:**
- ✅ Chunkers stay testable in isolation (no need to mock document/collection state).
- ✅ R1.5 pipeline contract clean: `ChunkedFragment` → `Chunk` is a deterministic transformation.
- ⚠️ Plan introduces a NEW type that overlaps semantically with both `LoadedChunk` (upstream) and `Chunk` (downstream). Mitigation: explicit JSDoc explaining lifecycle; integration test for the boundary.

### D5 — Drop `remark` and `rehype` umbrella packages from `dependencies` (F-dom-1 absorption)

**Decision:** R1.1 plan added 4 deps for loaders: `remark@^15.0.1`, `remark-parse@^11.0.0`, `rehype@^13.0.2`, `rehype-parse@^9.0.0` (plus `unified@^11.0.0`). R1.1 review F-dom-1 surfaced that `remark` and `rehype` umbrella packages are NOT imported anywhere in `src/` (only `remark-parse` + `rehype-parse` + `unified` are). T0.4 drops the 2 umbrella packages from `package.json#dependencies`.

**Rationale:** YAGNI (Inquebrável Rule 11) + clean dependency surface + Inquebrável Rule 9 (Não Reinvente — but honest declaration: declare ONLY what you actually import). Umbrella packages exist to re-export commonly-used plugins together but R1.1 only uses the parsers. Dropping them removes 2 transitive trees. Aligns with R1.1 ADR D3 (loader libs selection) — original ADR over-specified; F-dom-1 corrects.

**Alternatives considered:**
- **Keep umbrella packages + deprecate "in next plan":** rejected — YAGNI deferred is YAGNI ignored; R1.2 has the smallest scope to land the fix without ceremony.
- **Replace `remark-parse` + `rehype-parse` with `mdast-util-from-markdown` + `hast-util-from-html` direct:** rejected — `remark-parse` IS the canonical unifiedjs-blessed parser interface; the underlying `mdast-util-from-markdown` is an implementation detail; switching would lose plugin pipeline compatibility for future R1.2.x extensions.
- **Add umbrella packages as devDependencies for ad-hoc REPL exploration:** rejected — `npm install remark --no-save` is the correct workflow for one-off REPL work; package.json shouldn't lie.

**Consequences:**
- ✅ Smaller install size + faster `npm install`.
- ✅ Honest dependency declaration matches actual `import` statements.
- ⚠️ If a future loader needs `remark/rehype` umbrella (e.g., `remark` provides `remark()` factory for stringify roundtrip), re-add explicitly in that plan.

### D6 — `tiktoken` lifecycle exposed via Tokenizer.dispose() — chunker factory owns lifecycle

**Decision:** `createTiktokenTokenizer()` returns `Tokenizer` with mandatory `dispose()` method. Factory `createRecursiveCharacterChunker({ tokenizer, ... })` does NOT auto-dispose; caller (R1.5 or consumer) owns the tokenizer lifecycle. Document explicitly in interface JSDoc + integration tests.

**Rationale:** WASM `enc.free()` is mandatory but coupling tokenizer lifetime to a specific chunker would break the "many chunkers, one tokenizer" use case (R1.5 likely creates ONE tokenizer + reuses across multiple chunker calls per document). Inquebrável Rule 8 honored — fail-loud if encode is called on disposed tokenizer (throw with clear message).

**Alternatives considered:**
- **Auto-dispose tokenizer at chunker exit (`finally` in chunker generator):** rejected — breaks tokenizer reuse pattern (R1.5 creates ONE tokenizer + reuses across many chunker invocations for the same document); each chunker would have to re-init WASM = ~50ms overhead per call.
- **Global tokenizer singleton (no per-construct lifecycle):** rejected — concurrent test isolation impossible (Vitest parallelism shares the singleton across tests); multi-tenant pipeline can't scope per-request.
- **Reference-counted Tokenizer (auto-free when refcount hits 0):** rejected — adds complexity without solving the reuse case; JavaScript has no native deterministic destructors; FinalizationRegistry has well-known non-determinism (Inquebrável Rule 11 — YAGNI).
- **Skip dispose entirely (rely on V8 GC for WASM heap):** rejected — `tiktoken` documentation explicitly requires `enc.free()`; relying on GC leaks WASM memory (separate heap from V8); proven via Q8 snapshot.

**Consequences:**
- ⚠️ Caller error if they forget dispose → memory leak. Mitigation: integration test asserts dispose works; documentation explicit.
- ✅ Reuse pattern enabled — one tokenizer for entire pipeline run.

### D7 — Default `chunkSize=256, chunkOverlap=32` (EC-1 absorption)

**Decision:** Default `chunkSize=256, chunkOverlap=32` (NOT Blueprint R9's initial 512/64). Constraint enforced: `chunkOverlap < chunkSize` (strict <; equal would be degenerate infinite loop). Construtor throws `ChunkerError('chunkOverlap must be strictly less than chunkSize', null, { chunkSize, chunkOverlap })` on violation.

**Rationale:** Math against the slice gate. 5kB MD fixture ≈ 5000 chars. cl100k_base avg ~4 chars/token → ~1250 tokens total. With `chunkSize=256, chunkOverlap=32` and effective step `256-32=224`, output: `ceil((1250 - 32) / 224)` ≈ 5-6 chunks. Within gate target 5-15. Blueprint R9's 512/64 would produce 2-3 chunks (deterministic gate failure — see edge-case EC-1 evidence). The 256/32 defaults align with embedding context window heuristic for `text-embedding-3-small`: recommended chunk-for-retrieval-quality is 256-512 tokens; 256 keeps overlap-to-size ratio low (12.5%).

**Alternatives considered:**
- **Keep Blueprint R9's `chunkSize=512, chunkOverlap=64`:** rejected — math: 1250 / 448 step ≈ 2-3 chunks for 5kB; gate `5-15` fails deterministically (EC-1).
- **`chunkSize=128, chunkOverlap=16`:** rejected — produces ~10-12 chunks for 5kB (within gate) but each chunk is too small for embedding quality; downstream R1.3 embedders will see noise > signal.
- **Bump fixture to ~12kB to keep `chunkSize=512`:** rejected — bigger fixture takes longer to load in CI + masks the "small doc" common case + Blueprint Q5 r2r reference uses `chunk_size=4000` for LLM-context, not embedding-context — R1.2 is embedding-oriented per Recommendation 9.
- **Relax gate to `chunk_count >= 2` (admit 2-3 chunks for 5kB):** rejected — loses fail-fast signal; pipeline orchestrator R1.5 needs ≥ 5 chunks for retrieval signal-to-noise tuning per Blueprint Q5 + Q7.

**Consequences:**
- ✅ Gate `chunk_count_recursive 5-15` mathematically reachable for medium.md spec.
- ✅ Aligns with embedding-context chunk sizing standard.
- ⚠️ `chunkSize=256` is below most "LLM context" tutorials (typically 1000-4000) — document in T2.1 JSDoc that R1.2 is embedding-oriented.
- ⚠️ Re-tuning may be needed when R1.3 embedders are benchmarked. Surface this in JSDoc as "MVP default; revisit post-R1.3 evaluation".

## Dependency Graph

```
T0 (Absorb R1.1 review findings) ──┐
                                   │
                                   ▼
                              T1 (Tokenizer + interfaces)
                                   │
                ┌──────────────────┼──────────────────┐
                ▼                                     ▼
       T2 (RecursiveCharacterChunker)      T3.1 (test helper deps)
                │                                     │
                └──────────────────┬──────────────────┘
                                   ▼
                          T3 (HeadingAwareChunker)
                                   │
                                   ▼
                          T4 (Wiring + subpath export)
                                   │
                                   ▼
                       T5 (Dogfood gate + Final Integration Validation)
```

T0 → T1 → (T2 ∥ T3.1) → T3 → T4 → T5. T2 and T3.1 (test helper extraction for F-tests-1) can parallelize because T3.1 only touches `tests/integration/_helpers/` + existing loader tests; T2 only touches `src/chunkers/`. T3 (HeadingAwareChunker) depends on T2 (delegates to RecursiveCharacterChunker for oversize groups).

## Dependencies

### Existing (in current `package.json`)
| Dep | Version | Why kept |
|---|---|---|
| `unified` | `^11.0.0` | Used by remark-parse and rehype-parse (R1.1) |
| `remark-parse` | `^11.0.0` | RemarkMdLoader (R1.1) |
| `rehype-parse` | `^9.0.0` | RehypeHtmlLoader (R1.1) |
| `unpdf` | `~1.6.2` | UnpdfLoader (R1.1) |
| `zod` | `~3.25` | Core contract validation (R0.1) |
| `pg`, `drizzle-orm`, `pgvector` | (varies) | Vectorstore (R0.2) |

### New (added by this plan)
| Dep | Version | Rule 9 evaluation (rejected alternatives) | Sunset for re-evaluation |
|---|---|---|---|
| `tiktoken` | `^1.0.22` | Evaluated: `js-tiktoken` (pure JS, 3-6x slower per benchmarks — DEFER as edge fallback), `gpt-tokenizer` (alternative; not better), `@dqbd/tiktoken` (deprecated → renamed to `tiktoken`), `tiktoken-node` (community N-API; build complexity per platform — DEFER if perf becomes bottleneck). Selected `tiktoken` for: MIT license, 0 npm deps (WASM bundled inline), 1:1 parity with Python reference, ~3-6x faster than pure-JS alternative. **NOTE: WASM, NOT native (N-API) binding** — CLAUDE.md terminology fix needed (Q8 empirical). Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/{56cb6a49bcb9407c,c8466afcd752b348}.md`. | Re-evaluate annually OR when `tiktoken-node` (N-API) stabilizes if perf bottleneck (P3+). |

### Removed (F-dom-1 absorption)
| Dep | Version | Why removed |
|---|---|---|
| `remark` | `^15.0.1` | R1.1 added but `src/loaders/` only imports `remark-parse` + `unified`. Umbrella package unused. R1.1 review F-dom-1. |
| `rehype` | `^13.0.2` | Same — `src/loaders/` only imports `rehype-parse` + `unified`. R1.1 review F-dom-1. |

---

## Phase 0: Absorb R1.1 review findings (T0)

**Objective:** Land the 5 MAJOR findings from R1.1 review before adding new chunker code. T0 keeps R1.2 PR scope focused on chunkers proper (T1-T5) by clearing review debt first.

### T0.1 — Extract `_section-walk.ts` helper consumed by remark + rehype loaders (F-arch-1)

#### Objective

Both `RemarkMdLoader` and `RehypeHtmlLoader` implement a section-walk algorithm to populate `LoadedChunk.meta.headingPath`. R1.1 review F-arch-1 (MAJOR) flagged this as duplicated logic — Rule of 3 NOT triggered yet (only 2 walkers), but extraction now sets the stage for D2 (HeadingAwareChunker trusts upstream loader's headingPath population — load-bearing for R1.2).

#### Evidence

- R1.1 review report `.claude/knowledge-base/reviews/r1-1-loaders-review-2026-06-03.md` § F-arch-1 (MAJOR)
- Blueprint Recommendation 12 explicit dependency on F-arch-1 absorption for D2 invariant
- `src/loaders/remark-md-loader.ts` + `src/loaders/rehype-html-loader.ts` both implement: walk AST node tree, track current heading stack, emit `LoadedChunk` with `meta.headingPath = [...stack]`

#### Files to edit

```
src/loaders/_section-walk.ts          — (NEW) Generic section-walk helper; AST-shape agnostic via visitor pattern (callbacks for "isHeadingNode", "isContentNode", "extractHeadingDepth", "extractText"). Exports `walkSections({ root, isHeading, isContent, extractDepth, extractText, sourceUri }): Generator<LoadedChunk>`
src/loaders/remark-md-loader.ts       — REFACTOR to call `walkSections({ root: mdast, isHeading: (n) => n.type === 'heading', ... })`; remove inline walker
src/loaders/rehype-html-loader.ts     — REFACTOR to call `walkSections({ root: hast, isHeading: (n) => /^h[1-6]$/.test(n.tagName), ... })`; remove inline walker
src/loaders/__tests__/index.test.ts   — Verify barrel still exports same surface (no behavior change at public boundary)
```

#### Deep file dependency analysis

- **`src/loaders/_section-walk.ts` (NEW)**: pure generator function. Consumed by remark + rehype loaders. Visible to internal loaders only — NOT exposed via `@usetheo/rag/loaders` barrel (would leak AST-shape abstraction).
- **`src/loaders/remark-md-loader.ts`**: changes from inline walker to delegation. Public `createRemarkMdLoader` factory + `Loader.load()` signature UNCHANGED.
- **`src/loaders/rehype-html-loader.ts`**: same shape change. Public signature UNCHANGED.
- Downstream: `tests/integration/loaders/{remark-md-loader,rehype-html-loader}.test.ts` already exercise the section-walk via integration tests with `nested-headings.md` and `script-tag.html` fixtures — must remain green after refactor.

#### Deep Dives

- **AST node shape diff**: mdast `heading` node has `node.depth` (1-6) + `node.children` (text inline). hast `element` with `tagName="h1".."h6"` + `node.children` (text/element inline). Helper accepts pluggable extractors.
- **Heading stack semantics**: stack of `{ depth, title }`. On new heading, pop until `stack.top.depth < new.depth`, push new. `headingPath = stack.map(s => s.title)`.
- **Edge case: H1→H3 jump**: stack stays `[h1, h3]` (no synthetic h2 inserted) — preserves R1.1 fixture `nested-headings.md` invariant tested by `remark-md-loader.test.ts:54-62`.

#### Tasks

1. Create `src/loaders/_section-walk.ts` with `walkSections<TNode>({ root, isHeading, isContent, extractDepth, extractText, sourceUri }): AsyncGenerator<LoadedChunk>` signature.
2. Refactor `remark-md-loader.ts` to delegate; preserve `chunkIndex` increment semantics + `pageNumber` absence (MD has no pages).
3. Refactor `rehype-html-loader.ts` to delegate; preserve script/style/noscript/template strip behavior + heading detection (`tagName` regex).
4. Run integration tests; confirm `loaded_chunks_count = 4` dogfood gate still passes.

#### TDD

```
RED:     walk_sections_emits_chunks_for_simple_md() — assert 1 chunk per content paragraph; not implemented yet (helper does not exist)
RED:     walk_sections_propagates_headingPath_h1_h2_nested() — assert chunk under H2 carries `["H1 title", "H2 title"]`
RED:     walk_sections_h1_h3_depth_jump() — assert depth jump preserves stack as 2-element path
RED:     walk_sections_html_via_tagName_heading_detection() — assert hast input with `h1`/`h2` elements produces same headingPath shape as mdast input
GREEN:   Implement `walkSections` generator; refactor remark + rehype loaders to delegate.
REFACTOR: Inline `headingPathStack` removal from both loaders; JSDoc on `_section-walk.ts` invariants.
VERIFY:  npm test && npm run test:integration -- tests/integration/loaders/
```

#### Acceptance Criteria

- [ ] All 25 R1.1 loader integration tests still pass post-refactor (zero regression).
- [ ] `walkSections` exported only as INTERNAL (`src/loaders/_section-walk.ts` NOT in `index.ts` barrel).
- [ ] `remark-md-loader.ts` + `rehype-html-loader.ts` each lose ≥ 30 LoC by delegation.
- [ ] R1.1 dogfood gate `bash scripts/dogfood-loaded-chunks.sh` still emits `loaded_chunks_count = 4`.
- [ ] Pass: lint — `npm run lint` zero warnings on changed files.
- [ ] Pass: typecheck — `npm run typecheck` clean.
- [ ] Pass: size — each file ≤ 500 LoC.

#### DoD

- [ ] All tasks completed and validated
- [ ] `npm test` green (contract)
- [ ] `npm run test:integration` green (25 loader tests still pass)
- [ ] `npm run typecheck` clean
- [ ] `npm run lint` clean

### T0.2 — Extract shared `collect()` helper to `tests/integration/_helpers/collect.ts` (F-tests-1)

#### Objective

5 loader integration tests (`txt-loader.test.ts`, `unpdf-loader.test.ts`, `remark-md-loader.test.ts`, `rehype-html-loader.test.ts`, `fixtures.test.ts`) each define an inline `async function collect(iter): Promise<LoadedChunk[]>` helper — pure duplication.

#### Evidence

- R1.1 review F-tests-1 (MAJOR). Verified inline collect in 4 test files via the snapshot shown in session reminders.

#### Files to edit

```
tests/integration/_helpers/collect.ts                       — (NEW) export async function collect<T>(iter: AsyncIterable<T>): Promise<T[]>
tests/integration/loaders/txt-loader.test.ts                — Replace inline collect with import
tests/integration/loaders/unpdf-loader.test.ts              — Same
tests/integration/loaders/remark-md-loader.test.ts          — Same
tests/integration/loaders/rehype-html-loader.test.ts        — Same
tests/integration/loaders/fixtures.test.ts                  — Same (verify usage)
```

#### Deep file dependency analysis

- **`tests/integration/_helpers/collect.ts` (NEW)**: generic over `T`, returns array. Pure utility; no test framework dependency.
- 5 loader test files: import `collect` from helper; delete inline definition. No assertion changes.

#### Tasks

1. Create `tests/integration/_helpers/collect.ts`.
2. Update 5 test files to import + delete inline definitions.

#### TDD

```
RED:     collect_helper_aggregates_async_iter_to_array() — unit-style assertion in `tests/integration/_helpers/__tests__/collect.test.ts` (NEW)
GREEN:   Implement helper.
REFACTOR: None expected.
VERIFY:  npm run test:integration -- tests/integration/loaders/
```

#### Acceptance Criteria

- [ ] All 25 R1.1 loader integration tests still pass post-refactor.
- [ ] No inline `collect` definitions remain in `tests/integration/loaders/*.test.ts`.
- [ ] Pass: lint, typecheck, size.

#### DoD

- [ ] All tasks completed
- [ ] `npm run test:integration` green
- [ ] No duplicate `collect` definitions

### T0.3 — Tighten EC-7 assertion in `unpdf-loader.test.ts` (F-tests-3)

#### Objective

R1.1 EC-7 test uses `try/catch + caught variable + post-checks` style. Replace with Vitest idiomatic `await expect(...).rejects.toBeInstanceOf(LoaderError)` + chained `.toHaveProperty('cause')`.

#### Evidence

- R1.1 review F-tests-3 (MAJOR). Per snapshot in session reminders, `unpdf-loader.test.ts:58-69` uses try/catch.

#### Files to edit

```
tests/integration/loaders/unpdf-loader.test.ts — Rewrite EC-7 block to use rejects matcher; keep cause + context.byteLength assertions via chained matchers
```

#### Tasks

1. Replace `try { ... } catch ...` block with `await expect(collect(...)).rejects.toBeInstanceOf(LoaderError)`.
2. Re-extract cause/context assertions via `try { await collect(...); } catch (e) { ... }` IF chained matchers cannot express `(e as LoaderError).context?.byteLength === buf.length`. Prefer matchers when possible.

#### TDD

```
RED:     Already green (test passes today). Tighten to assert is BEHAVIORAL refactor — assertion shape change.
GREEN:   Refactored assertion stays green against same fixture.
REFACTOR: Remove unused `caught: unknown = null` variable.
VERIFY:  npm run test:integration -- tests/integration/loaders/unpdf-loader.test.ts
```

#### Acceptance Criteria

- [ ] EC-7 test passes with new assertion style.
- [ ] No `caught` variable in test body.
- [ ] Pass: lint.

#### DoD

- [ ] `npm run test:integration` green for that file.

### T0.4 — Drop `remark` + `rehype` umbrella packages from `dependencies` (F-dom-1)

#### Objective

Per ADR D5. Remove unused dependencies from `package.json`. Honest declaration matching actual `import` statements.

#### Evidence

- R1.1 review F-dom-1 (MAJOR). Verified: `grep -r "from 'remark'" src/` returns ZERO hits. `grep -r "from 'rehype'" src/` returns ZERO hits. Only `from 'remark-parse'` and `from 'rehype-parse'` (+ `from 'unified'`) exist.

#### Files to edit

```
package.json                       — Remove `"remark": "^15.0.1"` and `"rehype": "^13.0.2"` from `dependencies`
package-lock.json                  — Regenerated by `npm install` (NOT manually edited)
```

#### Tasks

1. Remove the 2 entries from `package.json#dependencies`.
2. Run `npm install` to update lockfile.
3. Run full test suites to confirm no breakage.

#### TDD

```
RED:     No new test added (ADR D5 documentation suffices). Existing 25 loader integration tests + 140 contract tests must stay green as proof.
GREEN:   Same tests pass post-removal.
REFACTOR: None expected.
VERIFY:  npm test && npm run test:integration
```

#### Acceptance Criteria

- [ ] `npm ls remark` (top-level) returns "(empty)" or similar.
- [ ] All R1.1 loader tests still pass (25 integration, 14 contract).
- [ ] No `import ... from 'remark'` or `from 'rehype'` introduced (verify via `grep -r "from 'remark'\\|from 'rehype'" src/`).

#### DoD

- [ ] `npm test` green + `npm run test:integration` green.

### T0.5 — Add F-tests-2 dogfood title regex meta-test for R1.1

#### Objective

`scripts/dogfood-loaded-chunks.sh` greps Vitest JSON output for test titles matching regex `loads .* fixture into >= 1 chunks`. If a future PR renames any of the 4 R1.1 test titles, the dogfood gate silently regresses (count drops, gate fails). F-tests-2 adds a meta-test that asserts the regex matches exactly 4 R1.1 test names.

#### Evidence

- R1.1 review F-tests-2 (MAJOR). The 4 test titles must remain stable; meta-test protects.

#### Files to edit

```
tests/integration/loaders/dogfood-title-regex.test.ts — (NEW) Assert: greppable titles (defined as `string[]` mirroring `scripts/dogfood-loaded-chunks.sh` regex source) match exactly 4 entries
scripts/dogfood-loaded-chunks.sh — Reference (read-only in this task; meta-test consumes its regex)
```

#### Deep file dependency analysis

- New test imports test file titles literal or asserts via runtime inspection. Practical impl: list literal `KNOWN_R1_1_TITLES = [...]` in the test file mirroring the bash regex; assert all 4 match the regex pattern (defined as `const TITLE_RE = /^loads .* fixture into >= 1 chunks$/`).

#### Tasks

1. Add meta-test as described.

#### TDD

```
RED:     dogfood_title_regex_matches_exactly_four_r1_1_loaders() — fails if titles list mismatches regex
GREEN:   Add 4-title list mirroring current R1.1 test titles
REFACTOR: None expected
VERIFY:  npm run test:integration -- tests/integration/loaders/dogfood-title-regex.test.ts
```

#### Acceptance Criteria

- [ ] Meta-test asserts regex `^loads .* fixture into >= 1 chunks$` matches exactly the 4 known titles + does NOT match any string with subtle variations.
- [ ] Pass: lint.

#### DoD

- [ ] Test green.

---

## Phase 1: Tokenizer + Chunker interfaces (T1)

**Objective:** Ship `src/chunkers/types.ts` (interfaces + types + ChunkerError) + `src/chunkers/tiktoken-tokenizer.ts` (default Tokenizer impl). Sets contract for T2/T3.

### T1.1 — Define interfaces `Chunker<TIn=LoadedChunk>`, `Tokenizer`, `ChunkedFragment`, `ChunkerError`

#### Objective

Define the chunker contract per ADR D1 + D2 + D3 + D4. Includes JSDoc explaining lifecycle (`Tokenizer.dispose()`) + cross-references to R1.1 LoadedChunk and R0.1 Chunk schema.

#### Evidence

- Blueprint D1, D2, D3, D4 (all 4 ADRs synthesized in this plan)
- R1.1 contract `src/loaders/types.ts` (mirror pattern)

#### Files to edit

```
src/chunkers/types.ts — (NEW) Export: Chunker, Tokenizer, ChunkerOptions, ChunkedFragment, ChunkedFragmentMeta, ChunkerError class
```

#### Deep file dependency analysis

- Pure type definitions + 1 error class. No runtime dependencies. Imports: `LoadedChunk` type from `'../loaders/types.js'`.

#### Deep Dives

- **Chunker interface:**
  ```ts
  export interface Chunker<TIn = LoadedChunk> {
    chunk(input: AsyncIterable<TIn>, opts?: ChunkOptions): AsyncIterable<ChunkedFragment>;
  }
  ```
- **Tokenizer interface:**
  ```ts
  export interface Tokenizer {
    encode(text: string): number[];
    decode(tokens: number[]): string;
    /** Optional WASM/native cleanup. Caller owns lifecycle. */
    dispose?(): void;
  }
  ```
- **ChunkedFragment:**
  ```ts
  export interface ChunkedFragmentMeta {
    sourceUri: string;
    chunkIndex: number;
    pageNumber?: number;
    headingPath?: string[];
  }
  export interface ChunkedFragment {
    text: string;
    tokenCount: number;
    meta: ChunkedFragmentMeta;
  }
  ```
- **ChunkerError:** mirrors `LoaderError` shape — message + cause + context.

#### Tasks

1. Write the file with full JSDoc.

#### TDD

```
RED:     types_test_chunker_signature_compiles() — compile-only test in __tests__/types.test.ts; rely on tsc to validate
RED:     chunker_error_preserves_cause_and_context() — runtime test
GREEN:   Define interfaces + ChunkerError class.
REFACTOR: None expected.
VERIFY:  npm test -- src/chunkers/__tests__/types.test.ts
```

#### Acceptance Criteria

- [ ] All types exported.
- [ ] `ChunkerError extends Error` with `override readonly name = 'ChunkerError'`.
- [ ] JSDoc cross-references R1.1 `LoadedChunk` + R0.1 `Chunk` + ADR D4 (intermediate type).
- [ ] Pass: lint, typecheck, size (≤ 100 LoC expected).

#### DoD

- [ ] All tasks completed
- [ ] `npm test` green
- [ ] `npm run typecheck` clean

### T1.2 — Implement `createTiktokenTokenizer(opts)` default Tokenizer

#### Objective

Wrap `tiktoken@^1.0.22` (WASM) in the `Tokenizer` interface. Expose `dispose()` lifecycle for `enc.free()`. Default encoding `cl100k_base` (matches future OpenAI embedder R1.3 default `text-embedding-3-small`).

#### Evidence

- Blueprint D3
- Snapshot `.claude/knowledge-base/discoveries/snapshots/r1-2-chunkers/56cb6a49bcb9407c.md` (tiktoken@1.0.22 metadata, `enc.free()` lifecycle)
- Q8 finding: WASM, not native binding — CLAUDE.md terminology fix surfaced via acceptance criteria below.

#### Files to edit

```
src/chunkers/tiktoken-tokenizer.ts — (NEW) Factory function wrapping tiktoken's get_encoding(...). Implements Tokenizer interface + dispose()
package.json — Add `tiktoken: "^1.0.22"` to dependencies
```

#### Deep file dependency analysis

- New file imports `get_encoding` from `'tiktoken'`. Wraps in `Tokenizer` interface. dispose() calls `enc.free()`. Throws ChunkerError on encode after dispose.

#### Deep Dives

- **Default encoding** `cl100k_base` (GPT-4, GPT-3.5 turbo, text-embedding-3-*).
- **Lifecycle:** internal `disposed: boolean = false` flag. `encode/decode` throw `ChunkerError('tokenizer disposed', null, { method: 'encode' })` after `dispose()`. `dispose()` idempotent.
- **Encoding override:** `createTiktokenTokenizer({ encoding: 'o200k_base' })` for GPT-4o.

#### Tasks

1. Add `tiktoken` dep + `npm install`.
2. Write factory + dispose + disposed-guard logic.

#### TDD

```
RED:     tiktoken_tokenizer_wasm_init_works_in_esm() — EC-5 absorbed: smoke test running BEFORE any other tokenizer test that `import { get_encoding } from 'tiktoken'` + `get_encoding('cl100k_base')` works in TheoRag's ESM Node 20 setup (no top-level-await polyfill needed)
RED:     tiktoken_tokenizer_encode_decode_roundtrip() — assert encode then decode returns original ASCII text
RED:     tiktoken_tokenizer_encode_decode_utf8_unicode() — assert "pão de queijo" roundtrips
RED:     tiktoken_tokenizer_default_encoding_cl100k_base() — assert encoding distinct from o200k_base on same input
RED:     tiktoken_tokenizer_dispose_then_encode_throws_chunker_error() — assert ChunkerError thrown
RED:     tiktoken_tokenizer_dispose_idempotent() — calling dispose twice does not throw
RED:     tiktoken_tokenizer_dispose_during_concurrent_encode_safe() — EC-7 absorbed: kick off `Promise.all([for i in 1..100: tok.encode(text)])`; mid-loop microtask calls `tok.dispose()`; pending encodes either complete OR throw ChunkerError (NO segfault, NO undefined behavior).
GREEN:   Implement factory.
REFACTOR: Extract disposed-guard into helper if patterns recur (likely just inline OK).
VERIFY:  npm run test:integration -- tests/integration/chunkers/tokenizer.test.ts
```

#### Acceptance Criteria

- [ ] `tiktoken@^1.0.22` added to `package.json#dependencies`.
- [ ] **Surface CLAUDE.md terminology fix**: include comment in `tiktoken-tokenizer.ts` JSDoc that links to Q8 finding ("tiktoken npm package is WASM-bundled, not native N-API binding — CLAUDE.md § Componentes do pipeline currently describes it as 'native binding'; the lock's functional intent is preserved but the terminology needs a future honest update"). This surfaces the issue to `/review`; CLAUDE.md edit happens by human in same PR or follow-up.
- [ ] **EC-9 absorbed (DOCUMENT)** — JSDoc of `createTiktokenTokenizer` factory includes consumer-bundler hazard note: "Downstream consumers bundling for Vite need `vite-plugin-wasm` + `vite-plugin-top-level-await`; Next.js needs `experiments.asyncWebAssembly` in `next.config.js`. See https://github.com/dqbd/tiktoken#bundler-setup. Node 20+ server consumers work out-of-the-box."
- [ ] All 7 RED tests green (5 base + EC-5 WASM init smoke + EC-7 dispose concurrency).
- [ ] Pass: lint, typecheck, coverage ≥ 90%, size.

#### DoD

- [ ] All tasks completed
- [ ] `npm run test:integration` green for tokenizer.test.ts
- [ ] `npm test` (contract) green

---

## Phase 2: RecursiveCharacterChunker (T2)

**Objective:** Ship `src/chunkers/recursive-character-chunker.ts` implementing separator hierarchy + sliding-window overlap (synthesized from r2r Q5 algorithm).

### T2.1 — Implement `createRecursiveCharacterChunker(opts)`

#### Objective

Per ADR D1 + D7 + Blueprint Q5. Default separators `["\n\n", "\n", " ", ""]`. Default `chunkSize=256, chunkOverlap=32` (per ADR D7 — EC-1 absorption: 5kB doc → 5-6 chunks within gate target). chunkOverlap >= chunkSize throws `ChunkerError` (strict <). **EC-4 absorbed**: Throws `ChunkerError('multiple sourceUri in input — chunker requires single source per invocation', null, { uris: [...] })` if input AsyncIterable contains LoadedChunks from multiple distinct `sourceUri` values (fail-fast over silent data corruption).

#### Evidence

- Blueprint Q5 pseudocode (linhas 1219-1289 + 502-546 + 400-418 of r2r/text.py)
- Inquebrável Rule 9: honest credit "Algorithm adapted from langchain RecursiveCharacterTextSplitter (MIT) via r2r reference" in file header comment.

#### Files to edit

```
src/chunkers/recursive-character-chunker.ts — (NEW) Factory + impl
src/chunkers/__tests__/recursive-character-chunker.test.ts — (NEW) Unit-style tests for separator selection logic (no LoadedChunk wrapping)
tests/integration/chunkers/recursive-character-chunker.test.ts — (NEW) Integration tests with real fixtures + TiktokenTokenizer
tests/integration/chunkers/fixtures/small.md — (NEW) ~500 byte fixture; 1 H2 + 2 parágrafos
tests/integration/chunkers/fixtures/medium.md — (NEW) **EC-2 spec**: ~5kB total, ≥ 5 H2 sections (h2-1 through h2-5), ≥ 10 parágrafos de 200-400 chars cada, sem code blocks no MVP (mantém parseamento simples). This shape is load-bearing for both `chunk_count_recursive 5-15` AND `chunk_count_heading_aware 3-20` gates.
tests/integration/chunkers/fixtures/large.md — (NEW) ~15kB fixture (stress); 15 H2 + 30 parágrafos
tests/integration/chunkers/fixtures/empty.md — (NEW) 0 byte fixture
tests/integration/chunkers/fixtures/below-size.md — (NEW) < chunkSize fixture (~150 bytes — single paragraph)
tests/integration/chunkers/fixtures/single-long-url.txt — (NEW) **EC-6 spec**: ~3kB fixture containing a single URL/identifier with NO separators (no whitespace, no newline, no period). Exercises the `oversize_atomic` path.
tests/integration/chunkers/fixtures/multi-source.json — (NEW) **EC-4 spec**: JSON describing 2 distinct sourceUris feeding into one chunker call (test fixture for the multi-sourceUri throw assertion).
```

#### Deep file dependency analysis

- New impl consumes `AsyncIterable<LoadedChunk>`, joins all text into single string (intermediate; could stream later — YAGNI for MVP), applies recursive split algorithm + sliding-window merge with overlap, yields `ChunkedFragment` per output chunk.
- Tokenizer injected via construtor; used for `tokenCount` per fragment + budget check.

#### Deep Dives

- **Algorithm pseudocode** (mirrors Blueprint Q5):
  ```
  createRecursiveCharacterChunker({ tokenizer, separators?, chunkSize?, chunkOverlap?, ... }):
    validate chunkOverlap < chunkSize (else throw ChunkerError)
    return {
      async *chunk(input: AsyncIterable<LoadedChunk>, opts) {
        const joined = await collectAndJoin(input)  // concat input.text
        const sourceUri = first(input).meta.sourceUri ?? opts?.sourceUri ?? 'memory://buffer'
        let idx = 0
        for (const chunk of recursiveSplit(joined, separators, chunkSize, chunkOverlap, tokenizer)) {
          yield { text: chunk, tokenCount: tokenizer.encode(chunk).length, meta: { sourceUri, chunkIndex: idx++ } }
        }
      }
    }
  ```
- **recursiveSplit + mergeSplits** mirror r2r impl with tokenCount as length_function (DIP).
- **Edge cases:** empty input → 0 chunks; input < chunkSize → 1 chunk (no split); single oversized atomic token (e.g., long URL) → keep as-is with warning log (matches r2r linha 519-522).
- **Streaming consideration:** MVP joins to single string (simpler). Future optimization: streaming windowed merge. YAGNI per Inquebrável Rule 11.

#### Tasks

1. Implement `recursiveSplit` + `mergeSplits` helpers (private to file).
2. Implement factory.
3. Write small/medium/large/empty/below-size MD fixtures.

#### TDD

```
RED:     recursive_chunker_descends_separator_hierarchy() — text with only \n separators (no \n\n) chunks correctly
RED:     recursive_chunker_respects_token_budget() — every emitted chunk (except oversize_atomic) satisfies tokenCount <= maxTokens
RED:     recursive_chunker_applies_overlap() — adjacent chunks share suffix/prefix
RED:     recursive_chunker_empty_input_zero_chunks() — empty fixture → 0 chunks
RED:     recursive_chunker_below_size_single_chunk() — input < chunkSize → 1 chunk, no split
RED:     recursive_chunker_overlap_geq_size_throws() — constructor throws ChunkerError (strict <; equal also throws)
RED:     recursive_chunker_sourceUri_propagation() — chunk.meta.sourceUri from input or opts override
RED:     recursive_chunker_throws_on_mixed_sourceUri_input() — EC-4 absorbed: feed input AsyncIterable with 2 LoadedChunks of distinct sourceUris → assert `ChunkerError` thrown with context `{ uris: [...] }`
RED:     recursive_chunker_emits_oversized_chunk_with_atomic_flag_when_no_separator_descent_possible() — EC-6 absorbed: feed single-long-url.txt fixture (3kB single token); assert (a) WARN log emitted via observability, (b) chunk emitted with `meta.oversize_atomic === true`, (c) chunk.tokenCount > maxTokens documented in meta, (d) dogfood gate `chunks_within_token_budget` numerator EXCLUDES this chunk
GREEN:   Implement factory + algorithm.
REFACTOR: Extract internal helpers; inline JSDoc; honest attribution comment.
VERIFY:  npm run test:integration -- tests/integration/chunkers/recursive-character-chunker.test.ts
```

#### Acceptance Criteria

- [ ] All 7 RED scenarios green.
- [ ] File header comment cites "Algorithm adapted from langchain RecursiveCharacterTextSplitter (MIT); see .claude/knowledge-base/references/r2r/py/shared/utils/splitter/text.py:1219-1764 for the Python ancestor used as reference."
- [ ] Pass: lint, typecheck, coverage ≥ 90% (critical paths 100%), size ≤ 500 LoC.

#### DoD

- [ ] All tasks completed
- [ ] `npm run test:integration` green
- [ ] `npm test` green

---

## Phase 3: HeadingAwareChunker (T3)

**Objective:** Ship `src/chunkers/heading-aware-chunker.ts` consuming `LoadedChunk.meta.headingPath` direct (ADR D2).

### T3.1 — Implement `createHeadingAwareChunker(opts)`

#### Objective

Group consecutive `LoadedChunk`s by `meta.headingPath` signature (deep-equal); for groups whose joined token count exceeds `maxTokens`, delegate to RecursiveCharacterChunker propagating `headingPath`. Single-input route: when `meta.headingPath` is `undefined`, fall through to direct RecursiveCharacter behavior (still functional, with no heading metadata).

#### Evidence

- Blueprint D2 + Q6 (NOT reparseia raw MD)
- T0.1 F-arch-1 absorbed (extract `_section-walk.ts`) — load-bearing for this trust contract

#### Files to edit

```
src/chunkers/heading-aware-chunker.ts — (NEW) Factory + group/delegate impl
tests/integration/chunkers/heading-aware-chunker.test.ts — (NEW) Integration tests using `createRemarkMdLoader` + `createRehypeHtmlLoader` as upstream
tests/integration/chunkers/fixtures/nested-headings.md — (NEW or symlink/reuse from R1.1 fixtures)
tests/integration/chunkers/fixtures/recipe.md — (NEW or symlink/reuse from R1.1 fixtures)
tests/integration/chunkers/fixtures/article.html — (NEW or reuse)
```

#### Deep file dependency analysis

- Imports `createRecursiveCharacterChunker` for delegation. Internal helper `groupByHeadingPath(asyncIter): AsyncIterable<{ key: string[], chunks: LoadedChunk[] }>` accumulates chunks while heading path matches; flushes group when path changes OR iter ends.

#### Deep Dives

- **Group-by algorithm:** track `current: { key, chunks }`; for each input chunk:
  - If `current === undefined`: set current.
  - If `deepEqual(current.key, input.meta.headingPath)`: accumulate.
  - Else: yield current group, start new with input.
- **Oversize group handling:** join all chunks in group, compute tokens via `tokenizer.encode(joined).length`. If > maxTokens, delegate to RecursiveCharacterChunker with single-chunk-input stream; propagate `headingPath` to each sub-chunk's meta.
- **Input without `headingPath`:** treat as group with undefined key; immediate delegation to RecursiveCharacterChunker (no grouping benefit).

#### Tasks

1. Implement `groupByHeadingPath` + factory.
2. Write fixtures (or reuse R1.1's via `fixturePath` helper).

#### TDD

```
RED:     heading_aware_groups_consecutive_chunks_by_headingPath() — chunks with same path bundled
RED:     heading_aware_preserves_heading_hierarchy() — output meta.headingPath matches input
RED:     heading_aware_splits_oversize_group_via_recursive_delegation() — group > maxTokens → ≥ 2 sub-chunks all under budget, all sharing headingPath
RED:     heading_aware_cross_format_works_with_html() — RehypeHtmlLoader input produces same output shape
RED:     heading_aware_undefined_headingPath_falls_through_to_recursive() — TXT-like input still chunks correctly
RED:     heading_aware_undefined_then_defined_path_separates_groups() — EC-8 absorbed: input array `[{ meta: { sourceUri, chunkIndex: 0 } /* no headingPath */ }, { meta: { sourceUri, chunkIndex: 1, headingPath: ['Title'] } }]`; assert output groups are DIFFERENT (`undefined` and `["Title"]` do NOT merge; key comparison uses deep-equal where `undefined !== []` AND `undefined !== ["Title"]`)
GREEN:   Implement factory + group helper.
REFACTOR: Extract deep-equal helper if not in stdlib (TS has no native; use lodash.isequal? NO — write tiny inline helper for `string[]` arrays only).
VERIFY:  npm run test:integration -- tests/integration/chunkers/heading-aware-chunker.test.ts
```

#### Acceptance Criteria

- [ ] All 5 RED scenarios green.
- [ ] No reparse of raw MD/HTML (assert via `grep -n "remark-parse\\|rehype-parse" src/chunkers/heading-aware-chunker.ts` returns 0).
- [ ] Pass: lint, typecheck, coverage ≥ 90%, size ≤ 500 LoC.

#### DoD

- [ ] All tasks completed
- [ ] `npm run test:integration` green
- [ ] `npm test` green

---

## Phase 4: Wiring + subpath export (T4)

**Objective:** Add `@usetheo/rag/chunkers` public surface + barrel.

### T4.1 — Barrel `src/chunkers/index.ts` + subpath export

#### Objective

Per ADR D1 + Blueprint Recommendation 11. Add `./chunkers` subpath to `package.json#exports` + barrel re-exports.

#### Evidence

- R1.1 pattern (`./loaders` subpath exists)
- Blueprint Recommendation 11

#### Files to edit

```
src/chunkers/index.ts — (NEW) export createRecursiveCharacterChunker, createHeadingAwareChunker, createTiktokenTokenizer + types
package.json — Add subpath:
                "./chunkers": { "types": "./src/chunkers/index.ts", "default": "./src/chunkers/index.ts" }
```

#### Tasks

1. Write barrel.
2. Update `package.json` exports.
3. Add a sanity test that imports from the subpath via `@usetheo/rag/chunkers` resolution.

#### TDD

```
RED:     subpath_import_works() — import { createRecursiveCharacterChunker } from '@usetheo/rag/chunkers' resolves
GREEN:   Add subpath + barrel.
REFACTOR: None expected.
VERIFY:  npm run typecheck && npm test
```

#### Acceptance Criteria

- [ ] `package.json#exports['./chunkers']` present.
- [ ] Barrel exports 3 factories + types (`Chunker`, `Tokenizer`, `ChunkedFragment`, `ChunkedFragmentMeta`, `ChunkerError`).
- [ ] `npm run typecheck` clean — types resolvable via subpath.

#### DoD

- [ ] All tasks completed
- [ ] Subpath resolvable

---

## Phase 5: Dogfood gate + Final Integration Validation (T5)

**Objective:** Implement the slice-level Goal SMART gate script + canonical integration test that asserts `chunks_within_token_budget == 100%` + `5-15 chunks for 5kB doc`.

### T5.1 — Dogfood script + gate test

#### Objective

`scripts/dogfood-chunks-within-token-budget.sh` runs `npm run test:integration -- tests/integration/chunkers/dogfood-gate.test.ts --reporter=json --outputFile=<tmp>`; extracts pass/fail of named test via `jq`; writes JSON evidence to `.claude/knowledge-base/dogfood/evidence/r1-2-chunkers-within-token-budget.json`.

#### Files to edit

```
scripts/dogfood-chunks-within-token-budget.sh — (NEW) Mirrors R1.1 scripts/dogfood-loaded-chunks.sh pattern
tests/integration/chunkers/dogfood-gate.test.ts — (NEW) Asserts:
  - "chunks_within_token_budget for 5kB medium.md fixture is 1.0"
  - "chunk_count for 5kB medium.md fixture is between 5 and 15"
.claude/knowledge-base/dogfood/evidence/.gitkeep — (NEW if dir absent)
```

#### Tasks

1. Write the bash script with `set -euo pipefail`, jq extraction, evidence file write.
2. Write the two-assertion integration test against `medium.md` 5kB fixture (RecursiveCharacter + HeadingAware separately — both should satisfy the gate).

#### TDD

```
RED:     dogfood_gate_recursive_chunks_within_budget_ge_99_pct_for_medium_md() — EC-3 + EC-6 absorbed: assert ≥99% of emitted chunks satisfy tokenCount <= maxTokens (medium.md has no atomic oversize tokens; gate expects 100% in practice for THIS fixture)
RED:     dogfood_gate_recursive_chunk_count_5_to_15_for_medium_md() — assert (RecursiveCharacter target; ADR D7 defaults make this math reachable)
RED:     dogfood_gate_heading_aware_chunks_within_budget_ge_99_pct_for_medium_md() — assert
RED:     dogfood_gate_heading_aware_chunk_count_3_to_20_for_medium_md() — EC-3 absorbed: target relaxed to 3-20 because HeadingAware groups by H2 (medium.md has ≥5 H2 → ≥5 groups baseline; oversize groups split via Recursive delegation; upper bound 20 admits sub-splits)
GREEN:   Tests pass with the chunkers shipped in T2/T3 against ADR D7 defaults (chunkSize=256, chunkOverlap=32) on EC-2 medium.md spec
REFACTOR: If gate fails honestly, re-tune chunkSize/chunkOverlap via plan version bump (NOT silent edit). Document the tuning rationale in a new ADR section.
VERIFY:  bash scripts/dogfood-chunks-within-token-budget.sh
```

#### Acceptance Criteria

- [ ] Bash script exits 0 with valid JSON written.
- [ ] All 4 dogfood test scenarios green.
- [ ] `chunks_within_token_budget >= 0.99` for medium.md via both chunker impls (medium.md has zero oversize_atomic chunks → in practice 1.0).
- [ ] `chunk_count_recursive` between 5-15 for medium.md.
- [ ] `chunk_count_heading_aware` between 3-20 for medium.md.
- [ ] Pass: lint, size, evidence file present.

#### DoD

- [ ] Script + tests green
- [ ] Evidence file at `.claude/knowledge-base/dogfood/evidence/r1-2-chunkers-within-token-budget.json`

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | CLAUDE.md R1.2 Planned with gate `chunks_within_token_budget == 100%` AND `5-15 chunks for 5kB doc` | T5.1 | Slice-level dogfood script + 4-assertion test |
| 2 | Blueprint D1 — single Chunker interface + 2 factories | T1.1, T2.1, T3.1 | Interface in types.ts + RecursiveCharacterChunker + HeadingAwareChunker |
| 3 | Blueprint D2 — HeadingAware consumes LoadedChunk.meta.headingPath direct | T3.1 | groupByHeadingPath + no reparse |
| 4 | Blueprint D3 — Tokenizer DIP + default TiktokenTokenizer | T1.1, T1.2 | Tokenizer interface + createTiktokenTokenizer factory |
| 5 | Blueprint D4 — ChunkedFragment intermediate type | T1.1 | ChunkedFragment + ChunkedFragmentMeta types |
| 6 | Blueprint Q3 empirical (langchain 24 transitive deps) — REJECT langchain | T0.4 | T0.4 drops umbrella `remark`/`rehype` confirming honest "declare only what you import" stance; ADR D5 cites empirical Q3 evidence; lockfile assertion in /review verifies langchain dep tree absent post-merge |
| 7 | Blueprint Q5 (RecursiveCharacterTextSplitter algorithm) | T2.1 | Algorithm pseudocode mirrors r2r + langchain credit comment |
| 8 | Blueprint Q6 (MarkdownHeader anti-pattern — don't reparse) | T3.1 | HeadingAware bypasses reparse via headingPath |
| 9 | Blueprint Q8 + CLAUDE.md terminology fix | T1.2 | JSDoc surfaces WASM vs native-binding correction |
| 10 | Blueprint Recommendation 6 (fixture-based integration tests) | T2.1, T3.1, T5.1 | Physical MD/HTML fixtures + assertion shape |
| 11 | Blueprint Recommendation 11 (subpath export `@usetheo/rag/chunkers`) | T4.1 | package.json#exports + barrel |
| 12 | Blueprint Recommendation 12 (absorb 5 R1.1 MAJOR findings in T0) | T0.1, T0.2, T0.3, T0.4, T0.5 | 5 sub-tasks |
| 13 | Contracts + integration tests golden rule (effective 2026-06-03) | T0.1, T2.1, T3.1, T4.1, T5.1 | `## Integration Tests` section section is built structurally across all phases: T0.1 declares loader-test TOUCHES; T2.1 + T3.1 + T5.1 declare NEW chunker tests; T4.1 declares NEW `@usetheo/rag/chunkers` subpath EXTENDED. Each task contributes rows. Final 17-scenario coverage matrix is the cross-cycle audit surface. |
| 14 | R1.1 review F-arch-1 (extract _section-walk.ts) | T0.1 | Helper extracted; remark+rehype delegate |
| 15 | R1.1 review F-tests-1 (extract collect() helper) | T0.2 | Helper at tests/integration/_helpers/collect.ts |
| 16 | R1.1 review F-tests-2 (dogfood title regex meta-test) | T0.5 | Meta-test added |
| 17 | R1.1 review F-tests-3 (tighten EC-7 assertion) | T0.3 | rejects.toBeInstanceOf style |
| 18 | R1.1 review F-dom-1 (drop remark/rehype umbrella deps) | T0.4 + ADR D5 | package.json cleaned |
| 19 | Inquebrável Rule 9 (Não Reinvente) — Rule 9 evaluation per dep | T1.2 | T1.2 introduces the only NEW dep (tiktoken@^1.0.22); Acceptance Criteria of T1.2 + Dependencies table cite snapshots `33b4..,d920..,daf5..,56cb..,c846..` for 5 candidates evaluated (chonkie, @chonkiejs/core, llamaindex, tiktoken, js-tiktoken) with explicit verdicts (REJECT/DEFER/CONFIRM) |
| 20 | Inquebrável Rule 13.5 (DIP) — Tokenizer interface, Chunker interface | T1.1 + ADR D3 | Interfaces defined; no concrete leakage |
| 21 | EC-1 chunkSize default math vs gate target (5kB → 5-15) | T2.1 + ADR D7 | ADR D7 tunes defaults to 256/32; T2.1 honors |
| 22 | EC-2 medium.md fixture shape spec | T2.1 (Files to edit) | Fixture spec: ≥5 H2 + ≥10 parágrafos 200-400 chars + ~5kB |
| 23 | EC-3 Gates per-chunker (Recursive 5-15, HeadingAware 3-20) | T5.1 | Separate dogfood gates per impl |
| 24 | EC-4 Multi-sourceUri input fail-fast | T2.1 (TDD `recursive_chunker_throws_on_mixed_sourceUri_input`) | Throw ChunkerError instead of silent join |
| 25 | EC-5 tiktoken WASM init in ESM Node 20 | T1.2 (TDD `tiktoken_tokenizer_wasm_init_works_in_esm`) | Smoke test gates T2.1+T3.1 |
| 26 | EC-6 Single oversized atomic token | T2.1 (TDD `recursive_chunker_emits_oversized_chunk_with_atomic_flag_*`) + Goal/Dogfood (≥99% with 1% slack) | Emit + flag + log; gate accepts |
| 27 | EC-7 Tokenizer.dispose concurrency safety | T1.2 (TDD `tiktoken_tokenizer_dispose_during_concurrent_encode_safe`) | Pending encodes complete or throw |
| 28 | EC-8 HeadingAware undefined vs defined headingPath semantics | T3.1 (TDD `heading_aware_undefined_then_defined_path_separates_groups`) | Explicit test for group separation |
| 29 | EC-9 WASM bundler hazard for consumers | T1.2 (JSDoc of factory) | Documented in JSDoc + AC |

**Coverage: 29/29 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases (T0-T5 + Final) completed
- [ ] All tests passing — `npm test` green (TypeScript contract) + `npm run test:integration` green
- [ ] Zero TypeScript errors — `npm run typecheck`
- [ ] Zero lint warnings — `npm run lint`
- [ ] File-size budget respected (per `.claude/rules/architecture.md § Module hygiene`) — every changed file ≤ 500 LoC
- [ ] CHANGELOG.md updated under `[Unreleased]` (Inquebrável Rule 6): entries for R1.2 chunkers shipped + dependency changes (tiktoken added; remark/rehype umbrella removed)
- [ ] Backward compatibility preserved across public API (`src/index.ts` + all subpath exports including new `./chunkers`)
- [ ] Plan-specific criteria:
  - [ ] `@usetheo/rag/chunkers` subpath resolvable from external consumers
  - [ ] R1.1 dogfood gate `loaded_chunks_count = 4` still passes (T0 absorption did not regress R1.1)
  - [ ] R1.2 dogfood gate `chunks_within_token_budget == 1.0` AND `chunk_count` between 5-15 for medium.md
  - [ ] CLAUDE.md terminology fix surfaced (via T1.2 JSDoc) — `/review` should propose the CLAUDE.md edit OR human applies in same PR
- [ ] **Runtime-metric proof** — `chunks_within_token_budget == 1.0` observed via `bash scripts/dogfood-chunks-within-token-budget.sh` against real medium.md fixture (not stub)
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged to `main`, move plan to `.claude/knowledge-base/plans/completed/r1-2-chunkers-plan.md` per audit-trail-rotation.md

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER T0-T5 complete. Plan NOT done until full chain passes.

**Objective:** Validate that R1.2 chunkers work in a real workload (real tiktoken WASM, real fixtures, real R1.1 loader → chunker chain).

### Execution

```bash
npm test                                                   # 140+ contract tests (R0.1, R1.1, R1.2)
npm run test:integration                                   # 25 R1.1 + 17 new R1.2 + meta-tests
npm run typecheck                                          # zero TS errors
npm run lint                                               # zero lint warnings
bash scripts/dogfood-loaded-chunks.sh                      # R1.1 gate still passes (regression check)
bash scripts/dogfood-chunks-within-token-budget.sh         # R1.2 gate passes
```

### Acceptance Criteria

- [ ] All test suites green (`npm test` + `npm run test:integration`)
- [ ] Coverage ≥ 90% on `src/chunkers/**` (critical paths — RecursiveCharacterChunker, HeadingAwareChunker, TiktokenTokenizer dispose — 100%)
- [ ] Zero TypeScript errors
- [ ] Zero lint warnings
- [ ] **Runtime-metric proof** — `chunks_within_token_budget == 1.0` observed in JSON evidence file
- [ ] R1.1 dogfood gate `loaded_chunks_count = 4` unchanged (regression check)
- [ ] `npm ls remark` empty AND `npm ls rehype` empty (umbrella deps gone per T0.4)

### If Validation Fails

1. Identify which failures are caused by this plan's changes vs pre-existing
2. Fix all plan-caused failures before declaring the plan complete
3. Re-run validation chain
4. Pre-existing issues logged but do NOT block plan completion (document in PR description)
