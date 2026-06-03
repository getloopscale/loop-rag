# Discovery Plan: R1.4.x.2 HNSW test hardening

> **Version 1.1** — Investiga como projetos de referência (r2r) gerenciam connection lifecycle + production SQL extraction para inspirar padrões de teste HNSW no R1.4.x.2, suplementado por prior_art autoritativo (PostgreSQL + pgvector docs) que fornece o pattern correto para `SET LOCAL` em pooled connections + HNSW selection threshold. Blueprint vai informar R1.4.x.2 implementation plan que absorve o cluster F-1+F-2+F-3+F-4+F-8 do `/review r1-4-x-1-review-caveats-cleanup`.
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 7 edge cases de `.claude/knowledge-base/reviews/r1-4-x-2-hnsw-test-hardening-edge-cases-2026-06-03.md`:
> - EC-1 (MUST FIX): Q1 pivoted — `test_indices.py` é stub (todo código comentado); zero EXPLAIN em r2r/py/. Q1 agora foca em production code (`chunks.py`) HNSW query contract extraído para reuso, NÃO no test pattern (que não existe).
> - EC-2 (MUST FIX): Q4 pivoted — zero `SET LOCAL` em r2r/py/. Q4 agora foca em connection management (`postgres.py + base.py`) que r2r DOES tem, NÃO em SET LOCAL pattern (que r2r não tem).
> - EC-3 (MUST FIX): D1 budget bumped — web 1h → 2h (total 4h). Q1+Q4 pivots forçam dependência maior em prior_art (PostgreSQL SET LOCAL semantics + pgvector HNSW threshold).
> - EC-4 (SHOULD TEST): Q5 halt-loop checkpoint — fallback grep para `IndexMethod.hnsw` enum (verificado: `chunks.py:848`) se literal "CREATE INDEX hnsw" zero hits.
> - EC-5 (SHOULD TEST): Q6 path explícito — `r2r/py/pyproject.toml` (não root; r2r é monorepo).
> - EC-6 (DOCUMENT — ADR D4): r2r DELIBERADAMENTE não testa HNSW; blueprint deve documentar gap honestamente em vez de inventar pattern (Inquebrável Rule 3).
> - EC-7 (DOCUMENT — ADR D5): supavec conditional fallback se Q1/Q4 prior_art ainda insufficient. D2 confirmed correct (zero EXPLAIN/SET LOCAL em supavec).

**Slug:** `r1-4-x-2-hnsw-test-hardening`
**Owner:** paulohenriquevn
**Created:** 2026-06-03 (v1.0); EC absorption 2026-06-03 (v1.1)
**Time budget:** 4h (r2r 2h + prior_art 2h — EC-3 bumped)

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

### D1 — Time budget + stop conditions (EC-3 absorbed v1.1)

**Decision:** r2r 2h + prior_art web 2h. TOTAL 4h. (Bumped from 3h em v1.0.)

**Rationale:** EC-3 absorbed — Q1 e Q4 foram pivoted (per EC-1 + EC-2) porque r2r não tem os padrões originalmente assumidos (zero `EXPLAIN`, zero `SET LOCAL`). Isso força prior_art a fornecer a substância autoritativa de pattern (em vez de complement). 30min/web question × 4 cobertura efetivas (Q7+Q8 + substituting partial Q1+Q4) = 2h web. r2r 2h continua adequado para Q2/Q3/Q5/Q6 que ainda têm fontes locais.

**Alternatives considered:** Manter 1h web e accept shallow Recommendations — rejected, DoD exige "1 proposta concreta per question". Bump r2r para 3h — rejected; r2r não tem mais informação útil para mining adicional. Defer to /discover-improve para suprir gap — rejected; planning corretamente upfront é mais eficiente.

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

**Confirmation post-pivot (v1.1):** Verificado durante edge-case review — r2r tem ZERO `EXPLAIN` e ZERO `SET LOCAL` em todo `r2r/py/`. Confirms D3's premise: r2r não pode validar o padrão; prior_art web é a única fonte autoritativa.

### D4 — Honest blueprint: r2r DELIBERADAMENTE não testa HNSW (EC-6 absorbed v1.1)

**Decision:** Blueprint deve DOCUMENTAR explicitamente que r2r não tem padrões de teste de HNSW (test_indices.py é stub; zero EXPLAIN). Não inventar pattern ou pretender que r2r forneceu algo que não forneceu.

**Rationale:** Inquebrável Rule 3 (honestidade extrema). Conclusões válidas do blueprint:
1. r2r `chunks.py` linhas 848-892 mostram HNSW DDL pattern (production code) — utilizável para Q1/Q5
2. r2r `postgres.py`/`base.py` mostram connection management — utilizável para Q4
3. r2r NÃO valida HNSW post-creation em testes — gap honesto; nosso R1.4.x.2 vai além do que r2r faz
4. Recommendations section deve refletir: "tecnica não-trivial vinda de prior_art Q7+Q8, não de r2r"

**Alternatives considered:** Forçar fit (inventar pattern baseado em r2r) — rejected per Rule 3. Skip Q1/Q4 totally — rejected; production code de r2r ainda é informativo mesmo sem test pattern.

### D5 — supavec conditional fallback (EC-7 absorbed v1.1)

**Decision:** supavec permanece out-of-scope per D2 (Supabase RPC, não pg.Pool direto; ZERO EXPLAIN/SET LOCAL hits confirmed). SE durante `/discover-execute` o blueprint draft mostrar Q1/Q4 Recommendations ainda insufficient mesmo após prior_art (Q7+Q8) expandido, ATIVAR supavec quick-scan (~15min budget) como fallback de última instância.

**Rationale:** D2 confirmed correct (zero local references); but Inquebrável Rule 1 (95% confidence) — se blueprint final ainda for tentative, supavec scan barato pode confirmar/desconfirmar antes de SHIPPABLE_WITH_CAVEATS.

**Trigger to activate:** blueprint draft tem "tentative" OR "unclear" em qualquer Q1/Q4 Recommendation pós-Q7+Q8 absorption.

**Alternatives considered:** Re-include supavec from v1.0 — rejected; D2 still applies as primary. Skip fallback entirely — rejected; reservation against insufficient blueprint.

## Research Questions

| # | Question | Corner | Fase A (Grep/find) | Fase B (Read/WebFetch + answer shape) |
|---|---|---|---|---|
| Q1 | (EC-1 PIVOTED v1.1) Como r2r **production** `core/providers/database/chunks.py` constrói HNSW queries? Qual contract/signature poderia ser extraído para reuso em TS test code? Por que `test_indices.py` está stub? | tests | `Grep "hnsw\|<=>\|cosine\|IndexMethod" .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` | `Read .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` (linhas 840-900 — HNSW DDL); verificar `test_indices.py` para confirmar stub. Answer shape: code snippets de production HNSW emission + hipótese fundamentada para test stubbing |
| Q2 | Como r2r seed corpus para garantir HNSW selection? Threshold de rows? ANALYZE pattern? | tests | `Grep "ANALYZE\|conftest\|fixture\|VACUUM" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py` | `Read .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py + test_retrieval.py` para entender seed scale. Answer shape: table com row counts + ANALYZE strategy + fixtures |
| Q3 | Como r2r extrai SQL de produção para reuso em testes? Helper builder? Spy interception? OR duplicação? | techniques | `Grep "build_query\|sql_helper\|_construct_query\|build_sql" .claude/knowledge-base/references/r2r/py/core/providers/database/` | `Read .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` search-related methods + comparar com test_indices.py. Answer shape: code snippets + pattern verdict (helper / spy / duplicate) |
| Q4 | (EC-2 PIVOTED v1.1) Como r2r gerencia connection lifecycle em `core/providers/database/postgres.py` + `base.py`? Pool checkout pattern? Async context manager? Transação patterns que poderíamos adaptar para `SET SESSION` em borrowed clients pg.Pool? | techniques | `Grep "asyncpg.Connection\|acquire\|async with\|conn.transaction\|begin\(" .claude/knowledge-base/references/r2r/py/core/providers/database/` | `Read .claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py + base.py` connection lifecycle. Answer shape: connection lifecycle pattern code snippets + adaptation strategy para session-scoped settings em TS pg.Pool |
| Q5 | Como r2r emite pgvector index DDL? Migration tool nativamente suporta OR custom DDL? | tools | `Grep "CREATE INDEX.*hnsw\|CREATE INDEX.*vector\|alembic\|migration" .claude/knowledge-base/references/r2r/py/` — fallback (EC-4) se zero hits: `Grep "IndexMethod.hnsw\|index_method.*hnsw" .claude/knowledge-base/references/r2r/py/` | `Read .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` linhas 848+ para migration logic. Answer shape: code snippet + verdict: nativo vs custom DDL |
| Q6 | Quais deps de teste/postgres r2r usa que informam padrões R1.4.x.2? (asyncpg vs psycopg, pytest-postgresql, fixtures) | deps | `Grep "^import\|^from" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py` | `Read .claude/knowledge-base/references/r2r/py/pyproject.toml` (EC-5 path explícito v1.1 — r2r monorepo subpath py/, NÃO root). Answer shape: list de deps + version + role no test infra |
| Q7 | PostgreSQL docs autoritativas: `SET LOCAL` semantics fora de transação. Behavior documentado? Recommended pattern em conexões pooleadas? | prior_art | WebSearch "PostgreSQL SET LOCAL transaction semantics pooled connection" | `WebFetch www.postgresql.org/docs/current/sql-set.html + www.postgresql.org/docs/current/sql-start-transaction.html`. Answer shape: quote literal + reference URL + snapshot SHA |
| Q8 | pgvector docs autoritativas: HNSW row threshold para planner seleção. ANALYZE recommendation? `enable_seqscan` toggling pattern? | prior_art | WebSearch "pgvector HNSW enable_seqscan ANALYZE threshold" | `WebFetch github.com/pgvector/pgvector` (README + docs). Answer shape: quote literal + reference URL + snapshot SHA |

## Coverage Matrix

| Question | Corner | Method (Fase A — Grep/find) | Method (Fase B — Read/WebFetch) | Notes |
|---|---|---|---|---|
| Q1 (v1.1 pivoted) | tests | `Grep "hnsw\|<=>\|cosine\|IndexMethod" .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` | Read chunks.py linhas 840-900 (HNSW DDL emission); separate verify test_indices.py is stub | EC-1 absorbed |
| Q2 | tests | `Grep "ANALYZE\|fixture\|@pytest.fixture" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py` | Read conftest.py + relevant test files | — |
| Q3 | techniques | `Grep "build_query\|sql_helper\|_construct_query\|build_sql" .claude/knowledge-base/references/r2r/py/core/providers/database/` | Read chunks.py search-related methods | — |
| Q4 (v1.1 pivoted) | techniques | `Grep "asyncpg.Connection\|acquire\|async with\|conn.transaction\|begin\(" .claude/knowledge-base/references/r2r/py/core/providers/database/` | Read postgres.py + base.py connection lifecycle | EC-2 absorbed |
| Q5 | tools | `Grep "CREATE INDEX.*hnsw\|alembic" .claude/knowledge-base/references/r2r/py/`; **fallback se zero hits:** `Grep "IndexMethod.hnsw\|index_method.*hnsw" .claude/knowledge-base/references/r2r/py/` | Read migration files OR provider init OR chunks.py:848+ | EC-4 fallback absorbed |
| Q6 | deps | `Read .claude/knowledge-base/references/r2r/py/pyproject.toml` (path verificado v1.1 — r2r monorepo subpath py/, NÃO root) + `Grep "^import\|^from" .claude/knowledge-base/references/r2r/py/tests/integration/conftest.py` | n/a (file read sufficient) | EC-5 absorbed |
| Q7 | prior_art | WebSearch "PostgreSQL SET LOCAL transaction semantics pooled connection" | WebFetch postgresql.org/docs/current/sql-set.html + sql-start-transaction.html | Snapshot SHA write |
| Q8 | prior_art | WebSearch "pgvector HNSW enable_seqscan ANALYZE threshold" | WebFetch github.com/pgvector/pgvector README + raw.githubusercontent.com pgvector docs/ | Snapshot SHA write |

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

### Halt-loop checkpoints v1.1 (EC-4 + EC-5 absorbed)

- **Q5 fallback**: Se `Grep "CREATE INDEX.*hnsw"` retornar zero hits após Fase A inicial, NÃO marcar BLOCKED. Fallback IMMEDIATE: `Grep "IndexMethod.hnsw\|index_method.*hnsw"` (chunks.py:848 verificado). Apenas marcar BLOCKED se AMBOS retornarem zero.
- **Q6 path**: pyproject.toml location DEVE ser `r2r/py/pyproject.toml` (não root). Se primeiro Read falhar (path errado), corrigir antes de marcar BLOCKED. Não permitir retry desperdiçado em path errado.
- **D4 honesty checkpoint**: Após Q1 e Q4 completados, blueprint draft DEVE conter sentença explicit: "r2r não tem padrão de teste de HNSW pos-creation (test_indices.py stub; zero EXPLAIN)" — não inventar resposta.
- **D5 supavec activation**: Após Q7+Q8 completed, IF blueprint draft tem "tentative" OR "unclear" em qualquer recommendation de Q1/Q4, activate 15min supavec quick-scan como fallback. Se acima de 95% confident sem supavec, skip.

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
