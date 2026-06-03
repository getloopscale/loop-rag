# Discover Edge Case Review — r1-1-loaders

Data: 2026-06-02
Discovery plan analisado: `.claude/knowledge-base/discoveries/plans/r1-1-loaders-plan.md`
Research questions analisadas: 9 (Q1-Q9)
Edge cases encontrados: 5 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 1)

---

## MUST FIX

### EC-1: Q1 ignora `tests/unit/document/` onde tests parser-adjacentes realmente vivem

- **Question afetada:** Q1
- **Família:** Reference path / Method
- **Cenário:** durante `/discover-execute` Q1, executor faz `grep -rn "parser\|ingest\|fixture" .claude/knowledge-base/references/r2r/py/tests/integration/test_documents.py`. Verificação: grep `parser`/`Parser` em todos arquivos de `tests/integration/` retorna ZERO hits. Mas `tests/unit/document/` (que o plano não cita) contém `test_documents.py`, `test_chunks.py`, `test_document_processing.py` — material parser-adjacente direto. Q1 atual produz Fase A vazia → BLOCKED "Fase A exhausted", e o corner Tests do blueprint fica vazio.
- **Impacto:** corner Integration tests sem evidência local; gate `loaded_chunks_count >= 1` no R1.1 não tem padrão de fixture demonstrado a partir das references; blueprint cai para SHIPPABLE_WITH_CAVEATS no melhor caso por escassez de citação em Corner 1.
- **Fix sugerido:** ampliar o "Reference project(s)" e "Fase A" de Q1 para incluir `.claude/knowledge-base/references/r2r/py/tests/unit/document/` (3 arquivos: `test_documents.py`, `test_chunks.py`, `test_document_processing.py`) E mencionar explicitamente que `test_document_processing.py` está com `pytestmark = pytest.mark.skip(...)` — executor deve derivar fixture pattern dos outros 2 arquivos + `tests/integration/test_documents.py` como cross-reference.

### EC-2: Q5 subestima quantidade de impls (`pdf_parser.py` tem 4 classes PDF, não 1)

- **Question afetada:** Q5
- **Família:** Method / Interpretation
- **Cenário:** Q5 declara "ler cada uma das 4 impls (`pdf_parser.py`, `md_parser.py`, `html_parser.py`, `text_parser.py`)" assumindo 1 parser por formato = 4 total. Verificação em `pdf_parser.py`: 4 classes herdam `AsyncParser[str | bytes]` — `OCRPDFParser`, `VLMPDFParser`, `BasicPDFParser`, `PDFParserUnstructured`. Total real de impls ≥ 7 (4 PDF + 1 MD + 1 HTML + 1 TXT). Executor pode ler apenas 1 dos 4 PDFs e perder variações de DI shape (OCR/VLM precisam de `ocr_provider`/`llm_provider`; Basic precisa só de config).
- **Impacto:** contrato da ABC `AsyncParser[T]` documentado de forma incompleta — perde-se a observação de que o mesmo formato pode ter 2-4 impls com perfis de DI diferentes (informação central para a decisão "interface única vs MVP direto" do blueprint).
- **Fix sugerido:** trocar Q5 Fase A para `grep -rn "class.*AsyncParser\[" .claude/knowledge-base/references/r2r/py/core/parsers/` (enumerar TODAS as subclasses sem pré-contar) e Fase B para "ler cada subclasse encontrada, capturando o construtor (DI) e o método `ingest`".

---

## SHOULD TEST

### EC-3: r2r pode não ter teste de parser isolado (testes podem mockar parsers e exercitar só o orquestrador)

- **Question afetada:** Q1
- **Halt-loop checkpoint sugerido:** após Fase A+B de Q1 (com escopo expandido por EC-1), se nenhum teste exercita um parser concreto sem mock (i.e., todo `parser.ingest()` está atrás de `AsyncMock`/`MagicMock`), executor MUST registrar essa observação explicitamente na seção Tests do blueprint como "r2r tests at orchestration layer; parsers mocked. Direct parser fixture pattern derived from web research (Q7/Q8/Q9 candidate libs' own test patterns) instead of refs locais." NÃO marcar BLOCKED — essa observação é própria conclusão útil (Inquebrável Rule 3: ausência de evidência É evidência).

### EC-4: Q5 deve reportar contagem real de subclasses encontradas (não fingir match com expectativa 4)

- **Question afetada:** Q5
- **Halt-loop checkpoint sugerido:** após Q5 Fase A (com método corrigido por EC-2), executor MUST registrar `enumerated_async_parser_subclasses_count` no blueprint (valor esperado ≥ 7; se menor, investigar se grep variant é necessária OU se parsers são definidos via outra forma — e.g., decorator-based). Bloquear `<promise>BLUEPRINT_COMPLETE</promise>` se Q5 reportar < 4 subclasses sem explicação.

---

## DOCUMENT

### EC-5: `npmjs.com` ausente do allowlist seed — primeira iteração prior_art exigirá adição

- **Risco aceito:** ADR-style. Verificação em `.claude/rules/discover-web-allowlist.txt`: seed inclui `arxiv.org`, `github.com`, `raw.githubusercontent.com`, `api.github.com`, `pypi.org`, `pkg.go.dev`, etc. — domínios específicos do Theo Database (k8s/Postgres). `npmjs.com` (citado explicitamente em Q7's "Reference project(s)") NÃO está presente. D4 do plano (`Web allowlist additions deferred to executor`) já prescreve adição JIT com inline rationale, então o procedimento está correto. Por que documentar mesmo assim: aviso prévio reduz fricção — executor sabe que a primeira tentativa de fetch a `https://www.npmjs.com/package/{lib}` em Q7 vai parar o halt-loop até o domínio ser adicionado. Sem este aviso, parece bug; com este aviso, é um passo procedural conhecido. Recomendação: documentar como nota inline no D4 ou criar D6 "Allowlist additions previsíveis": `npmjs.com` (Q7/Q8/Q9), possivelmente `developer.mozilla.org` (Q8 para refs de encoding), possivelmente `nodejs.org` (Q6 se citar Buffer/Stream APIs). Não pré-aprovar; apenas listar.

---

## Resumo

| Question | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------------|----------|-------------|----------|
| Q1       | 2                 | 1 (EC-1) | 1 (EC-3)    | 0        |
| Q2       | 0                 | 0        | 0           | 0        |
| Q3       | 0                 | 0        | 0           | 0        |
| Q4       | 0                 | 0        | 0           | 0        |
| Q5       | 2                 | 1 (EC-2) | 1 (EC-4)    | 0        |
| Q6       | 0                 | 0        | 0           | 0        |
| Q7       | 1                 | 0        | 0           | 1 (EC-5) |
| Q8       | 0 (coberto por EC-5) | 0     | 0           | 0        |
| Q9       | 0 (coberto por EC-5) | 0     | 0           | 0        |

**Veredicto:** DISCOVERY PLAN PRECISA DE AJUSTE

Justificativa: 2 MUST FIX em Q1 e Q5 — ambos são gaps de método (path scoping de Q1 não cobre `tests/unit/document/`; enumeração de subclasses de Q5 subestima a realidade do r2r). Edição esperada: bump v1.0 → v1.1 reescrevendo a coluna Fase A/B/Reference de Q1 e Q5, e adicionar D6 absorvendo EC-5 como nota de allowlist previsível. SHOULD TEST (EC-3, EC-4) podem ser refletidos em duas linhas adicionais na tabela `## Halt-loop Checkpoints` sem reescrever questões. Após esses ajustes, plano fica pronto para `/discover-plan-confidence` → `/discover-execute`.
