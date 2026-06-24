# Review — M7 multi-provider (Anthropic LlmProvider + Cohere Embedder)

**Date:** 2026-06-24
**Slice:** M7 — remove single-vendor (OpenAI) lock-in: Anthropic LLM + Cohere embedder behind the existing DIP ports
**Implementation:** commit `ef71e67` → absorption `<this commit>`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/provider-correctness, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | **NEEDS_FIXES** | 0 | 1 | 0 | 2 | 2 |
| tests | READY_TO_MERGE | 0 | 0 | 0 | 3 | 2 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 0 | 2 |
| domain (provider-correctness) | READY_TO_MERGE | 0 | 0 | 0 | 1 | 3 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 1 | 1 |

0 BLOCKER. Domain verified every Anthropic + Cohere mapping line-by-line against the real SDK types (the two fakes-can't-catch traps — Anthropic `system` as top-level param, Cohere asymmetric `inputType` — are both correct). Wiring confirmed no orphan exports + the env-routed provider reaches generation + M0 grader + M1 rewriter via one shared instance. Cross-validation confirmed the T3.1 guard deferral was plan-authorized (EC-1) and honestly executed.

## Convergent finding + resolution (absorbed 2026-06-24)

| Finding | Sev | Reviewer(s) | Action |
|---|---|---|---|
| **Cohere default model `embed-english-v3.0` produces 1024-dim vectors, but the `embeddings` column is fixed `vector(1536)` → a Cohere ingest would be REJECTED by pgvector at INSERT.** The provider was effectively unusable end-to-end with its default, and the hazard was undocumented. | **HIGH** (architecture) + INFO (domain dimension note) | architecture + domain | **FIXED (made it work, not just documented)** — default model → `embed-v4.0` with `outputDimension: 1536` (embed-v4 supports configurable dims), matching the schema so Cohere ingest persists end-to-end. Added a `dimensions` option (default 1536). Tests: `defaults to embed-v4.0 and sends outputDimension 1536`, `honors a custom dimensions option`. Documented in `selectEmbedder`. |
| Missing-coverage on defensive branches: 96-text cap, `temperature`/`signal` forward, `null` stop_reason, streaming error-wrap, streaming usage-omit | LOW (tests) | tests | **FIXED** — added 6 tests: cohere 96-cap; anthropic temperature/signal forward, null→stop, streaming usage-omit, streaming error→LlmProviderError. Core 474 → 481. |
| Stale barrel comment ("`createAnthropicLlmProvider` DEFERRED") contradicting the new export | INFO (wiring) | wiring | **FIXED** — comment updated in `llm-providers/index.ts`. |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| architecture/cross-val — T3.1 embedder-identity guard DEFERRED to backlog | **ACCEPTED (plan-authorized)** — the plan's EC-1 honest-wiring clause explicitly permitted deferral when wiring proved disproportionate (the retrieval path does not read collection identity today → a real caller needs a new retriever-contract method). No orphan/dead export shipped; backlog `m7-embedder-identity-consistency-guard` filed; operational constraint documented in `selectEmbedder`. The LOCKED selection rule (same env-selected embedder for ingest+query) bounds the residual hazard. Unbreakable Rule 3 honesty upheld. |
| domain LOW — `temperature` is `@deprecated` on Anthropic; post-Opus-4.6 models 400 on non-1.0 temperature | **ACCEPTED (YAGNI)** — the default model (`embed-v4.0`/`claude-3-5-haiku-latest`) is unaffected; only a caller overriding to a post-4.6 model AND passing temperature would hit it. Documented risk; not a baseline defect. |
| architecture/domain LOW — `generateStream` not wrapped in `executeWithBackoff` | **ACCEPTED** — consistent with the OpenAI adapter (the mirrored shape); fixing would be a Rule-of-3 change to both adapters together, out of M7 scope. |
| wiring INFO — stale `dist/` | **ACCEPTED** — `dist/` is gitignored + off the resolution path (`exports` → `src`); `cycle-release` rebuilds. Tests resolve to source. |
| tests INFO — eval-parity is a LIVE/env-gated test | **ACCEPTED (by design, EC-2)** — parity needs real keys; CI determinism comes from the fake-client unit suites; parity is a gated/manual verification. |

## Post-absorption gate state (re-run 2026-06-24)

- `pnpm --filter @usetheo/rag test` → **481 passed** (0 type errors)
- `pnpm --filter @usetheo/rag-api test` → **638 passed + 3 todo**; sdk 56; mcp 35
- `pnpm -r typecheck` → core + api + sdk + mcp **Done**
- `pnpm -r lint` → exit 0 (both core + api)
- integration (env-gated) → 168 passed / 83 skipped (new anthropic/cohere/parity live tests skip without keys — correct)
- `/deps-audit multi-provider` → **PASS** (0 CVE across 43-pkg tree of `@anthropic-ai/sdk@0.105.0` + `cohere-ai@8.0.0`)
- `run_validation.py multi-provider` → **exit 0** (4 pass / 1 warn dogfood_run / 0 fail / 2 skip); `code_quality` **PASS** (no orphan/dead export — guard correctly not shipped)
- OpenAI default path byte-unchanged (verified) — no regression for existing deployments.

**Verdict:** READY_TO_MERGE — the 1 HIGH (Cohere dimension mismatch) was fixed by making Cohere persist end-to-end (`embed-v4.0` @ 1536), not merely documented; all LOW/INFO absorbed or accepted with rationale; provider mappings verified against the real SDK types; no orphan exports; OpenAI default preserved; single-vendor lock-in removed (Anthropic LLM + Cohere embedder selectable via env). The guard deferral is honest and backlogged.
