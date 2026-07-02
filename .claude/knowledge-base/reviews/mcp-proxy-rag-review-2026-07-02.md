# Review — mcp-proxy-rag (M16) — theo-rag slice

**Date:** 2026-07-02
**Slug:** mcp-proxy-rag · **milestone_id:** M16 (edge-integration) · **Repo:** theo-rag
**Verdict:** READY_TO_MERGE

## Scope of this slice

M16 spans 4 repos; this is the **theo-rag** slice: the `@usetheo/rag-mcp` streamable-HTTP + dev-TLS
transport (`packages/mcp/src/transports/streamable-http.ts`, `cli.ts`, `index.ts`) + the review-fix
resource guards (413 body cap / 503 session cap). The consolidated 4-repo review lives at
`theo-cloud/.claude/knowledge-base/reviews/mcp-proxy-rag-review-2026-07-02.md`.

## Result

Two parallel specialist agents on the full 4-repo change returned **NO BLOCKER / NO HIGH** (security)
and **CLEAN — READY_TO_MERGE** (cross-validation). For this repo specifically:

- **Per-session tenant isolation**: the gateway injects a per-tenant minted key per request; the listener
  binds a SEPARATE `RagClient` per MCP session from that bearer (each tenant's calls hit theo-rag's REST
  API with its OWN key). `streamable-http.test.ts` proves two tenants → two clients; a `binds a DISTINCT
  client per session` test + a 401-on-missing-bearer (fail-closed) test.
- **Real TLS handshake**: the HTTPS boot test generates a self-signed cert, boots the https listener, and
  does a genuine MCP `initialize` + `tools/list` over TLS asserting the 5 tools.
- **CLI**: `--transport/--host/--port/--tls-cert/--tls-key`; stdio stays default; TLS both-or-neither;
  unknown transport + port range rejected (8 `cli.test.ts` tests).
- **Review-fix (MEDIUM→fixed)**: `readJsonBody` bounds the pre-auth body to 256 KiB → 413 before buffering
  the whole body (CWE-400); the session table is capped at 1024 → 503. A new 413 test asserts it.

## Gates

- `pnpm --filter @usetheo/rag-mcp test` — **53/53 pass** (10 files) · `tsc --noEmit` — **0** · `eslint` — **0**.
- Commits on `develop`, none on `main`, no Co-Authored-By, no secrets (the TLS test generates + cleans an ephemeral cert).

## Verdict

**READY_TO_MERGE** — the streamable-HTTP + dev-TLS listener correctly isolates tenants per session, is
fail-closed on a missing bearer, and is hardened against a pre-auth body DoS. Live per-tenant proxy proof
is M18 (hermetic e2e). See the consolidated report in theo-cloud for the full 4-repo assessment.
