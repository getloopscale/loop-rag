/**
 * Contrato da cópia VENDORIZADA do `build-publish` (ROADMAP_CICD CM1).
 *
 * Este teste não exercita produto — ele guarda um acoplamento entre dois arquivos de CI que
 * nenhum compilador relaciona, e cujos modos de falha são silenciosos e caros:
 *
 *  - a cópia sumir com a referência ainda apontando para ela → o workflow morre no PARSE
 *    ("workflow was not found"), sem criar job algum e sem erro visível na aba Actions;
 *  - a referência voltar ao upstream com a cópia esquecida no repo → ela diverge do original
 *    para sempre, e nada mais avisa;
 *  - o `--certificate-identity-regexp` do cosign apontar para outro repositório → a verificação
 *    não falha, ela ACEITA assinatura produzida pelo workflow daquele repo. É o guard de
 *    confused-deputy, e a cópia veio justamente de outro repo.
 *
 * Quando `getloopscale/loop-runtime` migrar para `getloopscale`: apague `.github/workflows/build-publish.yml`,
 * devolva o `uses:` ao reusable e atualize este teste NO MESMO COMMIT. Se um andar sem o outro,
 * isto fica vermelho — que é o ponto.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const PUBLISH = resolve(REPO_ROOT, '.github/workflows/publish.yml');
const VENDORED = resolve(REPO_ROOT, '.github/workflows/build-publish.yml');
const DEPLOY_COMPOSE = resolve(REPO_ROOT, 'docker-compose.deploy.yml');

const LOCAL_REF = 'uses: ./.github/workflows/build-publish.yml';
const UPSTREAM_REF = 'uses: getloopscale/loop-runtime/.github/workflows/build-publish.yml';
const EXPECTED_IDENTITY =
  String.raw`^https://github\.com/getloopscale/loop-rag/\.github/workflows/build-publish\.yml@`;

const read = (p: string): string => readFileSync(p, 'utf8');

describe('vendored build-publish', () => {
  test('a cópia e a referência que aponta para ela andam juntas', () => {
    const publish = read(PUBLISH);
    const vendoredExists = existsSync(VENDORED);
    const usesLocal = publish.includes(LOCAL_REF);
    const usesUpstream = publish.includes(UPSTREAM_REF);

    expect(
      usesLocal || usesUpstream,
      'publish.yml não delega a build-publish algum — a chamada foi perdida',
    ).toBe(true);
    expect(
      usesLocal && usesUpstream,
      'publish.yml referencia a cópia E o upstream; exatamente uma deve estar ativa',
    ).toBe(false);

    if (usesLocal) {
      expect(
        vendoredExists,
        'publish.yml chama a cópia vendorizada, mas o arquivo não existe: o workflow morre no PARSE',
      ).toBe(true);
    }
    if (usesUpstream) {
      expect(
        vendoredExists,
        'publish.yml voltou ao reusable upstream, mas a cópia ficou no repo — apague-a, ela diverge em silêncio',
      ).toBe(false);
    }
  });

  test('o cosign identity aponta para ESTE repositório', () => {
    if (!existsSync(VENDORED)) return; // sem cópia, o upstream é dono da própria identidade

    const vendored = read(VENDORED);
    expect(
      vendored.includes(EXPECTED_IDENTITY),
      `a cópia não fixa a identidade cosign em getloopscale/loop-rag`,
    ).toBe(true);

    for (const foreign of ['getloopscale/loop-mem', 'getloopscale/loop-mcp']) {
      expect(
        vendored.includes(`${foreign}/.github/workflows/build-publish`),
        `identidade cosign ainda aponta para ${foreign} — assinatura daquele repo seria ACEITA aqui`,
      ).toBe(false);
    }
  });

  // REGRESSAO 2026-07-28: o teste acima cobria o lado que EMPURRA a imagem (o reusable), e o
  // deploy quebrou no lado que a PUXA. `docker-compose.deploy.yml` seguia em ghcr.io/getloopscale
  // e o job morreu com `403 Forbidden` — depois de o build ter passado e publicado normalmente.
  //
  // Os dois lados precisam concordar e nada no repo os relacionava: o compose e o workflow sao
  // arquivos distintos, sem compilador nem tipo em comum. Um pull do namespace errado nao e um
  // erro de build; e um deploy que falha DEPOIS de a CI ficar verde.
  test('o compose de deploy puxa do MESMO namespace que o build publica', () => {
    const compose = read(DEPLOY_COMPOSE);

    const stale = compose
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#') && l.includes('ghcr.io/getloopscale'));
    expect(
      stale,
      'o compose de deploy puxa de ghcr.io/getloopscale — o host recebe 403 e o deploy falha com a CI verde',
    ).toEqual([]);

    expect(
      compose.includes('ghcr.io/getloopscale/loop-rag'),
      'o compose de deploy nao referencia a imagem publicada em ghcr.io/getloopscale',
    ).toBe(true);
  });

  // M12/M13 — o token de bootstrap e o fail-closed atravessam TRES arquivos que nada relaciona:
  // o workflow escreve o `.env` no host, o compose repassa a env para o container, e so entao o
  // codigo (`api-key-pg-verifier.ts` / `middleware/auth.ts`) a le. Escrever no `.env` sem repassar
  // no compose e inerte: `docker compose` usa o `.env` para INTERPOLACAO, nao para injetar a
  // variavel no processo do container. O deploy fica verde e o bootstrap segue desligado.
  //
  // O PAREAMENTO E O PONTO (precedente loopmem `7fb1aa5e`): montar a superficie de cunhagem
  // de chaves num servico que aceita requisicao SEM credencial e um buraco pior que o corrigido.
  // Por isso o token so pode existir acompanhado do fail-closed — os dois, ou nenhum.
  test('o bootstrap admin chega ao container acompanhado do fail-closed', () => {
    const publish = read(PUBLISH);
    const compose = read(DEPLOY_COMPOSE);

    const activeLines = (src: string): string[] =>
      src.split('\n').filter((l) => !l.trimStart().startsWith('#'));

    const publishActive = activeLines(publish);
    const composeActive = activeLines(compose);

    const writesToken = publishActive.some((l) =>
      l.includes('LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN=${{ secrets.LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN }}'),
    );
    const writesFailClosed = publishActive.some((l) =>
      /^\s*LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true\s*$/.test(l),
    );

    expect(
      writesToken,
      'o job de deploy nao grava LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN no .env do host — o bootstrap fica desligado (bootstrapEnabled=false) e o primeiro admin key nunca pode ser cunhado',
    ).toBe(true);
    expect(
      writesFailClosed,
      'o job de deploy grava o token de bootstrap sem LOOPKNOWLEDGE_REQUIRE_CREDENTIAL=true — cunhagem de chaves montada sobre um servico que aceita requisicao sem credencial',
    ).toBe(true);

    // O compose tem de repassar AMBAS ao servico `api` (o worker nao tem superficie HTTP).
    for (const key of ['LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN', 'LOOPKNOWLEDGE_REQUIRE_CREDENTIAL']) {
      expect(
        composeActive.some((l) => l.includes(`${key}: \${${key}`)),
        `docker-compose.deploy.yml nao repassa ${key} ao container — o .env do host so interpola, nao injeta: o deploy fica verde e a variavel nunca chega ao processo`,
      ).toBe(true);
    }

    // Fail-closed sem default permissivo: `${VAR:-}` vazio faria parseRequireCredentialEnv
    // devolver false e reabriria o colapso no owner default sem que nada falhasse.
    expect(
      composeActive.some((l) =>
        l.includes('LOOPKNOWLEDGE_REQUIRE_CREDENTIAL: ${LOOPKNOWLEDGE_REQUIRE_CREDENTIAL:-true}'),
      ),
      'o default do compose para LOOPKNOWLEDGE_REQUIRE_CREDENTIAL nao e `true` — um .env sem a variavel volta ao modo aberto em silencio',
    ).toBe(true);
  });

  test('o registry aponta para o namespace de destino', () => {
    if (!existsSync(VENDORED)) return;

    const vendored = read(VENDORED);
    expect(vendored).toContain('default: "ghcr.io/getloopscale"');

    // Comentários são ignorados de propósito: o cabeçalho EXPLICA por que o namespace antigo
    // não serve, e casar o arquivo inteiro sinalizaria a própria explicação como o defeito.
    const offending = vendored
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#') && l.includes('ghcr.io/getloopscale'));
    expect(
      offending,
      'linha ativa ainda aponta para ghcr.io/getloopscale — um run de getloopscale não tem push lá (403)',
    ).toEqual([]);
  });
});
