// notify-failure.yml files the `ci-failure` issue on GitHub with the GitHub search API. On the
// company forge that API answers 404 and the workflow_run payload has no name, so every failed
// run there left a second failed run and filed nothing (#291).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { parseYamlSafely } from '../../domain/yaml/safe-yaml.js';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const WORKFLOW = resolve(REPO_ROOT, '.github/workflows/notify-failure.yml');

interface Workflow {
  jobs: Record<string, { if?: string }>;
}

const notifyCondition = (): string => {
  const workflow = parseYamlSafely(readFileSync(WORKFLOW, 'utf8')) as Workflow;
  return workflow.jobs['notify']?.if ?? '';
};

describe('notify-failure runs only where it can file the issue', () => {
  test('the job runs only on github.com', () => {
    expect(notifyCondition()).toContain("github.server_url == 'https://github.com'");
  });

  test('the job still runs only for a failed workflow', () => {
    expect(notifyCondition()).toContain("github.event.workflow_run.conclusion == 'failure'");
  });
});
