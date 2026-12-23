/**
 * What reaches the public npm registry (#285).
 *
 * The SDK used to depend on `looprag`, the server package, and `publish-npm.yml` had `looprag`
 * in its matrix: the next release tag would have published the proprietary server source, and
 * every SDK install would have pulled it in. The public surface is three MIT packages: the wire
 * contract, the SDK and the MCP server. The server ships only as a container image.
 *
 * The publish job stages one package at a time, contract first: the SDK manifest names a
 * contract version and the MCP manifest names an SDK version, so staging out of order leaves a
 * package on the registry that nobody can install once it is approved.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const PUBLISH_NPM = join(REPO_ROOT, '.github/workflows/publish-npm.yml');
const PUBLIC_PACKAGES = ['looprag-contract', 'looprag', 'looprag-mcp'];

interface Manifest {
  readonly name: string;
  readonly private?: boolean;
  readonly license?: string;
  readonly dependencies?: Record<string, string>;
}

interface Step {
  readonly name?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
}

interface PublishWorkflow {
  readonly permissions?: Record<string, string>;
  readonly jobs: {
    readonly 'guard-release-on-main': { readonly if?: string };
    readonly publish: {
      readonly if?: string;
      readonly permissions?: Record<string, string>;
      readonly steps: readonly Step[];
    };
  };
}

function workspaceManifests(): Manifest[] {
  const dir = join(REPO_ROOT, 'packages');
  return readdirSync(dir).map(
    (entry) => JSON.parse(readFileSync(join(dir, entry, 'package.json'), 'utf8')) as Manifest,
  );
}

function publishJob(): PublishWorkflow['jobs']['publish'] {
  return (parseYamlSafely(readFileSync(PUBLISH_NPM, 'utf8')) as PublishWorkflow).jobs.publish;
}

describe('npm publish scope', () => {
  it('keeps the server package private', () => {
    const server = workspaceManifests().find((m) => m.name === 'looprag-core');
    expect(server?.private).toBe(true);
  });

  it('leaves exactly the MIT client packages publishable', () => {
    const publishable = workspaceManifests().filter((m) => m.private !== true);
    expect(publishable.map((m) => m.name).sort()).toEqual([...PUBLIC_PACKAGES].sort());
    for (const m of publishable) expect(m.license, m.name).toBe('MIT');
  });

  it('gives no publishable package a dependency on the server package', () => {
    for (const m of workspaceManifests().filter((x) => x.private !== true)) {
      expect(m.dependencies?.['looprag-core'], m.name).toBeUndefined();
    }
  });

  // The commands the publish job runs, without shell comments.
  function publishCommands(): string {
    return publishJob()
      .steps.map((step) => step.run ?? '')
      .join('\n')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
  }

  function manifestName(dir: string): string {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, dir, 'package.json'), 'utf8')) as Manifest;
    return manifest.name;
  }

  it('stages the contract, then the SDK, then the MCP server, one at a time', () => {
    const staged = [...publishCommands().matchAll(/^\s*stage (packages\/[\w-]+) /gm)].map((m) => m[1] ?? '');
    expect(staged.map(manifestName)).toEqual(PUBLIC_PACKAGES);
  });

  it('stages through `npm stage publish` and never runs `npm publish`', () => {
    // The trusted publishers on the three packages allow only staged publishing: each version
    // waits on npm until a maintainer approves it with a security key.
    const commands = publishCommands();
    expect(commands).toMatch(/npm stage publish "\$tarball"/);
    expect(commands).not.toMatch(/npm publish\s/);
    expect(commands).toMatch(/npm install --global npm@11\.(1[5-9]|[2-9]\d)\.\d+/);
  });

  it('authenticates through OIDC on the publish job only, never through a token', () => {
    // With `registry-url`, setup-node writes an npmrc whose auth line reads NODE_AUTH_TOKEN, and
    // the npm CLI prefers a token over OIDC.
    const workflow = parseYamlSafely(readFileSync(PUBLISH_NPM, 'utf8')) as PublishWorkflow;
    expect(workflow.permissions?.['id-token']).toBeUndefined();
    expect(workflow.jobs.publish.permissions?.['id-token']).toBe('write');
    for (const step of workflow.jobs.publish.steps) {
      expect(step.with?.['registry-url'], step.name ?? step.uses).toBeUndefined();
    }
    expect(publishCommands()).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN/);
  });

  it('publishes only on github.com, where npm trusted publishing can work (#301)', () => {
    // Trusted publishing trades a GitHub OIDC token for the right to publish. The company forge
    // has no such token and no npm credential, so on a forge tag the job failed with E404 on the
    // PUT (runs 2326 and 2379). The guard job stays unconditional; only the job that publishes
    // is gated, and on the forge it shows as skipped instead of red.
    const workflow = parseYamlSafely(readFileSync(PUBLISH_NPM, 'utf8')) as PublishWorkflow;
    expect(workflow.jobs.publish.if).toBe("${{ github.server_url == 'https://github.com' }}");
    expect(workflow.jobs['guard-release-on-main'].if).toBeUndefined();
  });
});
