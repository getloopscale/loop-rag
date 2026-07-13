# Blueprint — ROADMAP-v7 M5: fallback observability (graph/global → vector)

## Research question

How do we make the dispatcher's silent `graph`/`global` → `vector` fallback OBSERVABLE — so ops can see how
often a `strategy:'graph'` / `strategy:'global'` query actually degrades to vector (empty graph anchor,
unextracted collection, traversal error) — reusing the existing `AnalyticsSink`/`QueryEvent` metering, with
zero behavior change to the fallback itself?

## Findings from the discover (file:line)

- **The fallback is silent today.** `graphWithVectorFallback` (`packages/api/src/server/providers/retriever-selection.ts:36-49`) wraps the graph AND global retrievers: on an empty result (`out.length === 0`) OR a `RetrieverError`, it returns `vector.retrieve(params)` — with NO log, NO metric. Ops cannot tell a "graph answer" from a "graph-fell-back-to-vector answer". This is the M22/v5-M2 fail-closed design (`#100`), correct but invisible (violates the wiring-triad pillar (c) spirit for the fallback path).
- **The metering rail already exists.** The handlers emit a `QueryEvent` to an injectable `AnalyticsSink` (`app.ts:614-668`, `resolveAnalyticsSink`, fail-soft no-op when `LOOPKNOWLEDGE_ANALYTICS=off`). The event already carries fallback-style fields: `query_router_fallback` (`handlers/retrievals.ts:287`), `web_fallback_used` (`store/analytics-sink-pg.ts:67`). M5 adds a sibling field (e.g. `retriever_fallback` / `retriever_fallback_from`) — same privacy-clean shape (no raw query).
- **The gap: the wrapper has no access to the sink.** `graphWithVectorFallback` is a pure `Retriever` deep in the dispatcher; it does not see the `QueryEvent`/`AnalyticsSink` (those live at the handler boundary). So M5 must SURFACE the fallback signal from the wrapper up to the handler. The clean DIP way (matches the codebase): inject an `onFallback?(from: 'graph'|'global')` observer callback into the wrapper; the composition root wires it to record the fallback on the request-scoped event; the handler reads it into the `QueryEvent`. Fallback BEHAVIOR is unchanged (Rule 9 — the graph primitive + the fail-closed policy stay).

## The build (this is a REAL production build, NOT a gated measurement)

Unlike M3/M4 (recall-quality experiments that gated), M5 SHIPS observability: (a) an `onFallback` hook on
`graphWithVectorFallback`; (b) a request-scoped fallback recorder wired at the composition root; (c) a new
privacy-clean `QueryEvent` field + a structured log line (`retriever_fallback from=graph|global`); (d) the
`/v1/retrievals` + `/v1/answers` handlers surface it. Behind the existing `LOOPKNOWLEDGE_ANALYTICS` posture
(off → no-op, byte-identical). Metered so a dashboard can answer "what % of graph/global queries silently
became vector?" — the trust signal v7 needs before M7's posture-relax gate.

## ADRs

- **ADR-M5-1 — observe via an `onFallback` observer callback injected into the wrapper (DIP), not by returning a flag from `retrieve`.** *Rejected:* changing the `Retriever.retrieve` return type (breaks the port contract for every retriever, Rule 9/ISP); a global mutable counter (breaks request-scoping + testability, `architecture.md § DIP`).
- **ADR-M5-2 — reuse the existing `AnalyticsSink`/`QueryEvent` rail + `LOOPKNOWLEDGE_ANALYTICS` posture (no new sink).** *Rejected:* a new metrics pipeline (Rule 9 — the rail exists + carries sibling fallback fields).
- **ADR-M5-3 — zero behavior change to the fallback itself (only observability added).** *Rejected:* changing when the fallback fires (out-of-scope; that is M6/M7's data-driven call).
- **ADR-M5-4 — privacy-clean event (fallback source + boolean only, never the raw query).** *Rejected:* logging the query text (privacy regression vs the M0 `query_router_class` precedent).

## Coverage corners

- **Integration tests** — a unit/integration test proving: (a) an empty graph result records `retriever_fallback from=graph` on the event + logs it; (b) a `RetrieverError` records it; (c) a successful graph result records NO fallback; (d) the global path mirrors; (e) `LOOPKNOWLEDGE_ANALYTICS=off` → no event (byte-identical).
- **Dependencies** — none new. Reuses `AnalyticsSink`, `QueryEvent`, `resolveAnalyticsSink`, the wrapper, the handlers.
- **Tools** — the `onFallback` hook; the request-scoped recorder; the new `QueryEvent` field; the structured log line.
- **Techniques** — DIP observer callback; fail-soft metering; privacy-clean event; the wiring triad (pillar c = the fallback metric fires).

## Key evidence citations

- Silent fallback: `packages/api/src/server/providers/retriever-selection.ts:36-49`.
- Analytics rail + fallback-field precedent: `packages/api/src/server/handlers/retrievals.ts:287`; `packages/api/src/server/store/analytics-sink-pg.ts:67`; `packages/api/src/server/app.ts:614-668`.
- The privacy-clean metered precedent: the M0 `query_router_class`/`query_router_fallback` fields (v7-M0 CHANGELOG).
