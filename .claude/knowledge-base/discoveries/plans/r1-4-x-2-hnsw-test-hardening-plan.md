# Discovery Plan: R1.4.x.2 HNSW test hardening

> **Version 1.0** — Investiga como projetos de referência (r2r) testam o uso do índice HNSW de pgvector contra Postgres real, incluindo gerenciamento de cliente pool, padrões `SET LOCAL`/`SET SESSION` em conexões pooleadas, extração de SQL de produção para reuso em testes, seleção de threshold + ANALYZE, e DDL manual de índices pgvector que ORMs (drizzle/SQLAlchemy) não emitem. Blueprint vai informar R1.4.x.2 implementation plan que absorve o cluster F-1+F-2+F-3+F-4+F-8 do `/review r1-4-x-1-review-caveats-cleanup`.

**Slug:** `r1-4-x-2-hnsw-test-hardening`
**Owner:** paulohenriquevn
**Created:** 2026-06-03
**Time budget:** 3h (r2r 2h + prior_art 1h)

## Context

`/review r1-4-x-1-review-caveats-cleanup` (2026-06-03) returnou 1 CRITICAL + 4 MAJOR como cluster HNSW:

- **F-1 CRITICAL** (dismissed via ADR): `SET LOCAL enable_seqscan = off` em `pool.query()` direto é no-op porque `SET LOCAL` exige transação explícita; pooled connection auto-commit reseta. Test atual `tests/integration/retrievers/vector-retriever.integration.test.ts:259-310` passa hoje SOMENTE porque planner organicamente escolheu HNSW para corpus de 12 chunks.
- **F-2 MAJOR**: EXPLAIN SQL é hand-transcription do production em `src/retrievers/vector-retriever.ts:127-143`. Drift risk: production muda, test continua passando.
- **F-3 MAJOR**: 12 chunks abaixo do threshold de seleção HNSW + sem `ANALYZE` post-seed. Flaky contra Postgres version drift.
- **F-4 MAJOR**: dogfood gate é grep-only (`grep -q "integration_uses_hnsw_index"`). Não comportamental.
- **F-8 MAJOR**: `embeddings_vector_hnsw` é manual DDL appended ao migration SQL porque `drizzle-kit push` não emite pgvector index. Fresh dev env via `npm run db:push` falha F-9 test.

Roadmap impact: R1.5 pipeline orchestrator e2e gate depende de HNSW + composer funcionando confiavelmente. R1.4.x.2 DEVE shippar antes de R1.5 começar.

Relatório /review fonte: `.claude/knowledge-base/reviews/r1-4-x-1-review-caveats-cleanup-review-2026-06-03.md`
SEED do R1.4.x.2: `.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-seed-plan.md`
Project rule consumed: `.claude/rules/testing.md` (pyramid expectations); `.claude/rules/architecture.md` (DIP boundaries for helper extraction)

## Objective

Blueprint deve permitir decidir: **(a) qual padrão de transaction-wrap + client-checkout usar para `SET LOCAL` em vitest com pg.Pool; (b) qual padrão de extração SQL para reuso production↔test (helper função vs spy interception); (c) qual row count + ANALYZE strategy garante HNSW selection determinístico; (d) qual estratégia de DDL manual contornar limitação drizzle-kit + emitir from test setup helper.**

Sucesso medível (4 critérios):

- [ ] Todas as 8 research questions answered with `.claude/knowledge-base/references/` AND web citations
- [ ] Cross-cutting comparison table cobre r2r (in-scope) vs prior_art (PostgreSQL + pgvector docs)
- [ ] Recommendations section provê pelo menos UMA proposta concreta por research question (4 corners + prior_art)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope

| Project | In-scope subdirs | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/py/` | `tests/integration/` + `core/providers/database/` | r2r usa pgvector + tem padrões maduros de integration tests; R1.4 vector-retriever foi adaptado de `r2r/py/core/providers/database/chunks.py` |
| Web (allowlisted) | `www.postgresql.org` SET LOCAL semantics + `github.com/pgvector/pgvector` HNSW recommendations | Authoritative source para tx + planner threshold contracts |

### Out-of-Scope

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/supavec/` | Supavec wraps Supabase via RPC; não usa pg.Pool client checkout direto — não aplicável ao cluster pg.Pool transaction wrap |
| `.claude/knowledge-base/references/r2r/py/core/main/`, `r2r/py/core/agent/`, `r2r/py/docs/` | Off-topic (LLM/agent/docs); R1.4.x.2 é puramente sobre test infra + HNSW |
| `.claude/knowledge-base/references/r2r/js/`, `r2r/deployment/`, `r2r/docker/` | TypeScript port + deploy infra fora do scope; R1.4.x.2 vai escrever TS test code mas aprende padrão GENÉRICO da impl Python |
| arXiv HNSW paper (Malkov & Yashunin) | Algorithm-level concern; R1.4.x.2 é sobre TESTING o índice, não implementando |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r 2h (primário) + prior_art web 1h. TOTAL 3h.

**Rationale:** R1.4.x.2 é slice pequeno (5 caveats; estimativa ~10-15 commits). Não justifica deep-dive de 4-8h. r2r é referência canônica + única que usa pgvector real; prior_art web é PostgreSQL docs (autoritativas, breves para SET LOCAL semantics).

**Alternatives considered:** Equal split (1.5h r2r + 1.5h web) — rejected; r2r é onde a maior parte das técnicas reusáveis vivem. Deep-dive 8h em r2r — rejected; slice escopo não justifica.

**Stop condition — per question:** Após 3 retries com query variants distintos (grep pattern → file glob → broader scope), se Fase A não retornar hotspots, marcar BLOCKED com reason "Fase A exhausted" e continuar.

**Stop condition — per project:** Quando time budget esgotado com perguntas pending, marcar BLOCKED com reason "budget exhausted".

### D2 — r2r é a única referência local porque é o único projeto cloned que usa pgvector

**Decision:** Investigar APENAS r2r (Python) entre as references locais. supavec é deferred per "Out-of-Scope" rationale.

**Rationale:** Per CLAUDE.md e blueprints anteriores (R1.4 retrievers blueprint), r2r `py/core/providers/database/chunks.py` foi o blueprint do nosso vector-retriever. Padrões de teste deles são os MAIS RELEVANTES.

**Consequences:** Single-reference blueprint; risk de overfitting ao padrão r2r. Mitigado por prior_art web (PostgreSQL + pgvector docs autoritativas).

### D3 — prior_art web é mandatory porque r2r pode ter o MESMO bug F-1

**Decision:** Adicionar 2 prior_art questions (Q7 PostgreSQL SET LOCAL semantics + Q8 pgvector HNSW threshold) NÃO apenas como complemento — mas como **validação que r2r está CERTO**. Se r2r também usa `SET LOCAL` sem transação, isso seria evidência do bug propagado, não solução.

**Rationale:** Inquebrável Rule 3 (honestidade extrema). r2r pode ter o mesmo bug que descobrimos. Prior_art web confirma o padrão CORRETO independentemente.

**Alternatives considered:** Skip prior_art (only r2r) — rejected per Rule 3.

## Research Questions

| # | Question | Corner | Method | Expected answer shape |
|---|---|---|---|---|
| Q1 | Como r2r `test_indices.py` testa HNSW index usage? Usa EXPLAIN? Parser de plan? | tests | `Read .claude/knowledge-base/references/r2r/py/tests/integration/test_indices.py`; `Grep "EXPLAIN\|hnsw\|index" .claude/knowledge-base/references/r2r/py/tests/integration/` | Code snippets + table de assertions usadas |
| Q2 | Como r2r seed corpus para garantir HNSW selection? Threshold de rows? ANALYZE pattern? | tests | `Grep "ANALYZE\|conftest\|fixture\|VACUUM" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py`; `Read test_indices.py + test_retrieval.py` para entender seed scale | Table com row counts + ANALYZE strategy + fixtures |
| Q3 | Como r2r extrai SQL de produção para reuso em testes? Helper builder? Spy interception? OR duplicação? | techniques | `Grep "EXPLAIN\|build_query\|sql_helper" .claude/knowledge-base/references/r2r/py/core/providers/database/`; comparar com `test_indices.py` para ver se há transcrição manual OR shared helper | Code snippets + pattern verdict (helper / spy / duplicate) |
| Q4 | Como r2r gerencia conexão para `SET LOCAL`? Transação wrap? Cliente dedicado? `SET SESSION` em pool? | techniques | `Grep "SET LOCAL\|SET SESSION\|BEGIN\|conn.transaction\|asyncpg.Connection" .claude/knowledge-base/references/r2r/py/`; `Read core/providers/database/chunks.py` + `test_indices.py` | Code snippets + tx-wrap pattern |
| Q5 | Como r2r emite pgvector index DDL? Migration tool nativamente suporta OR custom DDL? | tools | `Grep "CREATE INDEX.*hnsw\|CREATE INDEX.*vector\|alembic\|migration" .claude/knowledge-base/references/r2r/py/`; `Read py/core/providers/database/*.py` para migration logic | Code snippet + verdict: nativo vs custom DDL |
| Q6 | Quais deps de teste/postgres r2r usa que informam padrões R1.4.x.2? (asyncpg vs psycopg, pytest-postgresql, fixtures) | deps | `Read .claude/knowledge-base/references/r2r/py/pyproject.toml`; `Grep "import" tests/integration/conftest.py` | List de deps + version + role no test infra |
| Q7 | PostgreSQL docs autoritativas: `SET LOCAL` semantics fora de transação. Behavior documentado? Recommended pattern em conexões pooleadas? | prior_art | `WebFetch www.postgresql.org/docs/current/sql-set.html` + `www.postgresql.org/docs/current/runtime-config.html` | Quote literal + reference URL |
| Q8 | pgvector docs autoritativas: HNSW row threshold para planner seleção. ANALYZE recommendation? `enable_seqscan` toggling pattern? | prior_art | `WebFetch github.com/pgvector/pgvector` (README + docs) | Quote literal + reference URL |

## Coverage Matrix

| Question | Corner | Method (Fase A — Grep/find) | Method (Fase B — Read/WebFetch) | Notes |
|---|---|---|---|---|
| Q1 | tests | `Grep "EXPLAIN\|index" .claude/knowledge-base/references/r2r/py/tests/integration/test_indices.py` | Read full test_indices.py | — |
| Q2 | tests | `Grep "ANALYZE\|fixture" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py` | Read conftest.py + relevant test files | — |
| Q3 | techniques | `Grep "build_query\|sql_helper" .claude/knowledge-base/references/r2r/py/core/providers/database/` | Read chunks.py + test_indices.py side-by-side | — |
| Q4 | techniques | `Grep "SET LOCAL\|conn.transaction" .claude/knowledge-base/references/r2r/py/` | Read top 3 hits OR conftest fixtures | — |
| Q5 | tools | `Grep "CREATE INDEX.*hnsw\|alembic" .claude/knowledge-base/references/r2r/py/` | Read migration files OR provider init | — |
| Q6 | deps | `Read pyproject.toml + conftest imports` | n/a (file read sufficient) | — |
| Q7 | prior_art | WebSearch "PostgreSQL SET LOCAL transaction semantics pooled connection" | WebFetch postgresql.org/docs/current/sql-set.html | Snapshot SHA write |
| Q8 | prior_art | WebSearch "pgvector HNSW enable_seqscan ANALYZE threshold" | WebFetch github.com/pgvector/pgvector README + docs/ | Snapshot SHA write |

**Coverage: 8/8 (100%)** — every question has a method.

### Corner distribution

- tests: 2 (Q1, Q2)
- techniques: 2 (Q3, Q4)
- tools: 1 (Q5)
- deps: 1 (Q6)
- prior_art: 2 (Q7, Q8)

**5/5 corners populated**, max 3 per corner respected, 8 total within 5-10 budget.

## Halt-loop checkpoints

Per `/discover-execute`, sub-task DONE quando:

1. **Per question**: Fase A + Fase B completados; answer recorded in blueprint draft com citation (file:line para local OR snapshot SHA para web).
2. **Per project (r2r)**: 6 r2r questions (Q1-Q6) answered OR budget exhausted.
3. **Per web batch**: 2 prior_art questions (Q7-Q8) answered with allowlisted domain citations + snapshot file written.

Promise `BLUEPRINT_COMPLETE` quando todas as 8 questions answered OR honest BLOCKED report com remaining gaps.

## Acceptance Criteria

- [ ] All 8 research questions answered with citations
- [ ] Every `.claude/knowledge-base/references/{r2r}/{path}` cited path verified via `Path.exists()`
- [ ] Every web URL cited has corresponding snapshot file at `.claude/knowledge-base/discoveries/snapshots/r1-4-x-2-hnsw-test-hardening/{sha256}.md`
- [ ] Cross-cutting comparison table (r2r vs PostgreSQL docs vs pgvector docs) populated
- [ ] Recommendations section: at least 1 concrete proposal per question (8 proposals minimum)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

- All acceptance criteria above met
- Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r1-4-x-2-hnsw-test-hardening-blueprint.md`
- Blueprint passes `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS (per `.claude/rules/discover-blueprint-golden-rule.md`)
- All hard gates respected (per `.claude/rules/discover-plan-golden-rule.md` § Rules that cannot be bent):
  - All 5 coverage corners populated (no `DEFER-CORNER` markers needed)
  - All cited paths exist
  - All web citations allowlisted + snapshots written
  - All 10 mandatory sections present
  - 3 ADRs (D1, D2, D3) ≥ 2 minimum
  - Question budget (8 in [5,10]) + per-corner cap (max 3) respected
  - Method (Fase A + Fase B) on every Q
