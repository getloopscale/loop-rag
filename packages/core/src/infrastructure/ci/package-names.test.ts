// Artifacts take the product name joined to their role, and the main SDK takes the bare name:
// `looprag` is what a developer installs, `looprag-contract` and `looprag-mcp` say what they are.
// The SDK was `looprag-sdk` and the bare name belonged to the private server core, so the package
// a reader would type first was not the one they wanted.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const PACKAGES = resolve(REPO_ROOT, 'packages');

interface Manifest {
  name: string;
  private?: boolean;
}

const manifests = (): { dir: string; manifest: Manifest }[] =>
  readdirSync(PACKAGES)
    .filter((dir) => existsSync(resolve(PACKAGES, dir, 'package.json')))
    .map((dir) => ({
      dir,
      manifest: JSON.parse(readFileSync(resolve(PACKAGES, dir, 'package.json'), 'utf8')) as Manifest,
    }));

describe('package names', () => {
  test('the SDK is published under the bare product name', () => {
    expect(manifests().find(({ dir }) => dir === 'sdk')?.manifest.name).toBe('looprag');
  });

  test('every public package is looprag or looprag-{role}', () => {
    const published = manifests().filter(({ manifest }) => manifest.private !== true);
    expect(published.length).toBeGreaterThan(0);
    for (const { manifest } of published) {
      expect(manifest.name).toMatch(/^looprag(-[a-z]+)?$/u);
    }
  });

  test('no private package takes the bare name the SDK owns', () => {
    const privateNames = manifests()
      .filter(({ manifest }) => manifest.private === true)
      .map(({ manifest }) => manifest.name);
    expect(privateNames).not.toContain('looprag');
  });
});
