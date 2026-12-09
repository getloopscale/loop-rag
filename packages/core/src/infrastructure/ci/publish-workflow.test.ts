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

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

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

    // Every active GHCR reference must be the image the publish workflow pushes. A line that
    // names another owner or another image is the stale pull this test exists to catch.
    const stale = compose
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#') && l.includes('ghcr.io/'))
      .filter((l) => !l.includes('ghcr.io/getloopscale/looprag:'));
    expect(
      stale,
      'the deploy compose pulls a GHCR image other than ghcr.io/getloopscale/looprag: the host gets 403 or a stale image while CI stays green',
    ).toEqual([]);

    expect(
      compose.includes('ghcr.io/getloopscale/looprag'),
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

    // CM7/F3 — QUEM PROVISIONA O SEGREDO MUDOU. Enquanto o deploy era push, o job `deploy-dev`
    // gravava o token no `.env` do host a partir de `secrets.LOOPRAG_ADMIN_BOOTSTRAP_TOKEN`. Com o
    // deploy pull o workflow nao toca no host, entao o token e provisionado UMA VEZ no `.env` pelo
    // operador e o reconciliador o PRESERVA (ele so reescreve as tres chaves de proveniencia, por
    // edicao cirurgica com troca atomica — reescrever o arquivo inteiro destruiria os segredos).
    //
    // Por isso este teste nao afirma mais nada sobre o workflow gravar o token: afirmar isso agora
    // seria travar um contrato que deixou de existir. O que continua valendo — e e o que quebra em
    // silencio se alguem mexer — e o repasse pelo compose.
    expect(
      publishActive.filter((l) => l.includes('LOOPRAG_ADMIN_BOOTSTRAP_TOKEN=${{ secrets')),
      'publish.yml voltou a gravar o token no host — o deploy e pull; o workflow nao deve tocar no host',
    ).toEqual([]);

    // O token e um SEGREDO (valor por deploy) → vem do `.env` e o compose tem de repassa-lo ao
    // servico `api` (o worker nao tem superficie HTTP).
    expect(
      composeActive.some((l) =>
        l.includes('LOOPRAG_ADMIN_BOOTSTRAP_TOKEN: ${LOOPRAG_ADMIN_BOOTSTRAP_TOKEN'),
      ),
      'docker-compose.deploy.yml nao repassa LOOPRAG_ADMIN_BOOTSTRAP_TOKEN ao container — o .env do host so interpola, nao injeta: o deploy fica verde e o token nunca chega ao processo',
    ).toBe(true);

    // O fail-closed NAO e segredo, e um INVARIANTE: literal no arquivo versionado, sem manopla.
    // Todo container que usa este override esta num host exposto — dev tratado como producao.
    expect(
      composeActive.some((l) => /^\s*LOOPRAG_REQUIRE_CREDENTIAL:\s*"true"\s*$/.test(l)),
      'docker-compose.deploy.yml nao fixa LOOPRAG_REQUIRE_CREDENTIAL: "true" literal — sem ele o deploy sobe aceitando requisicao SEM credencial (colapso no Principal owner default)',
    ).toBe(true);

    // Nenhuma forma interpolada em lugar algum: `${VAR:-true}` deixaria um `.env` com `=false`
    // reabrir a superficie sem que nada falhasse, e o `.env` e gitignored, escrito em runtime,
    // fora de revisao. Idem gravar a variavel pelo workflow — seria uma segunda fonte de verdade.
    expect(
      composeActive.filter((l) => l.includes('${LOOPRAG_REQUIRE_CREDENTIAL')),
      'LOOPRAG_REQUIRE_CREDENTIAL aparece interpolado no compose — isso e uma manopla para desligar o fail-closed via .env',
    ).toEqual([]);
    expect(
      publishActive.filter((l) => l.includes('LOOPRAG_REQUIRE_CREDENTIAL')),
      'o workflow grava LOOPRAG_REQUIRE_CREDENTIAL no .env — segunda fonte de verdade para um invariante que ja e literal no compose',
    ).toEqual([]);
  });

  // CM7/F3 — o deploy virou PULL. O runbook (Passo 7) proibe que um repo publicavel carregue IP,
  // caminho, usuario ou chave SSH; o contrato entre o CI e o host passa a ser UMA coisa so: a tag
  // da imagem. Um reconciliador no host converge para ela a cada 5 min.
  //
  // Este teste existe porque a regressao seria SILENCIOSA nos dois sentidos: alguem re-adiciona um
  // job de deploy (e a chave volta aos secrets sem ninguem notar), ou o `publish` para de publicar
  // a imagem (e o host converge para sempre para a mesma tag parada, reportando verde).
  test('o publish PUBLICA a imagem e NAO faz deploy por SSH (F3 — deploy e pull)', () => {
    const publish = read(PUBLISH);
    const active = publish.split('\n').filter((l) => !l.trimStart().startsWith('#'));

    for (const forbidden of ['DEV_SSH_KEY', 'ssh-keyscan', 'DEV_DEPLOY_DIR', 'deploy-dev.sh']) {
      expect(
        active.filter((l) => l.includes(forbidden)),
        `publish.yml ainda referencia ${forbidden} — o deploy voltou a ser push, e a chave SSH volta ao CI de um repo que sera publico`,
      ).toEqual([]);
    }

    // Aceita as DUAS formas de chamar o reusable — a cópia local e a upstream
    // (`getloopscale/loop-runtime/...@ref`). Casar só a local faria este guard ficar cego
    // exatamente no commit que migra a referência, que é quando ele mais importa.
    expect(
      active.some((l) => /uses:\s*(\.\/\.github\/workflows\/|[\w-]+\/loop-runtime\/\.github\/workflows\/)build-publish\.yml/u.test(l)),
      'publish.yml deixou de publicar a imagem — o host convergiria para sempre para a mesma tag parada, reportando verde',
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

// The shared reusable is ANOTHER repository's file, so no compiler relates its declared
// inputs and permissions to what this caller passes and grants. GitHub refuses the whole
// workflow at startup, with zero jobs and no log, when either side disagrees: `attest:` was
// passed to a reusable that never declared it, and every publish from 2026-08-10 onward died
// that way (runs 31957750871, 31992231111, 32124486218). These tests pin the contract of the
// reusable revision this file calls, so the next drift is a red test instead of a silent
// month without images.
describe('shared build-publish contract', () => {
  // `getloopscale/loop-runtime/.github/workflows/build-publish.yml` at this revision.
  const REUSABLE_REVISION = 'cda8121b59a04fcda91bca79e30a67d129d6dc9b';
  const DECLARED_INPUTS = [
    'image',
    'dockerfile',
    'context',
    'registry',
    'build_args',
    'sign',
    'verify',
    'trivy',
    'dockerhub_image',
    'runner',
    'ecr_registry',
    'aws_role_arn',
  ];
  const DECLARED_SECRETS = [
    'GOMOD_SSH_KEY',
    'GOMOD_TOKEN',
    'DOCKERHUB_USERNAME',
    'DOCKERHUB_TOKEN',
    'FORGE_USERNAME',
    'FORGE_TOKEN',
  ];
  // The reusable's top-level `permissions:` at that revision. A caller granting less is
  // refused at startup (getloopscale/loop-runtime#436).
  const REQUIRED_PERMISSIONS: Record<string, string> = {
    contents: 'read',
    packages: 'write',
    'id-token': 'write',
    attestations: 'write',
  };

  interface Job {
    uses?: string;
    with?: Record<string, unknown>;
    secrets?: Record<string, unknown>;
    permissions?: Record<string, string>;
  }
  const imageJob = (): Job => {
    const doc = parseYamlSafely(read(PUBLISH)) as { jobs: Record<string, Job> };
    const job = Object.values(doc.jobs).find((j) => j.uses?.includes('/build-publish.yml'));
    expect(job, 'publish.yml has no job calling build-publish').toBeDefined();
    return job as Job;
  };

  test('calls the reusable revision whose contract this test pins', () => {
    expect(imageJob().uses).toBe(
      `getloopscale/loop-runtime/.github/workflows/build-publish.yml@${REUSABLE_REVISION}`,
    );
  });

  test('passes only inputs the reusable declares', () => {
    const passed = Object.keys(imageJob().with ?? {});
    expect(passed.filter((k) => !DECLARED_INPUTS.includes(k))).toEqual([]);
  });

  test('passes only secrets the reusable declares', () => {
    const passed = Object.keys(imageJob().secrets ?? {});
    expect(passed.filter((k) => !DECLARED_SECRETS.includes(k))).toEqual([]);
  });

  test('grants every permission the reusable asks for', () => {
    const granted = imageJob().permissions ?? {};
    for (const [scope, level] of Object.entries(REQUIRED_PERMISSIONS)) {
      expect(granted[scope], `the image job does not grant ${scope}: ${level}`).toBe(level);
    }
  });

  // getloopscale/loop-runtime#446 runs looprag from Amazon ECR by commit SHA. Both values are repository
  // variables so no account id is fixed in text; unset, the reusable skips ECR.
  test('publishes to Amazon ECR through the repository variables', () => {
    const inputs = imageJob().with ?? {};
    expect(inputs['ecr_registry']).toBe('${{ vars.ECR_REGISTRY }}');
    expect(inputs['aws_role_arn']).toBe('${{ vars.AWS_IMAGE_PUBLISH_ROLE_ARN }}');
  });

  // ECR holds exactly one repository for this service, named `looprag`, and it is the
  // image name the reusable appends to the registry.
  test('publishes the image under the ECR repository name', () => {
    expect(imageJob().with?.['image']).toBe('looprag');
  });
});

// GET /v1/version reads LOOPRAG_VERSION, LOOPRAG_GIT_SHA and LOOPRAG_BUILD_TIME
// (packages/api/src/server/handlers/version.ts). Without them every image answers `dev`, and
// loop-console's status page shows looprag with no provenance.
describe('the image reports the build it came from', () => {
  const runtimeStage = (): string =>
    readFileSync(resolve(REPO_ROOT, 'packages/api/Dockerfile'), 'utf8').split(/^FROM\s/mu).at(-1) ?? '';

  test.each(['LOOPRAG_VERSION', 'LOOPRAG_GIT_SHA', 'LOOPRAG_BUILD_TIME'])(
    'the runtime stage sets %s from the build arg of the same name',
    (name) => {
      expect(runtimeStage()).toMatch(new RegExp(`^ARG ${name}=`, 'mu'));
      expect(runtimeStage()).toMatch(new RegExp(`\\b${name}=\\$\\{${name}\\}`, 'u'));
    },
  );

  test('the publish passes the three, naming a branch build after its commit', () => {
    const text = readFileSync(PUBLISH, 'utf8');
    expect(text).toContain(
      "LOOPRAG_VERSION=${{ github.ref_type == 'tag' && github.ref_name || format('develop-{0}', github.sha) }}",
    );
    expect(text).toContain('LOOPRAG_GIT_SHA=${{ github.sha }}');
    expect(text).toContain('LOOPRAG_BUILD_TIME=');
  });
});
