# Discover Edge Case Review — dogfood-run-skill

Date: 2026-06-05
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/dogfood-run-skill-plan.md
Research questions analyzed: 8
Edge cases found: 7 (MUST FIX: 3, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: Q5 premissa falsa — `.claude/skills/code-quality/SKILL.md` NÃO contém "auto-discovery patterns"

- **Affected question:** Q5
- **Family:** Citation / Method
- **Scenario:** Durante `/discover-execute`, o agente Read em `.claude/skills/code-quality/SKILL.md` procurando padrões de glob/discover/scan/auto-discover. Validação determinística (grep -niE 'glob|discover|scan|auto.*discover|find.*scenario') retornou apenas 3 hits irrelevantes (linha 6 = allowed-tools, linha 68 = REFUSE error, linha 161 = "NEVER scan references/"). Nenhuma menção a auto-discovery de payload/scenarios.
- **Impact:** Q5 vai produzir uma seção de blueprint que ou (a) inventa uma referência inexistente ("conforme code-quality SKILL.md faz X" — fabricação) ou (b) silenciosamente abandona o paralelo proposto sem registrar a gap. Em ambos casos, o blueprint resulting fica incoerente.
- **Suggested fix:** Reescrever Q5 removendo a busca por "auto-discovery patterns em code-quality SKILL.md" e propondo a convenção diretamente baseada em primitivas Node nativas. Nova source path: `packages/rag/tests/integration/_helpers/` (modelo de helper TS) + Node docs sobre `fs.glob` / `globby`. Expected answer shape muda para: "convenção glob `packages/api/dogfood/scenarios/s*/scenario.ts` ordenada lexicograficamente, sem manifesto manual".

### EC-2: Q7 cita `scripts/run_validation.py` que não existe no projeto

- **Affected question:** Q7
- **Family:** Reference path
- **Scenario:** O plan declara que Q7 vai capturar "how `scripts/run_validation.py` invokes `/code-quality`". Validação `ls scripts/run_validation.py` falha — o arquivo não existe. Existem apenas `scripts/dogfood-*.sh` (9 shell scripts cadence-legacy) e `scripts/generate-oversized-fixture.mjs`.
- **Impact:** Q7 não conseguirá responder à pergunta como formulada. O halt-loop checkpoint "internal path not found" vai marcar Q7 BLOCKED, deixando uma corner técnica (Techniques) com 2 questões em vez de 3 — ainda dentro do mínimo, mas o blueprint perde a peça mais crítica do desenho (onde exatamente plugar dogfood-run no fluxo de validation).
- **Suggested fix:** Reformular Q7 em duas sub-etapas explícitas: **(7a)** descobrir ONDE hoje acontece a invocação de `/code-quality` pós-halt-loop (candidatos a investigar: `.claude/skills/implement/SKILL.md`, `.claude/hooks/stop-validation.sh`, qualquer `scripts/*validation*` ou `*validate*`); **(7b)** propor onde dogfood-run encaixa em relação ao local descoberto em 7a. Atualizar a coluna "source paths" para `[CANDIDATES]` em vez de cravar `scripts/run_validation.py`.

### EC-3: ADR 0002 `cq-gate-in-validate` referenciado por 2 rules mas o arquivo ADR não existe

- **Affected question:** Q7
- **Family:** Citation
- **Scenario:** `.claude/rules/cycle-code-quality.md` e `.claude/rules/cycle-implement.md` ambos citam "ADR 0002 — `cq-gate-in-validate`" como source-of-truth para a Hard Gate de `/code-quality` durante `run_validation.py`. Validação `find . -type f -iname "*cq-gate*"` e `find . -type f -name "0002*.md"` retornam zero arquivos ADR. Diretório `.claude/knowledge-base/adrs/` está vazio. O ADR é citado mas nunca foi materializado em arquivo.
- **Impact:** Se `/discover-execute` segue Q7 e cita "conforme ADR 0002" no blueprint, ele propaga uma citação fabricada — mesmo que de boa-fé, copiando o que rules existentes já citam. Plan-confidence M3 v0.1 verifica intra-plan ADR refs por `Path.exists()` e flagaria isso. Pior: o blueprint daria autoridade a um documento inexistente.
- **Suggested fix:** Q7 deve EXPLICITAMENTE surface essa gap no blueprint — uma linha "ADR 0002 cq-gate-in-validate é referenciado por cycle-code-quality.md:50 e cycle-implement.md:55 mas o arquivo ADR não foi materializado em `.claude/knowledge-base/adrs/`". O blueprint pode propor ou (a) materializar o ADR antes do `/implement`, ou (b) suplantá-lo por um novo ADR em `dogfood-run-skill-plan.md`. NÃO citar o ADR fantasma como autoridade.

## SHOULD TEST

### EC-4: Engines `>=20.0.0` em `packages/api/package.json` permite Node 20.0-20.5 sem `--env-file` nativo

- **Affected question:** Q3
- **Suggested halt-loop checkpoint:** Antes de Q3 propor `node --env-file=.env` como solução, verificar a versão real do Node no ambiente de CI E no engines minimum do package.json. `node --env-file=.env` chegou stable em Node 20.6.0 (May 2023). Se o engines fica em `>=20.0.0`, o blueprint deve ou (a) propor bump para `>=20.6.0` com entrada em CHANGELOG, ou (b) adotar `dotenv` (uma deps a mais, mas zero requisito de versão). Checkpoint: `node_version_meets_env_file_requirement OR dotenv_dependency_proposed`.

### EC-5: Halt-loop sem checkpoint genérico para questões text-shape (Q1, Q4, Q5, Q6, Q7, Q8)

- **Affected question:** Q1, Q4, Q5, Q6, Q7, Q8 (todas as 6 que skipam Fase A per ADR D3)
- **Suggested halt-loop checkpoint:** O plan declara checkpoint "Per-question Fase A budget" mas ele só dispara para Q2 e Q3 (as únicas com Fase A per D3). As outras 6 ficam sem critério de qualidade para Read. Adicionar checkpoint em "Halt-loop Checkpoints" do plan: **"Per-question Read sanity"** — após a primeira passada de Read em uma questão text-shape, capturar ≥1 citação `file:line`; se a primeira leitura não produz citação utilizável, re-Read com offset/limit ajustado (1 retry max) antes de marcar BLOCKED.

## DOCUMENT

### EC-6: Port collision em cenários paralelos (real-HTTP)

- **Accepted risk:** Q2 vai recomendar real-HTTP via `@hono/node-server`. Se o runner futuro paralelizar cenários, há risco de port collision (cenário 2 tenta 3000 enquanto cenário 1 ainda escuta). Mitigação trivial existe (bind em porta 0 → SO atribui livre → capture do `server.address().port`), mas adicionar à investigação aqui é scope creep — o ponto é resolver na fase de design do runner (cycle-plan), não na discovery. Aceitável adiar.

### EC-7: `scripts/` no root contém 9 shell scripts `dogfood-*.sh` (legacy cadence)

- **Accepted risk:** O scan determinístico de `ls scripts/` revelou 9 shell scripts cadence-legacy (`dogfood-chunks-within-token-budget.sh`, `dogfood-embeddings.sh`, `dogfood-hnsw-verification.sh`, etc.). Eles documentam dogfood gates por slice antigo. NÃO são o que `/dogfood-run` quer substituir — esses são gates do `/dogfood` (judge), não executors. Mas vale registrar que existem, porque o blueprint pode querer referenciá-los como histórico ou propor sua aposentadoria. Fora do escopo desta discovery; flag para um cycle separado.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 0 | 0 | 0 | 0 |
| Q2 | 1 | 0 | 0 | 1 (EC-6) |
| Q3 | 1 | 0 | 1 (EC-4) | 0 |
| Q4 | 1 | 0 | 0 | 1 (EC-7) |
| Q5 | 1 | 1 (EC-1) | 0 | 0 |
| Q6 | 0 | 0 | 0 | 0 |
| Q7 | 2 | 2 (EC-2, EC-3) | 0 | 0 |
| Q8 | 0 | 0 | 0 | 0 |
| Halt-loop (transverse) | 1 | 0 | 1 (EC-5) | 0 |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT

3 MUST FIX bloqueiam `/discover-execute`:
1. EC-1 — Q5 parte de premissa falsa (auto-discovery patterns em code-quality SKILL.md inexistentes)
2. EC-2 — Q7 cita `scripts/run_validation.py` que não existe
3. EC-3 — Q7 cita ADR 0002 fantasma (referenciado por 2 rules mas sem arquivo materializado)

Recomendação: human bump `dogfood-run-skill-plan.md` v1.0 → v1.1 absorvendo as 3 fixes acima, depois proceder a `/discover-plan-confidence`. EC-4 e EC-5 (SHOULD TEST) podem entrar como checkpoints opcionais ou ficar para revisão pós-execute. EC-6 e EC-7 (DOCUMENT) ficam só nesta review como audit trail.
