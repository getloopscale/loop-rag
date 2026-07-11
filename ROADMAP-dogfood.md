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

## D4 — [x] UI cross-repo (chrome-devtools) — PASS
Trilha de browser real contra o stack local do loop-console para as jornadas de UI. Dep: D1. ✅ **Jornada RAG completa dirigida 100% pela UI do dashboard** (`localhost:8090`) via chrome-devtools, end-to-end pelo edge real (forward-auth-rag Model B) → host looprag `:18082` → pgvector `:5433` → OpenAI:
1. Dashboard → **RAG** (Overview carrega pelo edge, analytics reais).
2. **Collections** → cria `d4-ui-dogfood` (`col_y4dam14…`).
3. **Documents** → ingere `atlantis-facts` (PENDING → worker embeda → ready).
4. **Ask** → "capital of Atlantis + fundador?" → resposta grounded com citação: *"The capital of Atlantis is Poseidonia, and the city was founded by King Atlas. [mdmmoc3]"*.
Evidência: `.claude/knowledge-base/dogfood/evidence/2026-07-11-d4-ui-cross-repo/` (+ screenshot `d4-ui-ask-answer.png`).

**Setup do run:** host API `:18082` + worker `src/worker.ts` (ingest não co-locado) + `make rag-up` (minta platform-admin, liga o broker, recarrega o edge). Chrome real do owner numa **aba dedicada** (nunca tocou as abas pessoais).

**Blockers do relatório anterior — REVERTIDOS empiricamente:** (a) o dashboard já estava **logado** (Kratos ok); (b) **loop-console #168** (`rag:*` não self-serve nos API Tokens) **NÃO** bloqueia as páginas RAG do dashboard — elas autorizam pela sessão/BFF via forward-auth-rag, não por API token self-serve. Único setup real necessário: subir o host+worker+rag-up.

## Como dirigir
- Por milestone: CYCLE completo (plan → implement TDD → code-quality → review → release).
- D0 primeiro sempre (destrava o resto).
