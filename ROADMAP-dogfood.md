# ROADMAP — Dogfood total (100% do sistema: API + SDK + MCP + UI)

> Programa para levar o `/dogfood` a exercitar **todas as jornadas** do looprag através de **cada superfície** que ele expõe. Decisão do owner (2026-07-10): cobertura **exaustiva** das ~65 rotas + trilha **UI cross-repo** via chrome-devtools. Cada milestone roda o CYCLE completo até READY_TO_MERGE.

**Estado hoje:** dogfood é HTTP-only (`runner.ts:348` injeta só `{baseUrl, fetch}`), ~8% da API (s001 collections, s002 ingest; s003/s004/s006 placeholders), 0% SDK, 0% MCP. UI vive no loop-console.

## D0 — [x] Fundação multi-superfície (contrato `{ baseUrl, fetch, sdk, mcp }`)
Estender o runner para injetar um `RagClient` real (SDK) e um invoker MCP e2e real (in-memory Client↔Server sobre `createServer(sdk)`), além do `fetch`. Backward-compat: s001/s002 inalterados. Um cenário-prova exercita a MESMA jornada (create collection) por HTTP + SDK + MCP e assere paridade. **Gargalo — bloqueia D1–D4.** Dep: — ✅ `s000-multisurface-parity` 4/4.

## D1 — [x] API exaustiva (HTTP) — todas as ~65 rotas
Completar s003 (retrievals), s004 (answers+stream), s006 (webhooks) + documents-full (url/file/retry/content/summary/chunks/elements), api_keys, members, connectors, analytics, healthz. Dep: D0 ✅ 13 cenários / 78 sub-cases verdes em infra real (HTTP+Postgres+OpenAI): s001/s002/s003/s004/s006/s007/s008/s009/s010/s011. Achou+corrigiu 2 bugs de contrato SDK↔server (#95, #96).

## D2 — [x] Paridade SDK — cada jornada via `RagClient`
Cada jornada que o SDK envolve, dogfoodada pelo client, provando paridade com o HTTP. Dep: D0, D1 ✅ `s012-sdk-journeys` 12/12 (collections CRUD + api_keys + members via RagClient real).

## D3 — [x] MCP e2e — as 5 tools via protocolo
`create_collection`, `ingest_document`, `retrieve`, `ask`, `list_collections` exercidas end-to-end pelo invoker MCP. Dep: D0 ✅ `s013-mcp-tools` 5/5 (JSON-RPC real → SDK → HTTP → DB). Destravou #95/#96.

## Review formal — [x] READY_TO_MERGE
Review independente (fresh-eyes) de todo o diff do programa: 0 BLOCKER, 0 HIGH; contrato #95/#96 100% alinhado core↔mcp↔server (sem leituras órfãs de `.collection`); sem secrets; wiring vivo. 1 MEDIUM (honestidade comentário s013) corrigido. Relatório: `.claude/knowledge-base/reviews/dogfood-program-review-2026-07-11.md`.

## D4 — [ ] UI cross-repo (chrome-devtools) — BLOQUEADO upstream
Trilha de browser real contra o stack local/app-dev do loop-console para as jornadas de UI. Dep: D1.
**Estado (2026-07-11):** o dashboard local responde pelo edge (`http://localhost:8090/` → 200) e a rota `/v1/rag/*` é fail-closed correta (401 sem auth). Porém o journey rag-**via-UI** NÃO é completável autonomamente agora, por blockers empilhados já rastreados:
1. **Host looprag down** — a capability rag exige o host rodando em `:18082` (api+worker), com `LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN` + cloud-pg (`therag@localhost:5432`) + `OPENAI_API_KEY`, e `make rag-up` (loopscale-workspace) para mintar o platform-admin e recarregar o edge (`dev/rag-up.sh`).
2. **Kratos local** — login/register no dashboard local tem blocker conhecido (register-proxy).
3. **loop-console #168** — `rag:*` **não é self-serve no dashboard**: mesmo com tudo up, a UI não consegue provisionar uma key rag → o journey create/ingest/ask via UI é bloqueado no produto, upstream.
4. **Chrome debug** — a sessão de debug disponível (`:9222`) é o Chrome **pessoal** do owner (abas sensíveis: npm tokens, claude.ai) — regra inviolável de não mexer em sessão pessoal. Requer uma instância isolada dedicada.
**Desbloqueio:** resolver loop-console #168 (rag:* self-serve) + subir o host via a receita acima; então dirigir login→collections→ingest→ask via chrome-devtools numa instância de Chrome dedicada.

## Como dirigir
- Por milestone: CYCLE completo (plan → implement TDD → code-quality → review → release).
- D0 primeiro sempre (destrava o resto).
