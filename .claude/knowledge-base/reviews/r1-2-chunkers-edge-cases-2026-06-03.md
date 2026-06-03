# Discover Edge Case Review — r1-2-chunkers

Data: 2026-06-03
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-2-chunkers-plan.md` v1.0
Research questions analisadas: 8 (Q1-Q8)
Edge cases encontrados: 6 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

### EC-1: Q1 ataca arquivos que NÃO testam TextSplitter — Fase A vai voltar 0 hotspots
- **Question afetada:** Q1 (Coverage corner: tests)
- **Família:** Reference path / Method
- **Cenário:** Plano declara que Q1 fará `grep -rn "TextSplitter|RecursiveCharacterTextSplitter|chunk_size|chunk_overlap"` em `r2r/py/tests/unit/document/test_chunks.py` + `r2r/py/tests/integration/test_chunks.py`. Validação local confirmou que **r2r NÃO tem testes para TextSplitter em todo `tests/`**: `grep -rln "TextSplitter\|RecursiveCharacterTextSplitter\|MarkdownHeaderTextSplitter" .claude/knowledge-base/references/r2r/py/tests/` retorna VAZIO. Os `test_chunks.py` testam o módulo Chunk DB-level (storage, retrieval), não splitters. r2r aparentemente forkou as classes de langchain SEM trazer os testes (Q5 nota attribution disso).
- **Impacto:** Q1 Fase A esgota com 0 hotspots → Q1 marca BLOCKED → Coverage Corner `tests` fica vazio → `/discover-confidence` registra `empty_corner_tests` → veredict capped at 49 (INVALID). Blueprint perde o input principal pro plano de R1.2 sobre fixture pattern e assertion shape.
- **Fix sugerido:** Reescrever Q1 como "Como o ECOSSISTEMA testa text splitters?" com 3 fontes paralelas em Fase A: (a) grep amplo `grep -rln "TextSplitter\|split_text" .claude/knowledge-base/references/r2r/` para confirmar ausência; (b) `find .claude/knowledge-base/references/supavec -path "*eval*" -o -path "*test*" -name "*.ts"` para checar se supavec testa splitters; (c) fallback web — README de chonkie-ts/llamaindex-ts (Q7 candidates) mostra padrão TS de teste de splitter. Observação BLOCKED em (a) é a evidência — não FAIL.

### EC-2: Q5 line range cobre o algoritmo errado — RecursiveCharacterTextSplitter está em linha 1219, não 421-619
- **Question afetada:** Q5 (Coverage corner: techniques)
- **Família:** Reference path / Interpretation
- **Cenário:** Q5 header pergunta "Qual o algoritmo step-by-step do `r2r RecursiveCharacterTextSplitter` (**linha 421-619** de `text.py`)". Q5 Fase B diz "Read end-to-end das 5 classes target" no range "linhas ~290-620". Realidade verificada via `grep -n "^class " text.py`:
  - `SplitterDocument` linha 290 ✓
  - `TextSplitter` ABC linha 421 ✓
  - `CharacterTextSplitter` linha 620 ✓
  - **`RecursiveCharacterTextSplitter` linha 1219** ✗ (fora do range Q5)
  - `MarkdownHeaderTextSplitter` linha 664 (target de Q6)
  - `TokenTextSplitter` linha 1069
- **Impacto:** Executor lê 290-620 cobrindo TextSplitter ABC + CharacterTextSplitter, encontra que NÃO há recursão ali, e ou (a) responde Q5 erroneamente sobre CharacterTextSplitter pensando ser Recursive, ou (b) força workaround mid-iteração. Q5 entrega resposta degradada.
- **Fix sugerido:** Corrigir Q5 — substituir range "~290-620" por enumeração de class+range explícita: `SplitterDocument 290-314, TextSplitter ABC 421-619, CharacterTextSplitter 620-648, TokenTextSplitter 1069-1116, RecursiveCharacterTextSplitter 1219-1764`. Remover citação `linha 421-619` do header (errada).

### EC-3: Q6 line range off-by-9 (cobre ElementType TypedDict que não é alvo)
- **Question afetada:** Q6 (Coverage corner: techniques)
- **Família:** Reference path
- **Cenário:** Q6 declara range "linhas 664-876" para `MarkdownHeaderTextSplitter`. Realidade: `MarkdownHeaderTextSplitter` linhas 664-867; `ElementType` TypedDict linha 868; `HTMLHeaderTextSplitter` linha 877. As linhas 868-876 são `ElementType` (TypedDict da HTML splitter, não MarkdownHeader).
- **Impacto:** Executor lê 9 linhas extras pertinentes a outro splitter, perde foco. Risco baixo de respondê-las equivocadamente, mas viola a invariante "every cited range is exact" do golden rule.
- **Fix sugerido:** Substituir "linhas 664-876" por "linhas 664-867". `HTMLHeaderTextSplitter` (877-1038) está fora de Q6 scope.

## SHOULD TEST

### EC-4: supavec controllers ~2x maiores do que D1 estimou
- **Question afetada:** Q3 (deps) + leitura support Q7
- **Halt-loop checkpoint sugerido:** Adicionar checkpoint: "Per Q3, se a leitura dos 4 supavec controllers (upload-file, upload-text, overwrite-text, resync-file) excede 60min, marca read of overwrite-text + resync-file BLOCKED 'budget exhausted — canonical upload-file/upload-text suficiente' e segue". D1 declara ~500 linhas total; medido 1071 linhas (upload-file 259, upload-text 224, overwrite-text 258, resync-file 330). Ler 1071 linhas + skim deps via package.json é viável em 1h, mas margem apertada — checkpoint protege contra orçamento estourar.

### EC-5: r2r test dirs não têm fixtures.py / .md / .txt — Q4 precisa de critério de "achou nada"
- **Question afetada:** Q4 (Coverage corner: tools)
- **Halt-loop checkpoint sugerido:** Adicionar checkpoint Q4: "Se `find .claude/knowledge-base/references/r2r/py/tests \( -name 'fixtures.py' -o -name '*.md' -o -name '*.txt' \)` retorna VAZIO, registrar observação 'r2r usa fixtures inline-as-strings dentro de test_*.py' e responder Q4 com essa evidência. NÃO marca BLOCKED — a ausência É a resposta". Validação local: existem 3 `conftest.py` (`tests/unit/conftest.py`, `tests/integration/conftest.py`, `tests/unit/retrieval/conftest.py`) e zero fixture files separados. Q4 corre risco de marcar BLOCKED quando deveria capitalizar o vazio como evidência direta.

## DOCUMENT

### EC-6: text.py tem 2000 linhas (D1 estimou "1200+") — orçamento r2r 3h aceitável mas apertado
- **Risco aceito:** D1 declara budget r2r=3h baseado em "arquivo único de 1200+ linhas". Realidade: 2000 linhas. Para 5 classes target (TextSplitter ABC + Character + Token + MarkdownHeader + Recursive) ≈ 150-200 LoC/classe + 100 LoC overhead grep navigation = ~1000 LoC reading + ~30-40min navigation. Ainda viável em 3h. Não justifica reescrever D1 — D1's per-question stop condition ("Fase A exhausted após 3 retries → BLOCKED") + per-project budget guard atuam como rede.

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1 (tests) | 1 | 1 (EC-1) | 0 | 0 |
| Q2 (deps) | 0 | 0 | 0 | 0 |
| Q3 (deps) | 1 | 0 | 1 (EC-4) | 0 |
| Q4 (tools) | 1 | 0 | 1 (EC-5) | 0 |
| Q5 (techniques) | 1 | 1 (EC-2) | 0 | 0 |
| Q6 (techniques) | 1 | 1 (EC-3) | 0 | 0 |
| Q7 (prior_art) | 0 | 0 | 0 | 0 |
| Q8 (prior_art) | 0 | 0 | 0 | 0 |
| D1 (cross-cutting) | 1 | 0 | 0 | 1 (EC-6) |

**Veredicto:** DISCOVERY PLAN PRECISA DE AJUSTE

## Notas operacionais

- **Allowlist Q7/Q8 OK:** `www.npmjs.com`, `registry.npmjs.org`, `github.com`, `raw.githubusercontent.com`, `api.github.com` já presentes; D4 confirmado (zero adições JIT esperadas).
- **r2r `pyproject.toml`:** `tiktoken >=0.8.0,<0.9.0` confirmado (linha 24) — anchor sólido para Q2/Q8.
- **supavec `package.json`:** `"langchain": "0.3.8"` (exact pin, não `^0.3.8`) — detalhe que blueprint deve registrar mas não muda plano.
- **D6 cross-reference:** `src/loaders/types.ts` (R1.1) + `src/core/chunk/chunk.ts` (R0.1) existem e estão disponíveis para citação read-only no blueprint.

Após absorver os 3 MUST FIX, bump do plano para v1.1 e seguir para `/discover-plan-confidence r1-2-chunkers`.
