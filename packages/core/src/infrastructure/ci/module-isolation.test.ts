// check_isolation.py stops a pull request that makes LoopRag need another LoopScale module. Each
// test plants one tie in a small repository and expects the check to name it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const SCRIPT = join(ROOT, '.github/scripts/check_isolation.py');

function check(root: string): { status: number; output: string } {
  try {
    return { status: 0, output: execFileSync('python3', [SCRIPT, root], { encoding: 'utf8' }) };
  } catch (error) {
    const { status, stdout } = error as { status: number; stdout: string };
    return { status, output: stdout };
  }
}

describe('check_isolation.py', () => {
  let root: string;
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const errors = (): string[] => check(root).output.split('\n').filter((line) => line.startsWith('::error'));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'isolation-'));
    write('packages/core/package.json', JSON.stringify({ name: 'looprag-core' }));
    write('packages/api/package.json', JSON.stringify({ name: 'looprag-api', dependencies: { 'looprag-core': 'workspace:*', hono: '^4' } }));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('this repository has no unknown tie', () => {
    expect(check(ROOT)).toMatchObject({ status: 0 });
  });

  test.each([
    ['an image in compose', 'docker-compose.yaml', 'services:\n  db:\n    image: ghcr.io/getloopscale/loopdb:1.0.0\n', 'getloopscale/loopdb'],
    ['a base image', 'packages/api/Dockerfile', 'FROM ghcr.io/getloopscale/loop-base:1 AS builder\n', 'getloopscale/loop-base'],
    ['a reusable workflow', '.github/workflows/ci.yml', 'jobs:\n  a:\n    uses: getloopscale/loop-runtime/.github/workflows/x.yml@main\n', 'getloopscale/loop-runtime'],
    ['an action', '.github/actions/a/action.yml', 'runs:\n  steps:\n    - uses: getloopscale/loop-actions/setup@v1\n', 'getloopscale/loop-actions'],
    ['a package', 'packages/sdk/package.json', JSON.stringify({ name: 'looprag', dependencies: { loopzero: '^1' } }), 'loopzero'],
    ['a scoped package', 'package.json', JSON.stringify({ name: 'root', devDependencies: { '@loopscale/ui': '^1' } }), '@loopscale/ui'],
  ])('refuses %s of another module', (_name, path, content, module) => {
    write(path, content);
    expect(check(root).status).toBe(1);
    expect(errors()).toContainEqual(expect.stringContaining(`${path} needs ${module}.`));
  });

  test('accepts its own image, public images, and other modules named in comments', () => {
    write('docker-compose.yaml', '# replaced ghcr.io/getloopscale/loopdb\nservices:\n  a:\n    image: ghcr.io/getloopscale/looprag:1\n  b:\n    image: pgvector/pgvector:pg19 # not getloopscale/loopdb\n');
    expect(errors().filter((line) => !line.includes('no longer needs'))).toEqual([]);
  });

  test('refuses a known tie that is gone, so the list of exceptions only shrinks', () => {
    expect(errors()).toContainEqual(expect.stringContaining('no longer needs getloopscale/loop-runtime'));
  });
});
