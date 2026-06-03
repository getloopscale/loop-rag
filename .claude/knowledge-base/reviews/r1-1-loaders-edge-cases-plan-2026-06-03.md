# Edge Case Review — r1-1-loaders Plan (2ª passada)

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-1-loaders-plan.md` (v1.1, GRANDFATHERED)
Tasks analisadas: 12 (T0.1-T0.4, T1.1-T1.4, T2.1-T2.2, T3.1-T3.2)
Edge cases encontrados: 7 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 5)
Pass anterior: `r1-1-loaders-edge-cases-plan-2026-06-02.md` (11 ECs, todos absorvidos em v1.1)

> **Contexto:** R1.1 já foi implementado e shippado (12 commits de `7c52b21` a `582a8f0`, completos em 2026-06-02). Esta segunda passada aplica o checklist atualizado com o bloco CONTRACTS + INTEGRATION TESTS (vigente 2026-06-03). O plano carrega marker `<!-- INTEGRATION-TESTS-GRANDFATHER: ... -->` — checker `check_integration_tests.py` reconhece e suprime os 6 stable identifiers. As entries abaixo são observações honestas pós-implementação que NÃO bloqueiam o plano atual mas informam o cycle handoff para R1.2.

---

## MUST FIX

**Nenhum.** O plano v1.1 absorveu os 5 MUST FIX da primeira passada e está implementado com 25 integration tests verdes + dogfood gate `loaded_chunks_count = 4`. O grandfather marker é a única razão pela qual o plano não cai para INVALID na nova regra — mas esse é o desenho intencional, não um defeito a corrigir.

---

## SHOULD TEST

### EC-12: Loader integration test pode silenciosamente exigir DB e cair fora do gate sem alerta

- **Task afetada:** T2.2 + Final Phase Integration Validation
- **Família:** State / Integração
- **Cenário:** `vitest.integration.config.ts` tem glob `tests/integration/**/*.test.ts` — abrange TANTO os 5 arquivos de loader (sem DB) QUANTO os 53 arquivos pgvector pré-existentes (com `describeIntegration` skip-if-no-`THEORAG_PG_URI`). O dogfood script `bash scripts/dogfood-loaded-chunks.sh` filtra `tests/integration/loaders/` — OK. Mas se R1.2 (Chunkers) ou um refactor futuro acidentalmente fizer um loader test chamar `getPool()`/`setupCleanDb()` (helpers DB já no path), o test SKIPa silenciosamente sem env var e a contagem `loaded_chunks_count` desce sem disparar alerta — o gate continua verde porque jq conta APENAS tests que passaram com título matching.
- **Teste sugerido:** adicionar a `tests/integration/loaders/fixtures.test.ts` (que já existe como size-guard EC-8) uma asserção paralela: `it('no loader test imports DB helpers from tests/integration/_helpers/db.ts', ...)` que faz `grep -rl "from '../_helpers/db.js'" tests/integration/loaders/` e asserta resultado vazio. Catch a regressão antes de chegar em CI.

### EC-13: Convenção de naming (`loads {format} fixture into >= 1 chunks`) não é validada estaticamente

- **Task afetada:** T0.4 + T1.1-T1.4
- **Família:** Format / Integração
- **Cenário:** O script wrapper `dogfood-loaded-chunks.sh` usa regex `test("loads .* fixture into >= 1 chunks")` para contar. Se algum loader test for renomeado (ex: `loads txt fixture` sem o `into >= 1 chunks`), o jq filter retorna 0 — `value: 0` < 4 → gate falha SEM mensagem clara apontando o renaming. Já mitigado em T2.2 acceptance criteria como nota informal mas não como teste.
- **Teste sugerido:** adicionar a `fixtures.test.ts` um sub-test que enumera os 4 arquivos `{txt,unpdf,remark-md,rehype-html}-loader.test.ts` e asserta que cada arquivo contém pelo menos uma string matching o regex `loads \w+ fixture into >= 1 chunks`. Falha aponta o autor para o título quebrado antes do dogfood rodar.

---

## DOCUMENT

### EC-14: Grandfather marker é a única defesa do plano contra a nova regra

- **Risco aceito:** Plano v1.1 não tem seção `## Integration Tests` formal. Sem o marker `<!-- INTEGRATION-TESTS-GRANDFATHER: ... -->` (adicionado em `5b7b9cd` junto com a regra), `check_integration_tests.py` retornaria `plan_integration_tests_section_missing` (cap 49 → INVALID). É exatamente o cenário que a regra foi desenhada para detectar. O grandfather é honesto (plano shippou 2026-06-02; regra vigente 2026-06-03) mas qualquer revisão futura do plano que remova o marker reverte ao verdict INVALID. **Não tratar agora porque:** plano shippou; reescrever para conformar com a regra agora seria churn sem ganho — a implementação está completa e o gap é documentação, não código.

### EC-15: README de fixtures documenta `qpdf` mas implementação real usou `pdfkit`

- **Risco aceito:** Plano v1.1 T2.1 acceptance criterion declarava "Comando `qpdf` para gerar `encrypted.pdf` documentado no README". Durante implementação, `qpdf` não estava instalado na máquina de dev (commit `dd65fa6` deps check); fallback foi `pdfkit` com `userPassword`. README final em `fixtures/README.md` documenta o snippet `pdfkit` correto, MAS o plano fonte ainda menciona qpdf. **Não tratar agora porque:** README é a fonte de verdade para reprodutibilidade; plano é documento histórico do contrato. Se alguém seguir o plano em vez do README para regenerar, pdfkit ainda funciona (mais portável que qpdf).

### EC-16: `npm install --no-save pdfkit` não-determinístico ao re-gerar fixtures

- **Risco aceito:** Comando `npm install --no-save pdfkit` no README baixa a latest. Versões futuras de pdfkit podem mudar bytes do output (e.g., metadata, ordem de objects, kerning). Fixtures **estão commitadas** — CI nunca re-gera; só dev que ativamente quer atualizar uma fixture é afetado. Dev consciente percebe diff de bytes no `git diff` antes do commit. **Não tratar agora porque:** baixíssima frequência (re-gen de fixture é evento raro); pin de pdfkit em devDeps seria poluição para um caso de uso de dev-tool transiente.

### EC-17: Dogfood evidence file gitignored — não-auditável de git history

- **Risco aceito:** `.claude/knowledge-base/dogfood/evidence/*.json` é gitignored (commit `e9df77e`). `.gitkeep` ancora o dir mas o JSON gerado por run não é versionado. CI ou revisor de PR não consegue confirmar via `git log` que o dogfood rodou e qual foi o valor histórico — só `bash scripts/dogfood-loaded-chunks.sh` re-roda e re-gera. **Não tratar agora porque:** evidence é runtime artifact por design, não histórico; quando `/dogfood-validate` skill for formalizado terá política própria (mencionado em T0.3 deep file dep analysis); evidence em git seria churn (cada run cria diff espúrio).

### EC-18: Cycle handoff para R1.2 — a nova regra é ATIVA, NÃO grandfathered

- **Risco aceito:** R1.2 (Chunkers) será o próximo `/to-plan`. Ele consumirá `@usetheo/rag/loaders` (subpath shippado por R1.1) E provavelmente estenderá `@usetheo/rag/chunkers` E criará `tests/integration/chunkers/`. **Sem o grandfather marker (e não há razão para conceder)**, R1.2 v1.0 PRECISA ter `## Integration Tests` section completa com:
  - "Existing contracts consumed": `@usetheo/rag/loaders` (R1.1) + `@usetheo/rag/contract/chunk` (R0.1 D2)
  - "NEW public contracts EXTENDED": `@usetheo/rag/chunkers`
  - "NEW integration tests ADDS": cada test file sob `tests/integration/chunkers/`
  - "Integration scenarios coverage matrix" mapeando o dogfood gate `chunks_within_token_budget == 100%` para asserções específicas.
  
  Não cumprir → INVALID 49 → cycle-plan halt. **Não há nada a fazer no R1.1 agora**; este DOCUMENT é um lembrete forward para o cycle handoff. R1.1 já provê o referencial via seu `package.json#exports['./loaders']` que R1.2 vai citar.

---

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T0.2 | 0 | 0 | 0 | 0 |
| T0.3 | 0 | 0 | 0 | 0 |
| T0.4 | 1 | 0 | 1 (EC-13) | 0 |
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 0 | 0 | 0 | 0 |
| T1.3 | 0 | 0 | 0 | 0 |
| T1.4 | 0 | 0 | 0 | 0 |
| T2.1 | 2 | 0 | 0 | 2 (EC-15, EC-16) |
| T2.2 | 1 | 0 | 1 (EC-12) | 0 |
| T3.1 | 0 | 0 | 0 | 0 |
| T3.2 | 0 | 0 | 0 | 0 |
| Plano-level | 3 | 0 | 0 | 3 (EC-14 grandfather, EC-17 evidence policy, EC-18 cycle handoff) |

**Veredicto:** **PLANO OK** (grandfathered + implementado + 0 MUST FIX)

**Justificativa honesta:** A primeira passada (2026-06-02) absorveu 5 MUST FIX e o plano v1.1 + implementação resolveram tudo. A segunda passada com o checklist atualizado encontra 0 MUST FIX porque (a) os 5 ECs estruturais da nova regra (contracts/integration declarados em top-level, package.json subpath em NEW EXTENDED, etc.) são suprimidos pelo grandfather; (b) os 2 SHOULD TEST e 5 DOCUMENT são observações pós-implementação, não defeitos do contrato. **Não exige edição do plano.**

**Edições recomendadas (opcionais, baixa prioridade):**
- Aplicar EC-12 + EC-13 como 2 sub-tests adicionais em `tests/integration/loaders/fixtures.test.ts` — protege contra regressões silenciosas durante R1.2/R1.5. Não bloqueia R1.2 partir.
- DOCUMENTs servem como "lessons learned" para R1.2 — não exigem ação no R1.1.

**Próximo passo:** R1.2 (Chunkers) `/discover-plan` — partir sabendo que a regra contracts+integration está ativa e que o template `## Integration Tests` é mandatório.
