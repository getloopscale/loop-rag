# Edge Case Review — v9-m10-eval-harness-measurable

Date: 2026-07-29
Plan analyzed: `.claude/knowledge-base/plans/v9-m10-eval-harness-measurable-plan.md`
Tasks analyzed: 8 (T1.1, T1.2, T1.3, T2.1, T3.1, T3.2, T4.1, T4.2)
Cases found: 9 (EDGE: 4, NEGATIVE: 5 | MUST FIX: 4, SHOULD TEST: 4, DOCUMENT: 1)

Todo achado abaixo foi **medido** no código, não inferido do texto do plano.

## MUST FIX

### EC-1: Estender a interface `Grader` quebra ~12 arquivos, não só o `stub-grader`

- **Affected task:** T2.1
- **Kind:** NEGATIVE (falha de compilação)
- **Family:** Integration / Contract
- **Scenario:** o plano acrescenta `gradeAnswerRelevance` e `gradeCorrectness` ao `interface
  Grader`. Em TypeScript, **acrescentar método obrigatório a uma interface é breaking change para
  todo implementador**. Medido: 12 arquivos referenciam `gradeGroundedness`, e pelo menos três
  definem implementações **inline** — `answer.test.ts` tem 16 ocorrências, com objetos literais
  como `grader: { gradeGroundedness: (...a: never[]) => Promise<boolean> }`
  (`packages/core/src/domain/pipeline/answer.test.ts`).
- **Impact:** o `typecheck` quebra em cascata em ~7 arquivos de teste que não têm nada a ver com o
  M10. O risco R3 do plano previu o problema mas prescreveu a mitigação errada: atualizar
  `stub-grader.ts` não salva os literais inline.
- **Suggested fix:** declarar os dois métodos novos como **opcionais** no contrato
  (`gradeAnswerRelevance?: ...`) e o evaluator tratar ausência como "métrica não medida"
  (`null`) — o mesmo caminho que ele já usa para `faithfulness` quando não há Grader
  (`evaluator.ts:57`). Zero implementador existente quebra.

### EC-2: O teste offline de T1.3 não tem retriever — todos os que existem falam SQL

- **Affected task:** T1.3
- **Kind:** NEGATIVE (a task não é executável como escrita)
- **Family:** Integration
- **Scenario:** T1.3 promete rodar "sem `LOOPKNOWLEDGE_PG_URI` e sem chave", mas os três retrievers do
  repositório (`vector-retriever.ts`, `keyword-retriever.ts`, `hybrid-retriever.ts`) constroem SQL
  e exigem um pool. Não existe retriever em memória.
- **Impact:** a task é impossível como escrita, e a descoberta só apareceria no meio do
  `/implement` — exatamente o retrabalho que o milestone quer evitar.
- **Suggested fix:** o teste define um fake local — o port é de **uma linha**
  (`retrieve(params): Promise<ScoredChunk[]>`, `packages/core/src/domain/retrievers/types.ts:31`),
  então um fake que ordena por substring resolve. Declarar isso em "Files to edit" da T1.3.

### EC-3: `ingestCorpus` idempotente é afirmado sem mecanismo — e o banco é compartilhado entre lanes

- **Affected task:** T1.2
- **Kind:** EDGE (rodar duas vezes) + NEGATIVE (colisão entre lanes)
- **Family:** State
- **Scenario:** o AC diz "idempotente (rodar duas vezes não duplica)", mas o plano não diz **por
  quê**. Se o `docId` for gerado na ingestão, a segunda execução duplica. Pior: o commit
  `db4adcd3` desta mesma semana corrigiu lanes de integração que se destruíam por compartilhar o
  mesmo Postgres — o eval passa a ser um terceiro escritor nas mesmas tabelas.
- **Impact:** baseline calculado sobre corpus duplicado dá `recall@k` inflado — um número errado
  que **parece** certo, o pior modo de falha para um harness. E pode reintroduzir a interferência
  entre lanes que já custou uma correção.
- **Suggested fix:** o `document_id` ingerido é **derivado deterministicamente do id do corpus**
  (ex.: `eval:{datasetId}:{corpusId}`), com `ON CONFLICT DO NOTHING`; e a ingestão acontece numa
  `collection` própria com id fixo, isolando o eval das outras lanes.

### EC-4: `gradeCorrectness` — o plano não diz se devolve número ou booleano

- **Affected task:** T2.1
- **Kind:** NEGATIVE (contrato ambíguo)
- **Family:** Format
- **Scenario:** o DoD fala em "correctness 1–5, corte ≥ 4". O contrato pode devolver o inteiro (e
  quem chama aplica o corte) ou já o booleano. Os dois métodos existentes devolvem `boolean`.
- **Impact:** decidido no meio do `/implement`, e mudar depois quebra o formato do baseline —
  retrabalho garantido em T3.2.
- **Suggested fix:** devolver **o número** (`Promise<number>`) e deixar o corte no evaluator. A
  métrica agregada precisa da média das notas, não da fração de aprovados; com booleano essa
  informação se perde na origem e não volta.

## SHOULD TEST

### EC-5: Baseline compara casos que já não existem no dataset

- **Affected task:** T3.2
- **Kind:** EDGE
- **Suggested test:** `test_compare_ignora_caso_ausente_no_dataset_atual` — dado um baseline com
  `caseId` que sumiu, a comparação reporta o caso como *removido* e **não** o conta como
  regressão. Sem isso, remover uma pergunta ruim do golden set aparece como queda de qualidade.

### EC-6: Query cujo qrel está vazio precisa contar como acerto de "no-hit", não como erro

- **Affected task:** T1.1, T3.1
- **Kind:** EDGE
- **Suggested test:** `test_query_sem_gold_conta_em_no_hit_e_nao_em_errored` — o caso negativo
  (D5 do blueprint) é um resultado **esperado**, não uma falha; misturá-lo com `errored` corrompe
  as duas contagens.

### EC-7: Dataset com zero queries

- **Affected task:** T3.1
- **Kind:** EDGE
- **Suggested test:** `test_runner_com_dataset_vazio_falha_claro` — asserta erro tipado, não um
  relatório com `recall@k = 0` que passaria por "medição ruim" em vez de "não mediu nada". É a
  mesma classe de defeito da #183: silêncio indistinguível de sucesso.

### EC-8: Corpus com documento de texto vazio

- **Affected task:** T1.2
- **Kind:** EDGE
- **Suggested test:** `test_ingest_rejeita_doc_com_texto_vazio` — o embedder produz vetor
  degenerado para string vazia, e o documento passa a "casar" com tudo, envenenando o `recall@k`.

## DOCUMENT

### EC-9: O gate de PR do T4.1 pode precisar de pgvector — e isso não é "sem custo"

- **Kind:** EDGE
- **Accepted risk:** o plano chama o tier de PR de "determinístico, sem chave", o que é verdade
  quanto a LLM. Mas se o comando do PR exercitar recuperação real, ele precisa de um service
  container de Postgres — não é gratuito nem instantâneo. Aceito conscientemente **desde que** o
  job de PR rode apenas o tier que não toca banco (métricas puras + teste offline da T1.3, que
  após o EC-2 usa fake). O tier que precisa de pgvector fica junto do de juiz, no schedule. Isto
  precisa ficar **explícito** no T4.1, senão alguém liga o `eval:live` no PR e descobre o custo
  em produção.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 | 0 |
| T1.2 | 2 | 1 | 1 | 1 | 0 |
| T1.3 | 0 | 1 | 1 | 0 | 0 |
| T2.1 | 0 | 2 | 2 | 0 | 0 |
| T3.1 | 2 | 0 | 0 | 2 | 0 |
| T3.2 | 1 | 0 | 0 | 1 | 0 |
| T4.1 | 1 | 0 | 0 | 0 | 1 |
| T4.2 | 0 | 0 | 0 | 0 | 0 |

**Coverage check:** toda task com fronteira de entrada recebeu ao menos uma lente EDGE e uma
NEGATIVE. T4.2 é edição de texto de roadmap — nenhuma das duas lentes se aplica, e isso está
declarado em vez de omitido.

**Verdict:** PLAN NEEDS ADJUSTMENT

Os quatro MUST FIX têm a mesma origem: **o plano descreveu a intenção e não o contrato**. EC-1 e
EC-4 são ambiguidades de assinatura que só apareceriam ao compilar; EC-2 é uma task não-executável
como escrita; EC-3 afirma uma propriedade (idempotência) sem o mecanismo que a produz. Nenhum dos
quatro exige mudar o escopo — todos cabem em uma linha de contrato ou uma linha de "Files to edit".
