/**
 * What reaches the public npm registry (#285).
 *
 * The SDK used to depend on `looprag`, the server package, and `publish-npm.yml` had `looprag`
 * in its matrix: the next release tag would have published the proprietary server source, and
 * every SDK install would have pulled it in. The public surface is three MIT packages: the wire
 * contract, the SDK and the MCP server. The server ships only as a container image.
 *
 * The matrix runs one package at a time, contract first: the SDK manifest names a contract
 * version and the MCP manifest names an SDK version, so publishing out of order leaves a
 * package on the registry that nobody can install.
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

interface PublishWorkflow {
  readonly jobs: {
    readonly publish: {
      readonly strategy: {
        readonly 'max-parallel'?: number;
        readonly matrix: { readonly pkg: readonly { readonly name: string; readonly dir: string }[] };
      };
      readonly steps: readonly { readonly name?: string }[];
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

  it('publishes the contract, then the SDK, then the MCP server, one at a time', () => {
    const job = publishJob();
    expect(job.strategy.matrix.pkg.map((p) => p.name)).toEqual(PUBLIC_PACKAGES);
    expect(job.strategy['max-parallel']).toBe(1);
  });

  it('refuses to publish a package whose workspace dependencies are not on the registry yet', () => {
    const names = publishJob().steps.map((s) => s.name ?? '');
    const gate = names.indexOf('Require workspace dependencies on the registry');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(names.indexOf('Publish'));
  });
});
