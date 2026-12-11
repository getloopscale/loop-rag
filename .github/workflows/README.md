# Workflows — looprag

| Workflow | O que pega |
|---|---|
| `actionlint` | workflow com YAML inválido — que **não falha, só não roda** |
| `pr` | pull request tier: build, lint, typecheck and unit tests of the affected packages (looprag-api in three shards), hygiene, gitleaks; one `PR gate` check |
| `ci` | lint, typecheck, unit and contract suites of every package (one job per package, looprag-api in three shards), dependency integrity, packaging smoke; runs only as the `gate` of `publish` |
| `integration` | pgvector real + `test:integration` |
| `security-sast` | semgrep (código) + gitleaks (segredo) |
| `publish` | build · assina · publica · implanta em dev; the image waits for `ci` |

## Ausência declarada: `eval`

O CM3 do `ROADMAP_CICD.md` prometia um `eval` **real** aqui — e com razão: ao
contrário do `loopmcp`, o `looprag` **é** produto de IA, com saída
probabilística, então um gate de avaliação não seria no-op.

**Ele não foi entregue.** Registrar isso é a regra que o próprio CM0 fixou:

> A barra deixa de ser "7 workflows" e passa a ser "os 7 **aplicáveis**, com toda
> omissão **declarada por escrito**".

Um workflow ausente e não declarado é pior que ausente: quem lê a lista supõe
cobertura que não existe. O `loopstore` honrou essa regra com três ausências
declaradas; este arquivo fecha a mesma lacuna aqui.

**O que falta, concretamente:** um conjunto de perguntas com respostas esperadas,
um limiar de qualidade acordado, e a decisão de rodar contra provider real (custo
por run) ou fixture gravada (barato, mas mede menos). Nenhuma dessas três coisas
foi decidida — e é por isso que o gate não existe, não por esquecimento.

**Gatilho:** antes de qualquer claim de qualidade de resposta do RAG, ou na
primeira mudança que toque a cadeia de recuperação/geração.
