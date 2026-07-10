# ROADMAP — Dogfood total (100% do sistema: API + SDK + MCP + UI)

> Programa para levar o `/dogfood` a exercitar **todas as jornadas** do looprag através de **cada superfície** que ele expõe. Decisão do owner (2026-07-10): cobertura **exaustiva** das ~65 rotas + trilha **UI cross-repo** via chrome-devtools. Cada milestone roda o CYCLE completo até READY_TO_MERGE.

**Estado hoje:** dogfood é HTTP-only (`runner.ts:348` injeta só `{baseUrl, fetch}`), ~8% da API (s001 collections, s002 ingest; s003/s004/s006 placeholders), 0% SDK, 0% MCP. UI vive no loop-console.

## D0 — [ ] Fundação multi-superfície (contrato `{ baseUrl, fetch, sdk, mcp }`)
Estender o runner para injetar um `RagClient` real (SDK) e um invoker MCP e2e real (in-memory Client↔Server sobre `createServer(sdk)`), além do `fetch`. Backward-compat: s001/s002 inalterados. Um cenário-prova exercita a MESMA jornada (create collection) por HTTP + SDK + MCP e assere paridade. **Gargalo — bloqueia D1–D4.** Dep: —

## D1 — [ ] API exaustiva (HTTP) — todas as ~65 rotas
Completar s003 (retrievals), s004 (answers+stream), s006 (webhooks) + documents-full (url/file/retry/content/summary/chunks/elements), api_keys, members, connectors, analytics, healthz. API de ~8% → 100%. Dep: D0

## D2 — [ ] Paridade SDK — cada jornada via `RagClient`
Cada jornada que o SDK envolve, dogfoodada pelo client, provando paridade com o HTTP (mesma jornada, superfícies concordam). Dep: D0, D1

## D3 — [ ] MCP e2e — as 5 tools via protocolo
`create_collection`, `ingest_document`, `retrieve`, `ask`, `list_collections` exercidas end-to-end pelo invoker MCP (in-memory ou streamable-HTTP). Dep: D0

## D4 — [ ] UI cross-repo (chrome-devtools)
Trilha de browser real contra o stack local/app-dev do loop-console para as jornadas de UI. Cross-repo, depende do stack-local. Dep: D1

## Como dirigir
- Por milestone: CYCLE completo (plan → implement TDD → code-quality → review → release).
- D0 primeiro sempre (destrava o resto).
