/**
 * What reaches the public npm registry (#285).
 *
 * The SDK used to depend on `looprag`, the server package, and `publish-npm.yml` had `looprag`
 * in its matrix: the next release tag would have published the proprietary server source, and
 * every SDK install would have pulled it in. The public surface is three packages: the wire
 * contract, the SDK and the MCP server. The server ships only as a container image.
 *
 * The publish job sends one package at a time, contract first: the SDK manifest names a contract
 * version and the MCP manifest names an SDK version, so another order leaves a package on the
 * registry that nobody can install when a later one fails.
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
  readonly on: { readonly push?: { readonly branches?: readonly string[]; readonly tags?: readonly string[] } };
  readonly permissions?: Record<string, string>;
  readonly jobs: {
    readonly publish: {
      readonly if?: string;
      readonly environment?: string;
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

  it('leaves exactly the client packages publishable, under the license file of each', () => {
    const publishable = workspaceManifests().filter((m) => m.private !== true);
    expect(publishable.map((m) => m.name).sort()).toEqual([...PUBLIC_PACKAGES].sort());
    for (const m of publishable) expect(m.license, m.name).toBe('SEE LICENSE IN LICENSE');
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

  it('publishes the contract, then the SDK, then the MCP server, one at a time', () => {
    const published = [...publishCommands().matchAll(/^\s*publish (packages\/[\w-]+) /gm)].map((m) => m[1] ?? '');
    expect(published.map(manifestName)).toEqual(PUBLIC_PACKAGES);
  });

  it('publishes directly, with no stage that waits for a person', () => {
    const commands = publishCommands();
    expect(commands).toMatch(/npm publish "\$tarball"/);
    expect(commands).not.toMatch(/npm stage/);
    // Trusted publishing needs npm 11.5.1 or later, and Node 22 ships npm 10.
    expect(commands).toMatch(/npm install --global npm@11\.(1[5-9]|[2-9]\d)\.\d+/);
  });

  it('publishes from main only, through the npm environment', () => {
    // The trusted publisher of each package names this environment, and the environment admits
    // only main. A tag is not main, so a workflow started by a tag could never publish.
    const workflow = parseYamlSafely(readFileSync(PUBLISH_NPM, 'utf8')) as PublishWorkflow;
    expect(workflow.on.push).toEqual({ branches: ['main'] });
    expect(workflow.jobs.publish.environment).toBe(
      "${{ (github.event_name != 'workflow_dispatch' || !inputs.dry_run) && 'npm' || '' }}",
    );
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
    // has no such token and no npm credential, so there the job failed with E404 on the PUT
    // (runs 2326 and 2379). It now shows as skipped instead of red.
    const workflow = parseYamlSafely(readFileSync(PUBLISH_NPM, 'utf8')) as PublishWorkflow;
    expect(workflow.jobs.publish.if).toBe("${{ github.server_url == 'https://github.com' }}");
  });
});
