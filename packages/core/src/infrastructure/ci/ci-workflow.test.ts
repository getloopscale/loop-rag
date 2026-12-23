// ci.yml is the gate publish.yml runs before it builds the image. Which packages it checks comes
// from .github/scripts/package_jobs.py, tested in package-jobs.test.ts.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const CI = resolve(REPO_ROOT, '.github/workflows/ci.yml');
const PUBLISH = resolve(REPO_ROOT, '.github/workflows/publish.yml');

interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, { uses?: string; needs?: string | string[]; if?: string; strategy?: { matrix?: { include?: string } } }>;
}

const workflow = (path: string): Workflow => parseYamlSafely(readFileSync(path, 'utf8')) as Workflow;

describe('ci.yml checks the packages the plan lists', () => {
  test('the matrix is the output of the plan, and only an explicit `false` skips it', () => {
    const packages = workflow(CI).jobs['packages'];
    expect(packages?.needs).toBe('plan');
    expect(packages?.strategy?.matrix?.include).toBe('${{ fromJSON(needs.plan.outputs.jobs) }}');
    expect(packages?.if).toBe("${{ needs.plan.outputs.any != 'false' }}");
  });

  test('the dependency and packaging gate runs whatever was proven', () => {
    const distribution = workflow(CI).jobs['distribution'];
    expect(distribution).toBeDefined();
    expect(distribution?.if).toBeUndefined();
    expect(distribution?.needs).toBeUndefined();
  });
});

describe('the suite runs once per develop push, as the gate of the image', () => {
  test('ci.yml runs only when called, so the same push does not run it twice', () => {
    expect(Object.keys(workflow(CI).on)).toEqual(['workflow_call']);
  });

  // A push that changes only Markdown or docs/ builds the same image again: three of the last 30
  // develop publishes (31 billed minutes) did that. Tags are not filtered by paths.
  test('publish.yml skips a develop push that changes only documentation', () => {
    const push = (workflow(PUBLISH).on['push'] ?? {}) as { 'paths-ignore'?: string[] };
    expect(push['paths-ignore']).toEqual(expect.arrayContaining(['**/*.md', 'docs/**']));
  });

  test('publish.yml calls ci.yml and the image job waits for it', () => {
    const jobs = workflow(PUBLISH).jobs;
    expect(jobs['gate']?.uses).toBe('./.github/workflows/ci.yml');
    const needs = jobs['image']?.needs;
    expect(Array.isArray(needs) ? needs : [needs]).toContain('gate');
    expect(jobs['image']?.if).toBe("${{ !cancelled() && needs.gate.result == 'success' }}");
  });
});
