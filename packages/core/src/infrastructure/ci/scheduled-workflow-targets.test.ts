// A workflow that watches an environment the platform does not run fails on every schedule and
// teaches everyone to ignore red. dev-version-drift.yml checked a "dev host" that no longer
// answers, and on the company forge it failed every hour for lack of DEV_HOST (#205). It comes
// back, aimed at a real environment, when one exists.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const WORKFLOWS = resolve(REPO_ROOT, '.github/workflows');

interface Workflow {
  name?: string;
  on?: { workflow_run?: { workflows?: string[] } };
}
const load = (file: string): Workflow =>
  parseYamlSafely(readFileSync(resolve(WORKFLOWS, file), 'utf8')) as Workflow;

describe('workflow targets', () => {
  test('no workflow checks the retired dev host (#205)', () => {
    expect(existsSync(resolve(WORKFLOWS, 'dev-version-drift.yml'))).toBe(false);
    for (const file of readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f))) {
      expect(readFileSync(resolve(WORKFLOWS, file), 'utf8'), file).not.toContain('vars.DEV_HOST');
    }
  });

  test('every workflow notify-failure watches exists', () => {
    const names = new Set(
      readdirSync(WORKFLOWS)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => load(f).name),
    );
    const watched = load('notify-failure.yml').on?.workflow_run?.workflows ?? [];
    expect(watched.length).toBeGreaterThan(0);
    for (const name of watched) {
      expect(names.has(name), `notify-failure watches "${name}"`).toBe(true);
    }
  });
});
