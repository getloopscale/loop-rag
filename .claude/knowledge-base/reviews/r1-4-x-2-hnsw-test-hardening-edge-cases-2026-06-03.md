# Discover Edge Case Review — r1-4-x-2-hnsw-test-hardening

Data: 2026-06-03
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-4-x-2-hnsw-test-hardening-plan.md` v1.0
Research questions analisadas: 8
Edge cases encontrados: 7 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: r2r `test_indices.py` é STUB com todo código comentado — Q1 sem fonte local

- **Question afetada:** Q1 (tests corner — "r2r test_indices.py testa HNSW como? EXPLAIN parse?")
- **Família:** Reference path / Method
- **Cenário:** Verificação pré-write mostra que `r2r/py/tests/integration/test_indices.py` (linhas 1-40) contém APENAS fixtures + 1 função `test_create_and_get_index` 100% comentada. ZERO testes ativos para HNSW. Adicionalmente, `grep -rln "EXPLAIN" r2r/py/` retorna ZERO hits — r2r não tem padrão de EXPLAIN-based assertions em nenhum lugar.
- **Impacto:** Q1 vai retornar BLOCKED ("Fase A exhausted") em vez de produzir padrão reusável. Blueprint vai ter answer="r2r não tem este padrão" para a question central de tests. Recommendations section vai falhar em "1 proposta concreta per question" (DoD violado).
- **Fix sugerido:** Reescrever Q1 de "como r2r testa HNSW via EXPLAIN" para "**r2r `core/providers/database/chunks.py` builds HNSW queries — qual contract (signature/return type) extraído para reuso em testes?**". Foca em production-code review em vez de test pattern (que não existe).

### EC-2: r2r não usa `SET LOCAL` em lugar nenhum — Q4 sem fonte local

- **Question afetada:** Q4 (techniques — "r2r gerencia conexão para SET LOCAL? Tx wrap?")
- **Família:** Reference path / Method
- **Cenário:** `grep -rln "SET LOCAL\|SET enable_seqscan" r2r/py/` retorna ZERO hits. r2r usa asyncpg sem precisar de runtime `SET LOCAL` (assumption confirmed por leitura parcial de `chunks.py` — relies on default planner behavior).
- **Impacto:** Q4 vai retornar "r2r não usa este padrão" — informação útil (confirma que SET LOCAL é específico do nosso uso) MAS não fornece pattern reusável. Blueprint Recommendations para Q4 fica sem proposal de r2r; depende inteiramente de prior_art Q7.
- **Fix sugerido:** Reescrever Q4 de "r2r SET LOCAL pattern" para "**r2r connection management em `core/providers/database/postgres.py` + `base.py` — como acquires/releases connections, e isso suporta `SET SESSION` em borrowed clients?**". Pivot para a feature análoga (client checkout management) que r2r DOES tem.

### EC-3: Q1 + Q4 pivot acima inflate dependência do prior_art para 50%+ do blueprint — D3 ADR justifica mas D1 budget pode ser insuficiente

- **Question afetada:** Q7 + Q8 (prior_art) — secundariamente Q1 + Q4 pivots
- **Família:** Time-budget / Scope
- **Cenário:** Com Q1 e Q4 pivoted, blueprint vai depender heavily de prior_art (PostgreSQL docs + pgvector docs) para responder as 2 questions tests + techniques mais críticas. Mas D1 alocou apenas 1h para web (30min/question). Two pivots significa que Q7+Q8 precisam não só responder OS PROPRIOS topics mas TAMBÉM substituir o que r2r ia fornecer.
- **Impacto:** Q7+Q8 vão estourar budget OR ficar shallow (não recommend specific pattern). Blueprint quality cai.
- **Fix sugerido:** Bump D1 time budget de "web 1h" para "**web 2h**" (30min cada question × 4 cobertura efetivas). Total budget vira 4h (r2r 2h + web 2h). Acceptable porque scope ainda é pequeno.

## SHOULD TEST

### EC-4: Q5 grep pattern pode missar `IndexMethod.hnsw` enum-style emission

- **Question afetada:** Q5 (tools — "r2r emite pgvector index DDL via migration tool?")
- **Halt-loop checkpoint sugerido:** Antes de marcar Q5 BLOCKED se `Grep "CREATE INDEX.*hnsw" .claude/knowledge-base/references/r2r/py/` retornar zero hits, FAZER fallback grep para `"IndexMethod.hnsw\|index_method.*hnsw\|hnsw_index"` (verificado: chunks.py linha 848 usa `IndexMethod.hnsw` enum). Documentar no halt-loop checkpoint para evitar premature BLOCKED.

### EC-5: Q6 deps file location não é fixed — pyproject.toml está em `py/`, não root

- **Question afetada:** Q6 (deps)
- **Halt-loop checkpoint sugerido:** Plano cita `pyproject.toml` mas não declara path exato. Verificado: existe em `.claude/knowledge-base/references/r2r/py/pyproject.toml`. Adicionar nota explícita: "**Read `.claude/knowledge-base/references/r2r/py/pyproject.toml`** (not root pyproject.toml — r2r is monorepo with separate py/ and js/ subpackages)". Previne 1 retry desperdiçado em Fase A.

## DOCUMENT

### EC-6: r2r `test_indices.py` stubbing pode ser indicação que r2r DELIBERADAMENTE não testa HNSW (out-of-scope-pra-eles)

- **Risco aceito:** O fato que test_indices.py é stub + ZERO EXPLAIN no codebase pode significar que r2r CONSIDERA HNSW como "Postgres-level concern, não nosso" — deliberate scope decision deles. Discovery blueprint deve DOCUMENTAR esta interpretação como ADR — não tratar como "r2r tem bug semelhante ao nosso F-1". Honestidade extrema (Inquebrável Rule 3): se a referência não tem o padrão, dizer isso explicitamente vs. inventar padrão.

### EC-7: D2 dismissed supavec mas Supabase Edge Functions usam `SELECT explain` via SQL — small chance valuable

- **Risco aceito:** D2 do plan ADR rejected supavec dizendo "Supabase RPC, não pg.Pool direto". Verificado: `grep -rln "EXPLAIN\|SET LOCAL" supavec/` retorna zero hits — confirma D2 correto. PORÉM, Supabase Edge Functions ocasionalmente usam raw SQL via service role. Não vale 30min de investigação; mas SE o blueprint estiver close to insufficient para Q1/Q4, supavec pode ser quick consulta como fallback. Aceito como risco; não bloqueia, mas documentado.

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1 (tests) | 1 | 1 (EC-1) | 0 | 0 |
| Q2 (tests) | 0 | 0 | 0 | 0 |
| Q3 (techniques) | 0 | 0 | 0 | 0 |
| Q4 (techniques) | 1 | 1 (EC-2) | 0 | 0 |
| Q5 (tools) | 1 | 0 | 1 (EC-4) | 0 |
| Q6 (deps) | 1 | 0 | 1 (EC-5) | 0 |
| Q7 (prior_art) | 1 | 1 (EC-3) | 0 | 0 |
| Q8 (prior_art) | 0 | 0 | 0 | 0 |
| ADR D1 (budget) | EC-3 escalates | (already counted) | 0 | 0 |
| ADR D2 (supavec) | 1 | 0 | 0 | 1 (EC-7) |
| Cross-question | 1 | 0 | 0 | 1 (EC-6) |

**Veredicto: DISCOVERY PLAN PRECISA DE AJUSTE**

### Notas operacionais

- **3 MUST FIX** (EC-1, EC-2, EC-3) são related: r2r não tem os padrões que assumimos para Q1 + Q4, forçando dependência maior em prior_art (EC-3 = budget expansion).
- **Pivot recomendado para v1.1:**
  - Q1 → review production code (`chunks.py`) em vez de test code (que não existe)
  - Q4 → review connection management pattern (que r2r tem) em vez de SET LOCAL pattern (que r2r não tem)
  - D1 → bump web budget de 1h para 2h (total 4h)
- **2 SHOULD TEST** (EC-4, EC-5) viram halt-loop notes para guiar o /discover-execute sem mudar coverage matrix.
- **2 DOCUMENT** (EC-6, EC-7) viram ADRs D4 (honestidade sobre r2r não ter o padrão) e D5 (supavec fallback condicional).

Após user absorver os 3 MUST FIX + 2 SHOULD TEST inline + 2 DOCUMENT como ADRs, bump plan v1.0 → v1.1 e prosseguir para `/discover-plan-confidence r1-4-x-2-hnsw-test-hardening`.
