---
slug: r4-api-documents
date: 2026-06-05
questions_asked: 2
decisions_resolved: 1
verdict: NEEDS_DISCOVERY
---

# Grill: r4-api-documents

## Outcome

**Verdict: NEEDS_DISCOVERY** — interview halted at Q2 when user surfaced thousands-of-users-scale concern. Zero local references on RAG ingest-at-scale + zero blueprints. The Q1+Q2 recommendations (pg-boss + separate process) cannot honor the 95%-confidence principle without prior-art investigation.

Per `cycle-plan.md § Phase 0` stop conditions: "Unknown prior art surfaced during grilling → recommend `/discover-plan` first".

## Decision tree resolved

1. **Slice scope** ✅ Single slice `R4.1.3` with FAANG-grade async ingest (NOT split into 3a+3b). User explicitly chose to ship robust solution NOW vs sliced.

## Q&A log

### Q1: MVP scope for async ingest

**Recommended**: MVP é (a) sync-only block-and-return — POST aguarda `pipeline.ingest()` inline e retorna 201 ready/failed; PDF grande timeout é Accepted Risk + backlog `r4-api-async-ingest`. (a) é simples mas amateur; (b) in-process bg promise tem failure mode crítico (process crash → stuck pending); (c) worker queue é over-engineering para slice mínimo.

**User decision**: Override — quer FAANG-grade NOW. Confirmou pg-boss + worker queue path. Não amateur sync-only.

**Sub-rec**: pg-boss (Postgres-backed, zero nova infra, ~12k stars, MIT) escolhido sobre BullMQ (Redis dep) e Temporal/Inngest (SaaS lock-in). Per Unbreakable Rule 9 (não reinvente).

### Q2: pg-boss worker — same process ou separate?

**Recommended**: Separate process. Per FAANG-grade choice: HTTP latency profile ≠ ingest CPU profile; worker crash NÃO derruba HTTP; scaling independente (1 HTTP × N workers); docker compose +1 service `worker`. Trade-off 1 sessão extra de wiring (NEW `packages/api/src/worker.ts` + Dockerfile entry + graceful drain).

**User decision**: Não respondeu Q2 diretamente — escalou para meta-pergunta "milhares de usuários, pense bem, temos referências?"

### User escalation

User questionou: "milhares de usuários — pense bem SE qual o melhor caminho? Temos referências para entender como implementam?"

Codebase-first verification:
- `ls .claude/knowledge-base/references/` → vazio
- `ls .claude/knowledge-base/discoveries/blueprints/` → apenas `dogfood-run-blueprint.md` (unrelated)
- `CLAUDE.md § Projetos Recomendados` → genéricos (FastAPI, etcd, Crossplane, etc); ZERO RAG-ingest-focused

Conclusão honesta: as recomendações em Q1+Q2 eram palpites educados sem prior-art rigor. Em thousands-of-users scale o design space muda materially:
- Throughput: pg-boss ~100 jobs/s/worker; 10k users × 50 docs/dia = 60 jobs/s sustained → multi-worker mandatory + lock contention real
- OpenAI rate limits: tier 1 = 500 RPM embedding → backpressure mandatory
- Multi-tenancy: per-collection quotas, fair-share scheduling, dedupe (content hash)
- Idempotency: same external_id re-POST (upsert vs noop vs error)
- Partial failure recovery: parse OK + embed fails halfway
- Dead-letter + retry policy não-trivial

## Discovery scope recommended for next phase

`/discover-plan r4-api-documents-ingest-at-scale` should investigate:

1. **r2r** (open-source RAG, cited multiple times nos planos como referência conceitual mas NUNCA clonado local) — ingestion pipeline patterns, service+workflow split, async architecture
2. **Mintplex Labs AnythingLLM** — production multi-tenant RAG OSS, document upload + processing UX
3. **OpenAI Vector Stores API** — async upload + `processing` polling pattern em managed service
4. **LlamaIndex IngestionPipeline** (Python ref, pattern transferable) — declarative ingestion stages
5. **Trigger.dev / Inngest vs pg-boss vs BullMQ comparison** — TypeScript-native managed alternatives + concrete trade-offs at 10k+ users scale
6. **Pinecone async embedding job pattern** — managed service that solved this exactly
7. **Cohere Embed Jobs API** — batch embedding pattern (rate-limit-friendly)

Coverage Corners to drive the blueprint:
- Async architecture pattern (in-process bg / process pool / managed service / hybrid)
- Backpressure + rate-limit choreography (token bucket on OpenAI quotas)
- Multi-tenancy enforcement (collection_id as tenant boundary; quota persistence)
- Idempotency + dedupe semantics (external_id + content hash)
- Observability (per-document cost tracking, latency, error classification)

## Next step

```
/discover-plan r4-api-documents-ingest-at-scale
```

After blueprint lands at `knowledge-base/discoveries/blueprints/{slug}-blueprint.md` with verdict ≥ SHIPPABLE_WITH_CAVEATS:
- Re-run `/grill-me r4-api-documents` with prior-art grounding
- Then `/to-plan r4-api-documents`
- Then `/edge-case-plan` → `/deps-audit` → `/plan-confidence` → `/implement`
