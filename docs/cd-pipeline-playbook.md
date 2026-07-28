# Esteira de CI/CD do theo-rag

> Estado real em **2026-07-28**, verificado contra os arquivos em `.github/workflows/` e
> contra runs de verdade — cada número aqui tem um run ou um comando por trás.
>
> **Este documento substitui integralmente a versão anterior**, que descrevia um deploy
> *push* por SSH removido em CM7/F3 e ensinava a provisionar `DEV_SSH_KEY` num repositório
> destinado a ser público. Aquele padrão não existe mais; ver § Histórico no fim.

## O mapa

Sete workflows ativos, um inativo. Nada aqui faz deploy — ver § Deploy.

| Workflow | Dispara em | O que garante |
|---|---|---|
| `ci` | PR → `develop`/`main` · push `develop` | build → **lint** → typecheck → testes, em 3 jobs |
| `integration` job `integration` | idem | suíte de integração contra Postgres real |
| `integration` job `integration-live` | **schedule 03:00 UTC · dispatch** | o mesmo, com provedor real |
| `security-sast` | PR → `develop`/`main` · push `develop` | semgrep (TypeScript + OWASP Top Ten) |
| `actionlint` | push · PR · dispatch | os próprios workflows + shellcheck dos blocos `run:` |
| `publish` | push `develop` · tag `v*` | imagem em `ghcr.io/usetheoai/theo-rag` |
| `publish-npm` | tag `v*` · dispatch | os 3 pacotes no npm, por OIDC |
| `build-publish` | `workflow_call` | reusable **vendorizado** — chamado por `publish` |
| `eval.yml.reference` | — | **inativo**, ver § Eval |

Frota: **`blacksmith-8vcpu-ubuntu-2404`**, label literal em todos. Verificação que vale
(`conclusion` não prova frota):

```bash
gh api repos/usetheoai/theo-rag/actions/runs/<id>/jobs --jq '.jobs[].runner_name'
# preenchido com blacksmith-* = servido; vazio por >5 min = a label não está sendo servida
```

A label literal **exige** `.github/actionlint.yaml` declarando-a — sem isso o gate de
workflows rejeita a label em **todos** os arquivos, não só no que a usa.

## Os dois gatilhos, e por que não é redundância

`pull_request` **e** `push` em `develop` cobrem coisas diferentes: o de PR mata o defeito
antes de entrar no trunk; o de push pega o que só existe **depois** do merge — dois PRs
verdes isoladamente que se quebram juntos.

`push` é `[develop]`, **não** `[develop, main]`. `main` só avança pelo merge do PR de
release, e esse PR já disparou os gates pelo `pull_request` — repetir no push que o carrega
é o mesmo trabalho duas vezes numa frota cobrada por minuto.

Todos os gates têm `concurrency` chaveada pela **branch**, não por `github.ref`. Um push em
`develop` e o PR do mesmo commit carregam `github.ref` diferentes (`refs/heads/develop` vs
`refs/pull/N/merge`), caem em grupos distintos e **ambos rodam**. `head.ref` (PR) e
`ref_name` (push) resolvem ambos para `develop`, então o PR cancela o push.

## `ci` — a ordem dos passos não é estética

```
Install → Build → Lint → Typecheck → Test
```

**Build antes de Lint e de Typecheck.** As regras `@typescript-eslint/no-unsafe-*` são
*type-aware*; num checkout limpo, sem `dist/`, os imports entre pacotes do workspace
resolvem para `any` e disparam sozinhas em código intocado. O `theo-memory` mediu isso (run
30306550640: 14 erros que desaparecem ao mover o Lint para depois do Build). O mesmo vale
para o typecheck: `@usetheo/rag-mcp` consome os `.d.ts` publicados de `@usetheo/rag-sdk` a
partir de `dist/`, e sem eles o `tsc` emite 12× TS2307.

Três jobs, separados de propósito:

| Job | Por que é próprio |
|---|---|
| `packages` | build + lint + typecheck + testes de todos os pacotes |
| `dependencies` | `test:deps` — dev-vs-prod. **Nenhum outro passo enxerga** esse defeito: todo comando acima resolve módulos pelo workspace do pnpm, onde uma devDependency sempre resolve |
| `packaging` | `test:pack` — empacota, instala num diretório **fora** da árvore e importa. Pega o que o linter estático não pode: subárvores de `await import()` e falhas que só aparecem quando o artefato deixa o workspace |

`packages/api` precisa de `NODE_OPTIONS=--max-old-space-size=4096`: o typecheck tem pico
medido de 2,17 GB de RSS e o teto default do V8 é ~1 GB. É **mitigação, não correção** — o
pico vem de o `tsconfig` incluir `tests/**` (494 arquivos / 61.664 linhas).

## `integration` — dois jobs, dois custos

O job barato roda em todo PR/push com Postgres real e **sem chave de provedor**. O caro roda
só no noturno e sob demanda.

A separação aqui **não é por custo** (diferente do `theo-memory`): medido, `grep OPENAI` nos
workflows volta vazio e todo teste que toca a chave ou a estuba, ou a anula, ou se auto-pula.
A razão é **cobertura**: quatro arquivos têm `it.skipIf(!OPENAI_API_KEY)` e não rodavam em
lugar nenhum — passar por *skip* é o pior verde que existe. O `integration-live` é o único
ambiente onde eles chegam a executar, e é também o único que roda `pnpm -r test:integration`
(o job barato cobre só `@usetheo/rag-api`).

**Limitação declarada:** o pacote `@usetheo/rag` (core) tem 50 arquivos / 317 testes de
integração que **não** estão no gate bloqueante. A suíte não foi verificada (uma execução
local deu inconclusiva por credencial do experimento), e promover suíte não verificada a
gate bloqueante fabrica um gate cronicamente vermelho — que é um gate que ninguém lê.

Postgres usa **porta efêmera** (`ports: [5432]`, não `5432:5432`) e a URI é resolvida em
runtime por `job.services.postgres.ports['5432']`.

## `publish` — imagem

```
push develop → build → Trivy (CRITICAL/HIGH) → ghcr.io/usetheoai/theo-rag:develop (+ :develop-<sha>)
tag v*       → :X.Y.Z :X.Y :latest + SBOM + SLSA + cosign keyless
```

`publish.yml` é um caller fino do `build-publish.yml` **vendorizado**. A cópia existe porque
reusable privado é *same-owner-only*: o original vive em `usetheodev/theo`, e ao migrar para
`usetheoai` a chamada morreria no **parse** (`workflow was not found`), sem criar job algum.
`tests/integration/publish-workflow.test.ts` trava a referência; o gatilho de remoção é a
migração do `theo` para `usetheoai`.

Três inputs cujo default importa:

- **`platforms`** default `linux/amd64` — o setup do QEMU é **condicional** e nem roda.
  arm64 sai por emulação, o que multiplica o tempo; quem chama decide onde vale.
- **`attest`** separado de `sign`. Enquanto eram a mesma manopla, assinar exigia pagar SBOM +
  provenance `mode=max`, e por isso só release era assinado — deixando **`:develop`, que é o
  que o host de fato puxa, sem assinatura nenhuma**. A garantia existia num canal diferente
  do que roda. Separados, dá para assinar sempre e atestar só onde a auditoria consome.
  *(Hoje `publish.yml` passa `attest` só em tag — o comportamento anterior, preservado.)*
- **`--certificate-identity-regexp` do cosign** aponta para **este** caminho vendorizado. A
  identidade keyless deriva de repo + path do workflow: um regexp frouxo aceitaria assinatura
  produzida por outro workflow, que é o ataque de *confused deputy* que o guard existe para
  barrar.

O digest é publicado no **resumo do run** — ele já era output, mas o deploy é um
reconciliador que puxa TAG e não lê output de workflow.

## `publish-npm` — três pacotes, por OIDC

| Pacote | Diretório | Formato publicado |
|---|---|---|
| `@usetheo/rag` | `packages/core` | TypeScript de `src/` |
| `@usetheo/rag-sdk` | `packages/sdk` | `dist/` compilado |
| `@usetheo/rag-mcp` | `packages/mcp` | `dist/` compilado + binário `theo-rag-mcp` |

**Sem segredo no caminho de publicação** — trusted publishing por OIDC, registrado em
npmjs.com por pacote, apontando para `usetheoai/theo-rag` + `.github/workflows/publish-npm.yml`.

Quatro decisões que existem por defeito medido:

**1. `pnpm pack`, não `npm pack`.** `@usetheo/rag-sdk` depende de `@usetheo/rag` por
`workspace:*`. Medido:

```
npm pack  → tarball com "@usetheo/rag": "workspace:*"   ← ninguém instala
pnpm pack → tarball com "@usetheo/rag": "0.0.0-rc.0"    ← correto
```

`workspace:` é protocolo do pnpm; o npm não resolve e o `npm install` do consumidor morre.
O passo empacota **uma vez** e verifica **o mesmo tarball que publica**, com asserção
explícita de que nenhum `workspace:` sobreviveu.

**2. Pack primeiro, publica o tarball.** Os três pacotes têm `prepublishOnly` que aborta com
*"Refusing to publish from a working tree"* (guard deliberado, `647afc9f`). Publicar um
tarball já construído não dispara esse hook — e o guard **não** é contornado: build e quality
gates já rodaram, que é o que ele existe para garantir. O que ele barra é o publish de laptop.

**3. `npm@^11.5.1`, não `npm@latest`.** O Node 22 embarca npm 10.x e o trusted publishing
exige ≥ 11.5.1. Mas `latest` virou npm@12, que exige node ≥ 22.22.2, e o runner traz 22.22.0
— o run 30380439835 falhou nos três pacotes com `EBADENGINE` antes de qualquer passo útil.
`latest` é dependência sem versão declarada.

**4. `setup-node` v6.5.0.** A action escreve o `.npmrc` com `_authToken=${NODE_AUTH_TOKEN}`;
como aqui a variável não é definida de propósito, uma versão antiga deixa a linha vazia e o
npm tenta autenticar por token em vez de cair no OIDC. O sintoma seria 401 **com** o trusted
publisher corretamente configurado do outro lado.

A **dist-tag é derivada da versão** (`*-*` → `next`, resto → `latest`): sem isso um
`0.0.0-rc.0` viraria o `latest` do pacote, e a versão é imutável — corrigir depois exige
mover a tag à mão com consumidores já tendo puxado.

`fail-fast: false` (um pacote quebrado não esconde o estado dos outros dois) e
`cancel-in-progress: false` (cancelar pela metade deixaria um pacote publicado e dois fora).

## Deploy — é PULL, e não mora neste repositório

**Nenhum workflow aqui faz deploy.** O `publish` publica a imagem; um reconciliador com timer
systemd no host converge para a tag `:develop` a cada 5 min.

**O contrato entre os dois lados é uma coisa só: a tag da imagem.** Nada mais.

A operação vive em `theo-workspace/dev/theo-rag/` — repositório privado, fora deste. Isso é
regra, não organização: um repositório publicável não deve conter IP, caminho, usuário,
topologia nem chave SSH. O job `deploy-dev` que fazia SSH com `secrets.DEV_SSH_KEY` foi
removido em CM7/F3, e `publish-workflow.test.ts` trava a remoção — ele **falha** se
`DEV_SSH_KEY`, `ssh-keyscan` ou `deploy-dev.sh` reaparecerem no workflow.

O reconciliador converge em **três eixos**, e cada um existe por um caso medido:

1. **Versão** — a `org.opencontainers.image.revision` do container em execução.
2. **Worker** — `running` **e** `RestartCount` estável numa janela. O worker não tem
   superfície HTTP, então crash-loop é invisível ao health da API: ele reiniciou **3342
   vezes** enquanto todo deploy reportava verde.
3. **Health** — `/v1/healthz` (liveness) **e** `/v1/healthz/ready` (readiness).

Mais a **proveniência**: `/v1/version` lê `THEORAG_GIT_SHA` do **ambiente**, não da imagem.
Sem reescrever essa chave, o container roda a imagem nova reportando o commit antigo — e como
a imagem já bate, nada dispara a correção.

### Endpoints que tornam o sistema legível

| Rota | Papel | Retorna |
|---|---|---|
| `GET /v1/version` | build info | `{name, version, git_sha, built_at, node}` do ambiente |
| `GET /v1/healthz` | liveness | `200` incondicional; alvo do `HEALTHCHECK`. **Nunca toca o banco** |
| `GET /v1/healthz/ready` | readiness | `200 ready` / `503 not_ready` — sonda o banco (`SELECT 1`, timeout 2 s) |

Liveness é independente do banco de propósito: uma instabilidade do Postgres não pode
reiniciar o processo. Readiness é o que um load balancer usa para parar de rotear.

## Eval

`eval.yml.reference` **não é workflow ativo**, e o sufixo é o que impede o GitHub de carregá-lo:
um `.yml` em `.github/workflows/` é parseado mesmo todo comentado e, sem a chave `on:`, vira
*"Invalid workflow file"* permanente na aba Actions — um erro que não é erro treina o time a
ignorar os que são.

O harness **já existe** (`packages/core/eval/`: `run-fixtures.ts`, `run-live.ts`,
`scale-bench.ts`, mais baselines versionadas). O que falta é o gate: `pnpm eval` sai `EXIT=0`
mas imprime de si mesmo *"DEMONSTRATION (rigged fixtures — NOT a production quality result)…
validates the harness + metric math, not real pipeline quality"*. Como gate de PR seria um
check verde que **não pode ficar vermelho por regressão**. O checklist para ativar está no
topo do próprio arquivo.

## Riscos abertos

| Risco | Estado |
|---|---|
| **`pnpm -r test` é flaky** — mitigado no release, **não corrigido** | Três execuções na mesma árvore: falhou em `core`, depois em `api` (`cache-logger-wiring`), depois passou inteiro; o teste da segunda passa 3/3 isolado. **Hipótese** (declarada como tal): `pnpm -r` roda pacotes em paralelo e cada um sobe seu pool de workers — contenção explica falhas que mudam de lugar, estado compartilhado não explicaria (o vitest isola por arquivo e nada aqui desliga isso). O `publish-npm` passou a usar `--workspace-concurrency=1`, porque lá um flake pode publicar 2 de 3 pacotes num registry onde a versão é imutável. No `ci.yml` fica como está: ruído, não artefato público. **Causa-raiz aberta** |
| **Caminho OIDC não exercitado** | `dry_run` pula o publish, e um run real pularia também (as versões `0.0.0-rc.0` já estão no registry). Só será provado no próximo bump |
| **Suíte de integração do core fora do gate** | 50 arquivos / 317 testes só no noturno |
| **`build-publish` vendorizado** | Removível quando `theo` migrar para `usetheoai` |
| **Ninguém vigia o vigia** — coberto, com ressalva | `dev-version-drift.yml` roda de hora em hora e compara `/v1/version` do host com o head SHA do último `publish` verde. Vive **neste** repo: ele lê `vars.DEV_HOST`, e uma *variable* não é conteúdo do repositório — não entra no git nem é publicada quando o repo abrir; o primeiro passo faz `::add-mask::` porque os logs de Actions, sim, ficam públicos. **Ressalva:** DETECTA sem avisar — falha o run e escreve no summary |

## Gotchas — as falhas por trás das escolhas

| Sintoma | Causa | Correção |
|---|---|---|
| Lint com 14 erros `no-unsafe-*` em código intocado | Regras type-aware sem `dist/` | Build **antes** do Lint |
| `12× TS2307` no typecheck do mcp | `.d.ts` do sdk ausente num checkout limpo | Build antes do typecheck |
| `FATAL ERROR: Ineffective mark-compacts` / exit 134 | Typecheck de `packages/api` estoura o teto de ~1 GB do V8 | `NODE_OPTIONS=--max-old-space-size=4096` |
| `Bind for 0.0.0.0:5432 failed` | Porta fixa colidindo com serviço vizinho | `ports: [5432]` + resolver a porta em runtime |
| `label "blacksmith-…" is unknown` em **todos** os arquivos | Falta `.github/actionlint.yaml` | Declarar a label em `self-hosted-runner.labels` |
| Job `queued` com `runner_name` vazio | Repo não está numa organização, ou o GitHub App não está instalado na org **dona** do repo | Verificar `owner.type` e `orgs/<org>/installations` — o Migration Wizard **não** atesta isso |
| `npm error EBADENGINE … npm@12.0.1` | `npm@latest` exige node ≥ 22.22.2; runner tem 22.22.0 | `npm@^11.5.1` |
| `Unsupported URL Type "workspace:"` no consumidor | `npm pack` não reescreve o protocolo do pnpm | `pnpm pack` |
| `Refusing to publish from a working tree` | `prepublishOnly` deliberado | `pnpm pack` + `npm publish <tarball>` |
| `BlobNotFound` no cache buildx | Flakiness do cache GHA em `mode=max` | `ignore-error=true` no `cache-to` — cache é otimização, nunca correção |
| `403` ao empurrar imagem com CI verde | Namespace GHCR do dono antigo | Atualizar `registry:`, composes, **e** o regexp do cosign |

## Histórico

A versão anterior deste documento (até 2026-07-28) descrevia:

- um job `deploy-dev` fazendo SSH ao host com `secrets.DEV_SSH_KEY` — **removido** em CM7/F3;
- registro manual de runner self-hosted por repo — **substituído** pela frota Blacksmith;
- o reusable `usetheodev/theo/.github/workflows/build-publish.yml@develop` — **vendorizado**;
- `runs-on: [self-hosted, linux, x64]` — **substituído** pela label literal;
- `gh variable set DEV_HOST` e provisionamento de chave de deploy — **fora de contrato** para
  um repositório publicável.

Era o último lugar do repositório que ainda ensinava o padrão *push*: o workflow já estava
corrigido e travado por teste, e o documento continuava instruindo o contrário. Um documento
desatualizado sobre segurança não é neutro — ele é a instrução que a próxima pessoa segue.

---

*Fonte da verdade: os arquivos em `.github/workflows/`, os handlers em
`packages/api/src/server/handlers/` e o reconciliador em `theo-workspace/dev/theo-rag/`.
Este documento descreve o que eles fazem; quando divergirem, eles ganham.*
