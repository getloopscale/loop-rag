/**
 * Couplings of the image publish that no compiler relates: what publish.yml pushes, what the
 * deploy compose pulls, and what the Dockerfile and GET /v1/version read.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const PUBLISH = resolve(REPO_ROOT, '.github/workflows/publish.yml');
const DEPLOY_COMPOSE = resolve(REPO_ROOT, 'docker-compose.deploy.yml');

const read = (p: string): string => readFileSync(p, 'utf8');

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}
const imageSteps = (): Step[] =>
  (parseYamlSafely(read(PUBLISH)) as { jobs: { image: { steps: Step[] } } }).jobs.image.steps;

describe('image publish', () => {
  // REGRESSION 2026-07-28: the push went to the right place and the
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

    expect(
      imageSteps().some((step) => step.uses?.startsWith('docker/build-push-action@') && step.with?.['push'] === true),
      'publish.yml stopped publishing the image: the host would converge forever to the same stale tag, reporting green',
    ).toBe(true);
  });

  // The scan only protects what it scanned: it comes before the push, stops the job, and both
  // builds take the same Dockerfile and arguments.
  test('nothing is pushed before the scan passes, and the scanned image is the published one', () => {
    const steps = imageSteps();
    const scan = steps.findIndex((step) => step.uses?.startsWith('aquasecurity/trivy-action@'));
    const builds = steps.filter((step) => step.uses?.startsWith('docker/build-push-action@'));
    const push = steps.findIndex((step) => step.with?.['push'] === true);

    expect(scan).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(scan);
    expect(steps[scan]).toMatchObject({ with: { 'exit-code': '1', severity: 'CRITICAL,HIGH' } });
    expect(steps[scan]).not.toHaveProperty('if');
    expect(steps[scan]).not.toHaveProperty('continue-on-error');
    expect(builds).toHaveLength(2);
    for (const key of ['context', 'file', 'build-args']) {
      expect(builds[0]?.with?.[key]).toBe(builds[1]?.with?.[key]);
    }
  });

  test('the published image has an SBOM and provenance, and is signed and verified', () => {
    const steps = imageSteps();
    const push = steps.findIndex((step) => step.with?.['push'] === true);
    expect(steps[push]).toMatchObject({ with: { sbom: true, provenance: 'mode=max' } });
    const after = steps.slice(push + 1).map((step) => step.run ?? '');
    expect(after.some((run) => run.includes('cosign sign --yes "${IMAGE}@${DIGEST}"'))).toBe(true);
    expect(after.some((run) => run.includes('--certificate-identity "${GITHUB_SERVER_URL}/${GITHUB_WORKFLOW_REF}"'))).toBe(true);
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

describe('the copy into production ECR', () => {
  // The single host production pulls looprag from production's ECR
  // (getloopscale/loop-runtime#1910): GHCR keeps the image private. The mirror-prod job copies
  // the published digest there with .github/scripts/mirror_image.py, written into this workflow
  // because this repository takes no action from another LoopScale module (check_isolation.py).
  // The role it assumes trusts only the prod-registry environment of this repository, so a copy
  // from a job outside it, or before `image` published, fails.
  interface MirrorJob {
    needs?: string[] | string;
    if?: string;
    environment?: string;
    permissions?: Record<string, string>;
    env?: Record<string, string>;
    steps?: Step[];
  }
  const mirrorJob = (): MirrorJob | undefined =>
    (parseYamlSafely(read(PUBLISH)) as { jobs: Record<string, MirrorJob> }).jobs['mirror-prod'];

  test('runs after image, on develop and v* tags only, in the prod-registry environment', () => {
    const mirror = mirrorJob();
    expect(mirror, 'publish.yml has no mirror-prod job').toBeDefined();
    expect(mirror!.needs).toEqual(['image']);
    expect(mirror!.if).toContain("github.ref == 'refs/heads/develop' || startsWith(github.ref, 'refs/tags/v')");
    expect(mirror!.environment).toBe('prod-registry');
    expect(mirror!.permissions).toEqual({ contents: 'read', packages: 'read', 'id-token': 'write' });
  });

  test('assumes the looprag pusher role and copies into its repository with the checked script', () => {
    const mirror = mirrorJob()!;
    const role = mirror.steps?.find((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials@'));
    expect(role?.with?.['role-to-assume']).toBe(
      'arn:aws:iam::303316376572:role/loopscale/loop-runtime-prod-host/loop-runtime-prod-host-looprag-image-pusher',
    );
    expect(mirror.env?.['ECR_REPOSITORY']).toBe('loop-runtime-prod-host/looprag');
    const copy = mirror.steps?.find((s) => s.run?.includes('mirror_image.py copy'));
    expect(copy?.run).toContain('python3 .github/scripts/mirror_image.py copy "ghcr.io/$OWNER/looprag:$tag" "$ECR_REGISTRY/$ECR_REPOSITORY:$tag"');
    const crane = mirror.steps?.find((s) => s.run?.includes('go-containerregistry'));
    expect(crane?.run, 'crane must be checked against its pinned checksum').toContain('sha256sum -c -');
  });
});
