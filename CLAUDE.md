# CLAUDE.md — TheoRag

Contrato entre o Claude e o projeto **TheoRag / `@usetheo/rag`** — a infraestrutura de RAG (Retrieval-Augmented Generation) open-source do ecossistema [usetheo](https://usetheo.dev). Leia este arquivo **e** o `CLAUDE.md` global (`/home/paulo/.claude/CLAUDE.md`) antes de editar qualquer coisa neste repositório.

Os princípios inquebráveis globais aplicam-se incondicionalmente. As regras específicas do TheoRag abaixo apenas adicionam contexto e travamentos locais — nunca relaxam o global.

---

## O que é este projeto

TheoRag é uma infraestrutura open-source para criar aplicações de IA que respondem com base em documentos próprios. Pipeline de 7 etapas: ingestão → processamento → chunking → embeddings → indexação → recuperação → resposta. Stack alinhada ao `@usetheo/memory` (TypeScript + Drizzle + Postgres + pgvector).

**Este repositório (`@usetheo/rag`) entrega apenas a lib pura** que executa o pipeline programaticamente. A "plataforma" descrita no PRD (API REST `POST /v1/*`, workers assíncronos, dashboard, SDK Python) vive em outros repositórios — não aqui.

### Hierarquia de autoridade

1. **Código** (quando existir) — realidade.
2. **[`PRD.md`](./PRD.md)** — visão de produto e requisitos. Vence sobre o README em conflito de produto.
3. **[`README.md`](./README.md)** — narrativa pública para consumidores.
4. **Este arquivo** — contrato de engenharia local. Vence sobre o PRD em decisões de engenharia (linguagem, deps, arquitetura) — porque o PRD foi explicitamente reconciliado com este contexto (ver nota em PRD §12.2). Se divergir, atualize no mesmo PR.

**Status atual (2026-06-02):** boilerplate inicial + PRD travado + decisões de stack consolidadas. Nenhuma fatia de domínio implementada — `src/index.ts` e `src/core/index.ts` são placeholders.

## Decisões travadas

Decisões já tomadas. Alterar qualquer linha exige update neste arquivo + entrada no `CHANGELOG.md`. Itens marcados `strategic` exigem revisão explícita com o dono do projeto.

### Identidade e licenciamento

| Item | Valor | Strategic? |
| --- | --- | --- |
| Pacote npm | `@usetheo/rag` | strategic |
| Nome de marketing | TheoRag | strategic |
| Diretório do repositório | `theo-rag-engine` | strategic |
| Licença | MIT (espelha exceção do `@usetheo/memory` ao Apache-2.0 do monorepo) | strategic |
| Posicionamento | Open-source RAG Infrastructure as a Service (ver PRD §5.1) | strategic |
| Shape deste repo | Lib pura — sem API HTTP, sem workers, sem dashboard, sem SDK de outras linguagens (esses ficam em outros repos) | strategic |
| Relação com `@usetheo/memory` | Totalmente independente — sem deps cruzadas, sem código compartilhado. Apenas espelha toolchain | strategic |

### Stack técnica

| Item | Valor | Strategic? |
| --- | --- | --- |
| Linguagem | TypeScript 5.4+, ESM, Node >=20 | strategic |
| Vectorstore | `pg` + `pgvector` via Drizzle ORM (sem `@supabase/supabase-js`) | strategic |
| Validation | Zod 3.25 | local |
| Variável de ambiente do Postgres | `THEORAG_PG_URI` | local |
| Toolchain | espelha o `@usetheo/memory` (Vitest 4, ESLint 9, typescript-eslint 8, Drizzle 0.45, `pg` 8) | local |
| Test layout | três configs Vitest: `contract` (default) / `integration` / `e2e` | local |
| Container de dev | `ankane/pgvector:v0.5.1` via `docker-compose.yaml` | local |
| Subpath exports iniciais | `@usetheo/rag` (default) + `@usetheo/rag/contract` (tipos) | local |

### Componentes do pipeline

| Item | Valor | Strategic? |
| --- | --- | --- |
| PDF parser | `unpdf` (default, sem interface plugável no MVP — adiciona quando aparecer 2º caso) | local |
| Chunking | implementação própria (heading-aware/recursive). Sem dep `@langchain/textsplitters` no MVP | local |
| Tokenizer | `tiktoken` (native binding) | local |
| Embedders | Três providers via interface `Embedder` (DIP): `stub` (CI/testes), `openai` (já em `optionalDependencies`), `local` (`@xenova/transformers`) | local |

### Adaptação do PRD para o contexto local

O PRD §12.2 prescreve FastAPI/Python/Celery. **Para este repositório**, vale a stack travada acima — TypeScript/Node/lib pura. O PRD continua autoritativo para a visão de produto; a materialização local vive aqui. Não é conflito: o PRD documenta requisitos agnósticos de stack; este arquivo trava a stack para a fatia `@usetheo/rag`.

## Perguntas em aberto

Itens que ainda NÃO foram decididos e cuja resposta vai moldar arquitetura, narrativa ou superfície pública. Não invente respostas — surface a pergunta ao dono antes de assumir.

1. **Voice and tone.** Aspiracional (estilo TheoKit) ou técnico-direto? README atual está em PT-BR, narrativo. Manter? Migrar para inglês? — sem decisão.
2. **Subpaths futuros.** Estrutura prevista de `src/`: `core/`, `loaders/`, `chunkers/`, `embedders/`, `vectorstore/`, `retrievers/`, `pipeline/`. Cada uma vira subpath export? Quais são públicas vs internas? — definir quando primeira fatia de domínio for implementada.
3. **Loaders além de PDF.** PRD §9.1 lista PDF, TXT, MD, HTML, DOCX, CSV, JSON, URL. PDF já travado (`unpdf`). Para os demais: usar libs maduras (cheerio/remark/etc) ou interface plugável? Quais entram no MVP da lib vs ficam para depois (YAGNI)?
4. **Retrieval híbrido (PRD §RF-011).** Vetorial via pgvector já travado. Para keyword search (`POST /retrievals` com `strategy: "keyword"|"hybrid"`): FTS nativo do Postgres? `pg_trgm`? Implementação custom? Como combinar scores no híbrido (RRF? weighted sum)?
5. **Reranker (PRD §RF-012).** Provider e modelo? Cohere/Voyage via API? Cross-encoder local via `@xenova/transformers`? Como expor — interface plugável ou hard-coded?
6. **LLM provider para answer API (PRD §RF-013).** A lib expõe `generateAnswer()`? Qual provider default? Interface plugável obrigatória desde o início (caso de uso plural justifica DIP)?
7. **Cloud runtime.** PRD §20.2-20.4 descreve TheoCloud Developer/Pro/Enterprise. Esse runtime gerenciado existe no roadmap deste repo (espelhando `@usetheo/memory/cloud`) ou fica fora? — não confirmado pelo dono.
8. **IDs de domínio.** PRD usa prefixos `col_`, `doc_`, `chk_`, `job_`, `trace_`. UUID com prefix? Cuid2 com prefix? Sequencial? — definir antes do schema Drizzle.
9. **Storage de arquivos.** PRD prescreve S3-compatible (MinIO/R2/S3). Como lib pura, isso fica fora deste repo? Ou expõe interface `BlobStore` para o consumidor injetar?

Cada item resolvido vira uma linha em "Decisões travadas" + entrada no `CHANGELOG.md` + (quando estratégico) ADR sob `.claude/knowledge-base/adrs/` (estrutura ainda não criada).

## Relação com outros pilares

Verifique a integração real antes de afirmar que existe. Hoje, **nenhuma integração entre TheoRag e outros pilares está implementada.**

| Pilar | Projeto | Integração atual |
| --- | --- | --- |
| Managed memory | [`@usetheo/memory`](../theo-memory) | Stack mãe — TheoRag espelha toolchain, layout e convenções. **Totalmente independente** em runtime (decisão travada) — sem deps, sem código compartilhado. |
| Framework | TheoKit | Sem integração planejada/registrada. |
| Harness | `@usetheo/sdk` | Sem integração planejada/registrada. |
| Apex (runtime) | TheoCloud | Sem definição confirmada de runtime gerenciado para TheoRag (ver pergunta em aberto #7). |

## Princípios inquebráveis (do global)

Aplicação literal do `/home/paulo/.claude/CLAUDE.md`. Pontos em que TheoRag exige atenção redobrada:

1. **Regra de 95%.** Especialmente sobre as perguntas em aberto acima — não infera voice, loaders ou retrieval híbrido sem confirmar.
2. **Completude de task.** Não comece feature nova antes da anterior estar 100% (botões, formulários, integrações reais — não mocks).
3. **Honestidade extrema.** Documentação não pode prometer o que o código não entrega. README atual lista 7 etapas do pipeline; nenhuma está implementada hoje — manter a sinalização honesta até o código existir. PRD descreve plataforma completa; este repo entrega só a lib — não esconda essa fronteira.
4. **Git.** Trabalho direto em `develop`. Nunca em `main`. Sem `checkout` / `revert` / `reset --hard` / `push --force`.
5. **Não reinvente.** `pg`, `pgvector`, Drizzle, Zod, Vitest, `unpdf`, `tiktoken`, `@xenova/transformers`, `openai` — todos validados. Para BM25/keyword, reranker, IDs, pesquisar libs maduras antes de implementar do zero (§9 do global).
6. **Testes.** Pirâmide: muitos contract, alguns integration contra pgvector real, poucos e2e. TDD: bug fix começa por teste de regressão.
7. **Error handling.** Fail-fast. Nada de `catch (e) {}`. Erros de domínio tipados (`InvalidEmbeddingDim`, `ChunkTooLarge`, etc. — quando surgirem).
8. **CHANGELOG.** Toda mudança visível ao consumidor vai pro `[Unreleased]` antes do PR mergear. Decisões travadas neste arquivo são `Changed` visíveis ao consumidor.
9. **Sem emojis** em código, README, CHANGELOG, CLAUDE.md, PRD.md (a menos que o dono peça explicitamente).

## Quando este arquivo está errado

O código (quando existir) é autoritativo sobre tudo. Em conflito de produto, [`PRD.md`](./PRD.md) vence sobre o README. Em conflito de engenharia local, **este arquivo vence** sobre o PRD — porque o PRD foi explicitamente reconciliado com este contexto. Se algo divergir, atualize no mesmo PR com a razão de uma linha no commit.

**Itens travados** (tabelas "Decisões travadas" com `Strategic?` = `strategic`) exigem revisão explícita com o dono antes de alterar. Surface o conflito; não edite silenciosamente.
