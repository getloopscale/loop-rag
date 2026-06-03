# Discover Edge Case Review — r1-4-retrievers

Data: 2026-06-03
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-4-retrievers-plan.md` v1.0
Research questions analisadas: 8 (Q1-Q8 across 5 coverage corners)
Edge cases encontrados: 10 (MUST FIX: 4, SHOULD TEST: 3, DOCUMENT: 3)

## MUST FIX

### EC-1: Q3 — `CREATE EXTENSION vector` lives in `database/postgres.py`, NOT in `docker/compose.yaml`

- **Question afetada:** Q3 (tools)
- **Família:** Reference path / Method
- **Cenário:** Plan Q3 searches `docker/compose.yaml` + `docs/cookbooks/local.md` for "extension-init mechanism". Empirical probe confirms `grep -n "CREATE EXTENSION" docker/compose.yaml` returns 0 matches; the SQL `CREATE EXTENSION IF NOT EXISTS vector` actually lives at `.claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py:214` (alongside `uuid-ossp`, `pg_trgm`, `fuzzystrmatch`). The halt-loop reading only compose.yaml + local.md will conclude (incorrectly) that r2r relies on the pgvector image's built-in extension OR mark Q3 BLOCKED.
- **Impacto:** Blueprint Q3 answer will be partial OR fabricated (claim "image auto-installs" without evidence). Downstream R1.4 to-plan will lack the canonical pattern for `CREATE EXTENSION` placement (image preinstalled vs runtime ensure).
- **Fix sugerido:** Add `.claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py` to Q3's Fase A list with explicit Grep `CREATE EXTENSION` AND add `.claude/knowledge-base/references/r2r/py/migrations/` (alembic) as fallback. Expand answer shape to "image tag + extension-init location (image preinstall vs runtime ensure vs migration) + idempotency mechanism".

### EC-2: Q5 — `shared/api/models/retrieval/` is a directory with only 2 files; plan should enumerate them

- **Question afetada:** Q5 (techniques)
- **Família:** Reference path / Method
- **Cenário:** Plan Q5 lists `.../py/shared/api/models/retrieval` as a Fase A target with vague "Grep across `shared/api/models/retrieval/`". Empirical probe confirms the dir contains exactly `__init__.py` + `responses.py` (no `requests.py` or `search.py`). The halt-loop may waste a query variant exploring an empty-looking dir before realising the answer is in `responses.py` (likely Pydantic models surfacing the distance metric default).
- **Impacto:** Wasted Fase A retries (counts against 3-retry stop condition); risk of marking Q5 BLOCKED prematurely.
- **Fix sugerido:** Replace `shared/api/models/retrieval/` with explicit `.../py/shared/api/models/retrieval/responses.py` in Q5's Fase A list. Adjust Grep to that file.

### EC-3: Q1 — ast-grep `async def test_$NAME` pattern returns 0 matches; r2r tests use sync `def test_`

- **Question afetada:** Q1 (tests)
- **Família:** Method
- **Cenário:** Plan Q1's Fase A: `ast-grep run -p 'async def test_$NAME($$$): $$$' --lang python ...`. Empirical probe confirms r2r `test_retrieval.py` uses synchronous `def test_search_basic_mode(client: R2RClient)`, `def test_search_advanced_mode_with_filters`, etc. — NOT `async def`. Fase A returns 0; first query-variant retry will be wasted.
- **Impacto:** Counts against the 3-retry stop condition (33% budget already consumed before useful work). Risk of premature BLOCKED.
- **Fix sugerido:** Change Q1 Fase A pattern to `def test_$NAME($$$): $$$` (sync) OR run BOTH `def test_` and `async def test_` in parallel as alternative variants OR fall back to `Grep -n "^def test_\|^async def test_" .../test_retrieval.py`.

### EC-4: D1 time budget arithmetic — r2r has 6 questions (Q1-Q6) in 2h, not 4 as stated

- **Question afetada:** All r2r-targeted questions (Q1-Q6) — but symptom is in ADR D1
- **Família:** Scope (time budget mismatch)
- **Cenário:** Plan D1 declares "r2r: 2h (4 questions)" but Q1, Q2, Q3, Q4, Q5, Q6 are ALL r2r-targeted = 6 questions. supavec gets 1h for 1 question (Q7); prior_art gets 1h for 1 question (Q8). The arithmetic distributes ~20min/question for r2r vs ~60min/question elsewhere — and the D1 text says 4, not 6. Halt-loop reading D1 will mis-allocate time.
- **Impacto:** Either r2r runs out of budget after 4 questions (Q5, Q6 BLOCKED for "budget exhausted") OR halt-loop ignores D1 because it visibly contradicts the question list — both bad.
- **Fix sugerido:** Bump D1 to "r2r 3h (6 questions @ ~30min each); supavec 0.5h (1 question); prior_art 1h (1 question Q8 with web fetches). Total 4.5h." OR collapse Q4+Q5 into a single "retrieval SQL shape" question (4 r2r questions, 2h). Recommendation: bump budget (D2 already justifies why r2r is the deepest project).

## SHOULD TEST

### EC-5: Q8 — Rule 9 candidate libraries not enumerated upfront; halt-loop may pick arbitrarily

- **Question afetada:** Q8 (prior_art)
- **Halt-loop checkpoint sugerido:** Before running WebSearch, the halt-loop MUST resolve a CANDIDATE LIST of exactly 3 libraries to evaluate. Add explicit candidates to the Q8 row: (a) `@langchain/community` SupabaseVectorStore; (b) `pgvector` npm package; (c) `drizzle-orm` pgvector extension helpers — plus declare "raw `pg ^8.13.0` + custom SQL" as the BASELINE anchor (not a candidate; this is what LoopScaleRag already uses). The plan ought to state: "Each candidate gets ADOPT/REJECT/DEFER verdict relative to the BASELINE — never against another candidate."

### EC-6: Q2 — broaden Grep to also include lock files (`uv.lock`, `poetry.lock`) when present

- **Question afetada:** Q2 (deps)
- **Halt-loop checkpoint sugerido:** After Q2 Fase A Grep on `pyproject.toml`, the halt-loop SHOULD also check for `.claude/knowledge-base/references/r2r/py/uv.lock` OR `.claude/knowledge-base/references/r2r/py/poetry.lock` and Grep them for `asyncpg|psycopg|pgvector` to capture exact resolved versions (not just declared ranges). Add as Q2 fallback method.

### EC-7: Q6 — broader Grep for canonical Retriever interface across `core/` (not just `database/base.py`)

- **Question afetada:** Q6 (techniques)
- **Halt-loop checkpoint sugerido:** Add Q6 Fase A safety net: if `database/base.py` doesn't expose a `class.*Retriever|class.*Search` declaration, run `Grep -rn "class.*Retriev\|class.*Search\b\|ABC\|Protocol" .claude/knowledge-base/references/r2r/py/core/` to locate the actual retrieval boundary. Python's duck-typing means "interface" may not live where it textually seems to.

## DOCUMENT

### EC-8: Q1 — Fase A overcount risk (helpers, fixtures, parametrize) is acceptable noise

- **Risco aceito:** `def test_$NAME` pattern (after EC-3 fix) will match BOTH real tests and helper functions named `test_*`. Pytest fixtures + parametrize wrappers may inflate the count. Fase B filters via Read context anyway, so overcount is cheap. Accepted per KISS — adding a refined pattern would burn budget on edge handling.

### EC-9: Q4 + Q5 + Q6 read overlapping files (especially `chunks.py`); accepted redundancy

- **Risco aceito:** All three techniques questions touch `.../py/core/providers/database/chunks.py`. The halt-loop will Read the same file ~3 times across different lenses (filter logic, distance metric, interface boundary). Read is cheap (no API cost; just LLM context); cache via memory works implicitly. Not worth adding a "shared file pre-load" optimization (YAGNI).

### EC-10: Q4 + Q6 may have inherently ambiguous answers; blueprint must surface ambiguity

- **Risco aceito:** Pre-filter vs post-filter (Q4) can be BOTH (e.g., r2r may combine HNSW + WHERE in a single SQL while emulating "post-filter" semantics via SQL ordering). Retriever interface (Q6) in Python is often duck-typed without explicit ABC. Blueprint synthesis MUST acknowledge ambiguity when present (e.g., "r2r combines pre+post filter conditionally based on filter selectivity"). Accepted as Inquebrável Rule 3 (honest interpretation) instead of forcing a binary answer.

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1 (tests) | 2 | 1 (EC-3) | 0 | 1 (EC-8) |
| Q2 (deps) | 1 | 0 | 1 (EC-6) | 0 |
| Q3 (tools) | 1 | 1 (EC-1) | 0 | 0 |
| Q4 (techniques) | 1 | 0 | 0 | 1 (EC-10 shared) |
| Q5 (techniques) | 1 | 1 (EC-2) | 0 | 0 |
| Q6 (techniques) | 2 | 0 | 1 (EC-7) | 1 (EC-10 shared) |
| Q7 (prior_art) | 0 | 0 | 0 | 0 |
| Q8 (prior_art) | 1 | 0 | 1 (EC-5) | 0 |
| ADR D1 (cross-cutting) | 1 | 1 (EC-4) | 0 | 0 |
| Cross-cutting (overlap) | 1 | 0 | 0 | 1 (EC-9) |

**Veredicto:** DISCOVERY PLAN PRECISA DE AJUSTE

### Notas operacionais

- **EC-1 + EC-2 + EC-3 são empirical-probe MUST FIX** — I directly verified them via `grep` / `ls` before writing the report; not speculation.
- **EC-4 (time budget arithmetic)** is purely a copy-edit fix in ADR D1; the question list is correct, only the budget summary is off.
- **EC-5 (Rule 9 candidate enumeration)** is the highest-leverage fix for blueprint quality — pre-declaring candidates prevents halt-loop drift and gives `/discover-execute` a deterministic web budget.
- **EC-6 + EC-7 (lock-file + broader Retriever Grep)** are safety nets that activate only when primary method fails; no extra budget burned if primary works.
- **EC-8 + EC-9 + EC-10** are honest-acceptance items — they will appear as blueprint Honesty footnotes, NOT as defects.

Após absorver os 4 MUST FIX (EC-1, EC-2, EC-3, EC-4) + 3 SHOULD TEST (EC-5, EC-6, EC-7) no plan v1.0 → v1.1, prosseguir para `/discover-plan-confidence r1-4-retrievers` antes de `/discover-execute`.
