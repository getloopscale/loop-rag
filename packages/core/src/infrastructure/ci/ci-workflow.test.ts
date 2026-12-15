// ci.yml is the gate publish.yml runs before it builds the image, and since 2026-12-11 it lists
// its packages by hand in the matrix. A list kept by hand drifts:
// a package added under packages/ and left out of the matrix would ship with no lint, typecheck or
// test at all, and every run would stay green. These tests make that drift fail here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const PACKAGES = resolve(REPO_ROOT, 'packages');
const CI = resolve(REPO_ROOT, '.github/workflows/ci.yml');
const PUBLISH = resolve(REPO_ROOT, '.github/workflows/publish.yml');

interface MatrixEntry {
  packages: string;
  static: boolean;
  tests: boolean;
}

interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, { uses?: string; needs?: string | string[]; strategy?: { matrix?: { include?: MatrixEntry[] } } }>;
}

const workflow = (path: string): Workflow => parseYamlSafely(readFileSync(path, 'utf8')) as Workflow;

const packageNames = (): string[] =>
  readdirSync(PACKAGES)
    .filter((dir) => existsSync(resolve(PACKAGES, dir, 'package.json')))
    .map((dir) => (JSON.parse(readFileSync(resolve(PACKAGES, dir, 'package.json'), 'utf8')) as { name: string }).name)
    .sort();

const namesWhere = (entry: (e: MatrixEntry) => boolean): string[] =>
  matrix().filter(entry).flatMap((e) => e.packages.split(' ')).sort();

const matrix = (): MatrixEntry[] => workflow(CI).jobs['packages']?.strategy?.matrix?.include ?? [];

describe('ci.yml checks every package', () => {
  test('every package under packages/ gets lint and typecheck, exactly once', () => {
    expect(namesWhere((e) => e.static)).toEqual(packageNames());
  });

  test('every package under packages/ runs its suite, exactly once', () => {
    expect(namesWhere((e) => e.tests)).toEqual(packageNames());
  });
});

describe('the suite runs once per develop push, as the gate of the image', () => {
  test('ci.yml runs only when called, so the same push does not run it twice', () => {
    expect(Object.keys(workflow(CI).on)).toEqual(['workflow_call']);
  });

  test('publish.yml calls ci.yml and the image job waits for it', () => {
    const jobs = workflow(PUBLISH).jobs;
    expect(jobs['gate']?.uses).toBe('./.github/workflows/ci.yml');
    const needs = jobs['image']?.needs;
    expect(Array.isArray(needs) ? needs : [needs]).toContain('gate');
  });
});
