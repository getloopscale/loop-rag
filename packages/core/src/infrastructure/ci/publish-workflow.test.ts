/**
 * Contract of the VENDORED copy of `build-publish` (ROADMAP_CICD CM1).
 *
 * This test does not exercise the product: it guards a coupling between two CI files that
 * no compiler relates, and whose failure modes are silent and expensive:
 *
 *  - the copy disappears while the reference still points at it → the workflow dies at PARSE
 *    ("workflow was not found"), creating no job at all and with no visible error in the Actions tab;
 *  - the reference goes back to upstream with the copy forgotten in the repo → it diverges from the
 *    original forever, and nothing else warns;
 *  - cosign's `--certificate-identity-regexp` points at another repository → verification
 *    does not fail, it ACCEPTS a signature produced by that repo's workflow. It is the
 *    confused-deputy guard, and the copy came precisely from another repo.
 *
 * When `getloopscale/loop-runtime` migrates to `getloopscale`: delete `.github/workflows/build-publish.yml`,
 * give `uses:` back to the reusable and update this test IN THE SAME COMMIT. If one moves without the other,
 * this turns red, which is the point.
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
  test('the copy and the reference that points at it move together', () => {
    const publish = read(PUBLISH);
    const vendoredExists = existsSync(VENDORED);
    const usesLocal = publish.includes(LOCAL_REF);
    const usesUpstream = publish.includes(UPSTREAM_REF);

    expect(
      usesLocal || usesUpstream,
      'publish.yml delegates to no build-publish: the call was lost',
    ).toBe(true);
    expect(
      usesLocal && usesUpstream,
      'publish.yml references the copy AND upstream; exactly one must be active',
    ).toBe(false);

    if (usesLocal) {
      expect(
        vendoredExists,
        'publish.yml calls the vendored copy, but the file does not exist: the workflow dies at PARSE',
      ).toBe(true);
    }
    if (usesUpstream) {
      expect(
        vendoredExists,
        'publish.yml went back to the upstream reusable, but the copy stayed in the repo: delete it, it diverges in silence',
      ).toBe(false);
    }
  });

  test('the cosign identity points at THIS repository', () => {
    if (!existsSync(VENDORED)) return; // without a copy, upstream owns its own identity

    const vendored = read(VENDORED);
    expect(
      vendored.includes(EXPECTED_IDENTITY),
      `the copy does not pin the cosign identity to getloopscale/loop-rag`,
    ).toBe(true);

    for (const foreign of ['getloopscale/loop-mem', 'getloopscale/loop-mcp']) {
      expect(
        vendored.includes(`${foreign}/.github/workflows/build-publish`),
        `cosign identity still points at ${foreign}: a signature from that repo would be ACCEPTED here`,
      ).toBe(false);
    }
  });

  // REGRESSION 2026-07-28: the test above covered the side that PUSHES the image (the reusable), and the
  // deploy broke on the side that PULLS it. `docker-compose.deploy.yml` stayed on ghcr.io/getloopscale
  // and the job died with `403 Forbidden`, after the build had passed and published normally.
  //
  // Both sides must agree and nothing in the repo related them: the compose file and the workflow are
  // distinct files, with no compiler or type in common. A pull from the wrong namespace is not a
  // build error; it is a deploy that fails AFTER CI turns green.
  test('the deploy compose pulls from the SAME namespace the build publishes to', () => {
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
      'the deploy compose does not reference the image published at ghcr.io/getloopscale',
    ).toBe(true);
  });

  // M12/M13: the bootstrap token and fail-closed cross THREE files that nothing relates:
  // the workflow writes `.env` on the host, compose passes the env on to the container, and only then does
  // the code (`api-key-pg-verifier.ts` / `middleware/auth.ts`) read it. Writing to `.env` without passing it on
  // in compose is inert: `docker compose` uses `.env` for INTERPOLATION, not to inject the
  // variable into the container process. The deploy is green and bootstrap stays off.
  //
  // THE PAIRING IS THE POINT (loopmem precedent `7fb1aa5e`): mounting the key-minting surface
  // on a service that accepts requests WITHOUT a credential is a worse hole than the one fixed.
  // So the token can only exist together with fail-closed: both, or neither.
  test('the bootstrap admin reaches the container together with fail-closed', () => {
    const publish = read(PUBLISH);
    const compose = read(DEPLOY_COMPOSE);

    const activeLines = (src: string): string[] =>
      src.split('\n').filter((l) => !l.trimStart().startsWith('#'));

    const publishActive = activeLines(publish);
    const composeActive = activeLines(compose);

    // CM7/F3: WHO PROVISIONS THE SECRET CHANGED. While the deploy was push, the `deploy-dev` job
    // wrote the token into the host `.env` from `secrets.LOOPRAG_ADMIN_BOOTSTRAP_TOKEN`. With the
    // pull deploy the workflow does not touch the host, so the token is provisioned ONCE in `.env` by the
    // operator and the reconciler PRESERVES it (it only rewrites the three provenance keys, by a
    // surgical edit with an atomic swap: rewriting the whole file would destroy the secrets).
    //
    // So this test no longer asserts anything about the workflow writing the token: asserting that now
    // would lock in a contract that no longer exists. What still holds, and is what breaks in
    // silence if someone touches it, is the pass-through in compose.
    expect(
      publishActive.filter((l) => l.includes('LOOPRAG_ADMIN_BOOTSTRAP_TOKEN=${{ secrets')),
      'publish.yml writes the token to the host again: the deploy is pull; the workflow must not touch the host',
    ).toEqual([]);

    // The token is a SECRET (a value per deploy) → it comes from `.env` and compose has to pass it to the
    // `api` service (the worker has no HTTP surface).
    expect(
      composeActive.some((l) =>
        l.includes('LOOPRAG_ADMIN_BOOTSTRAP_TOKEN: ${LOOPRAG_ADMIN_BOOTSTRAP_TOKEN'),
      ),
      'docker-compose.deploy.yml does not pass LOOPRAG_ADMIN_BOOTSTRAP_TOKEN to the container. The host .env only interpolates, it does not inject: the deploy is green and the token never reaches the process',
    ).toBe(true);

    // Fail-closed is NOT a secret, it is an INVARIANT: literal in the versioned file, with no switch.
    // Every container that uses this override is on an exposed host: dev treated as production.
    expect(
      composeActive.some((l) => /^\s*LOOPRAG_REQUIRE_CREDENTIAL:\s*"true"\s*$/.test(l)),
      'docker-compose.deploy.yml does not pin a literal LOOPRAG_REQUIRE_CREDENTIAL: "true". Without it the deploy starts accepting requests WITHOUT a credential (collapse into the default owner Principal)',
    ).toBe(true);

    // No interpolated form anywhere: `${VAR:-true}` would let a `.env` with `=false`
    // reopen the surface with nothing failing, and `.env` is gitignored, written at runtime,
    // outside review. Same for writing the variable from the workflow: it would be a second source of truth.
    expect(
      composeActive.filter((l) => l.includes('${LOOPRAG_REQUIRE_CREDENTIAL')),
      'LOOPRAG_REQUIRE_CREDENTIAL appears interpolated in compose: that is a switch to turn fail-closed off through .env',
    ).toEqual([]);
    expect(
      publishActive.filter((l) => l.includes('LOOPRAG_REQUIRE_CREDENTIAL')),
      'the workflow writes LOOPRAG_REQUIRE_CREDENTIAL to .env: a second source of truth for an invariant that is already literal in compose',
    ).toEqual([]);
  });

  // CM7/F3: the deploy became PULL. The runbook (Step 7) forbids a publishable repo from carrying an IP,
  // path, user or SSH key; the contract between CI and the host becomes ONE thing only: the image
  // tag. A reconciler on the host converges to it every 5 min.
  //
  // This test exists because the regression would be SILENT in both directions: someone re-adds a
  // deploy job (and the key returns to the secrets with nobody noticing), or `publish` stops publishing
  // the image (and the host converges forever to the same stale tag, reporting green).
  test('publish PUBLISHES the image and does NOT deploy over SSH (F3: the deploy is pull)', () => {
    const publish = read(PUBLISH);
    const active = publish.split('\n').filter((l) => !l.trimStart().startsWith('#'));

    for (const forbidden of ['DEV_SSH_KEY', 'ssh-keyscan', 'DEV_DEPLOY_DIR', 'deploy-dev.sh']) {
      expect(
        active.filter((l) => l.includes(forbidden)),
        `publish.yml still references ${forbidden}: the deploy is push again, and the SSH key returns to the CI of a repo that will be public`,
      ).toEqual([]);
    }

    // Accepts BOTH forms of calling the reusable, the local copy and upstream
    // (`getloopscale/loop-runtime/...@ref`). Matching only the local one would make this guard blind
    // exactly in the commit that migrates the reference, which is when it matters most.
    expect(
      active.some((l) => /uses:\s*(\.\/\.github\/workflows\/|[\w-]+\/loop-runtime\/\.github\/workflows\/)build-publish\.yml/u.test(l)),
      'publish.yml stopped publishing the image: the host would converge forever to the same stale tag, reporting green',
    ).toBe(true);
  });

  test('the registry points at the destination namespace', () => {
    if (!existsSync(VENDORED)) return;

    const vendored = read(VENDORED);
    expect(vendored).toContain('default: "ghcr.io/getloopscale"');

    // Comments are ignored on purpose: the header EXPLAINS why the old namespace
    // does not work, and matching the whole file would flag the explanation itself as the defect.
    const offending = vendored
      .split('\n')
      .filter((l) => !l.trimStart().startsWith('#') && l.includes('ghcr.io/getloopscale'));
    expect(
      offending,
      'an active line still points at ghcr.io/getloopscale: a getloopscale run cannot push there (403)',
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
