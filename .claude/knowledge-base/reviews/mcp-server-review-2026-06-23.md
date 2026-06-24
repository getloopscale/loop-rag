# Review — M6 mcp-server (`@usetheo/rag-mcp` stdio MCP server)

**Date:** 2026-06-23
**Slice:** M6 — MCP server exposing RAG journeys as Claude tools over the SDK
**Implementation:** commit `33ac913` → absorption `<this commit>`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/security, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 0 | 3 | 2 |
| tests | **NEEDS_FIXES** | 0 | 1 | 2 | 2 | 1 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 2 | 1 |
| domain (api/security) | READY_TO_MERGE | 0 | 0 | 0 | 3 | 2 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 1 | 1 |

0 BLOCKER. Domain/security confirmed **no secret-leak path** end-to-end (the API key is env-only, never in a tool result/log/stdout; `safeMessage` emits only HTTP status / error-class name and logs the full error to stderr; sentinel-secret test at unit + e2e). The single HIGH (tests) + cross-validation's convergent LOW pinpointed one real integrity gap: **EC-3 (empty/whitespace rejection) was claimed in the Coverage Matrix + CHANGELOG but untested, and whitespace was not actually rejected** (`z.string().min(1)` does not trim).

## Convergent findings + resolution (absorbed 2026-06-23)

| Finding | Sev | Reviewer(s) | Action |
|---|---|---|---|
| EC-3 claimed-covered but UNTESTED; the two named RED tests absent; `min(1)` guards exercised by zero tests; **whitespace-only input NOT rejected** despite the AC | HIGH (tests) + LOW×2 (cross-val) | tests + cross-validation | **FIXED** — schemas changed to `z.string().trim().min(1)` on `name`/`query`/`question`/`collection`/`collection_id` (whitespace now rejected); added 2 e2e rejection tests (`ask` whitespace question → `isError` validation result + SDK NOT called; `create_collection` empty name → `isError`). EC-3 is now genuinely enforced and tested at the transport boundary. |
| `retrieve` strategy/`top_k`/`filter` pass-through untested (M4 filter is the headline value) | MEDIUM (tests) | tests | **FIXED** — added `retrieve passes strategy, top_k and filter through to retrievals.create` (asserts `$ne` filter reaches the SDK). |
| `list_collections` empty branch untested | MEDIUM (tests) | tests | **FIXED** — added `list_collections renders the empty case as "No collections."`. |
| `ingest_document` optional `name` branch + `create_collection` optional `description` branch untested | LOW (tests) | tests | **FIXED** — added two pass-through unit tests. |
| `safeMessage` could leak if a future SDK error sets `name` from server data; raw `(err).status` access on a non-object | LOW (domain LOW-1/LOW-2, architecture #1) | domain + architecture | **FIXED** — `safeMessage` now uses `err instanceof RagAPIError` for status and an allowlist `/^[A-Za-z]+Error$/` on the class name, falling back to `'Error'`. Defense-in-depth against upstream drift. |
| `formatRetrieval` assumed `score` is always a finite number | LOW (domain LOW-3) | domain | **FIXED** — `typeof r.score === 'number' ? toFixed(3) : 'n/a'`. |

Test count: **29 → 35** (all green). typecheck + lint clean; build emits shebang'd `dist/index.js`.

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| architecture #2 — `exports`/`types` map advertises a library surface (`index.ts` is a side-effecting bin) | **ACCEPTED** — bin-only package; importing it as a library is not a supported path. Optional follow-up to split a `lib.ts`; not a release gate. |
| domain INFO-1 — SSRF via `url` ingest | **ACCEPTED (out of scope)** — the URL is fetched server-side by `@usetheo/rag-api`, not by this adapter. SSRF mitigation is the API's concern; the adapter correctly does not fetch. `z.string().url()` is the right input hygiene here. |
| wiring INFO / domain — `SERVER_VERSION` hardcoded, may drift from package.json | **ACCEPTED** — cosmetic; the version string reported to the host. Revisit if it matters at release. |
| architecture #3 — `url as string` cast after the XOR guard | **ACCEPTED** — the guard proves definedness; cast is localized and commented. |
| tests INFO / cross-val — EC-4 default-base-URL test asserts only `instanceof` | **ACCEPTED** — the SDK owns `DEFAULT_BASE_URL`; the path is exercised, the default is the SDK's contract. |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm --filter @usetheo/rag-mcp test` → **35 passed** (8 files)
- `pnpm -r typecheck` → core + api + sdk + mcp **Done**, 0 errors
- `pnpm --filter @usetheo/rag-mcp lint` → exit 0
- `pnpm --filter @usetheo/rag-mcp build` → emits `dist/index.js` with `#!/usr/bin/env node`
- `run_validation.py mcp-server` → **exit 0** (4 pass / 1 warn dogfood_run PASS_WITH_CAVEATS / 0 fail / 2 skip); `code_quality` **PASS**
- `/deps-audit mcp-server` → **PASS** (0 CVE across the 92-package `@modelcontextprotocol/sdk@1.29.0` tree)
- Security invariant: API key env-only, never in a tool result/log/stdout (sentinel test unit + e2e); EC-1 no-stdout-pollution enforced by a contract test; secret-safe `isError` mapping.

**Verdict:** READY_TO_MERGE — 0 BLOCKER; the 1 HIGH (untested + unenforced EC-3) and the convergent MEDIUM/LOW findings all absorbed; the slice is wired end-to-end with a real in-memory e2e at the MCP protocol seam; DIP-clean (SDK client injected at the composition root); no secret-leak path; `ask` surfaces citations + the M0/M1 `confidence` verdict. The MCP surface is the enabler for real live validation via Claude.
