/**
 * Dependency-integrity contract assertions for milestone v9-M0.
 *
 * These guard the decisions no compiler can enforce: the CI wiring that makes the two
 * packaging gates observable, and (from T1.1 onward) the package topology that keeps
 * `mcp -> sdk` as MCP's only edge.
 *
 * The workflow is asserted by an indentation-scoped block read rather than a YAML
 * parser: the v9-M0 plan introduces no new third-party dependency, and `packages/mcp`
 * has no YAML parser available (borrowing core's `js-yaml` would create exactly the
 * `mcp -> core` edge T1.1 exists to avoid).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CI_WORKFLOW = join(REPO_ROOT, '.github/workflows/ci.yml');

/**
 * Returns the lines of `jobs.<name>` — the job header plus every line indented deeper
 * than it, stopping at the next sibling job. Comment and blank lines are dropped so a
 * commented-out step can never satisfy an assertion.
 */
function jobBlock(workflow: string, name: string): string[] | null {
  const lines = workflow.split('\n');
  const headerIndex = lines.findIndex((l) => l === `  ${name}:`);
  if (headerIndex === -1) return null;
  const block: string[] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    const isBlank = line.trim() === '';
    const isComment = line.trim().startsWith('#');
    if (!isBlank && !isComment && !line.startsWith('    ')) break; // next sibling job
    if (!isBlank && !isComment) block.push(line);
  }
  return block;
}

const workflow = readFileSync(CI_WORKFLOW, 'utf8');

describe('CI declares the dependency-integrity gate as its own job', () => {
  it('declares a `dependencies` job that runs test:deps', () => {
    // Arrange
    const block = jobBlock(workflow, 'dependencies');

    // Assert
    expect(block).not.toBeNull();
    expect(block?.join('\n')).toContain('test:deps');
  });

  it('does not let the dependency job report green on failure', () => {
    // A `continue-on-error` gate reports success while broken — the documented
    // smoke-passes-while-broken anti-pattern this milestone exists to close.
    const block = jobBlock(workflow, 'dependencies');

    expect(block).not.toBeNull(); // an absent job must never satisfy this guard vacuously
    expect(block?.some((l) => l.includes('continue-on-error'))).toBe(false);
  });

  it('runs the dependency job on the self-hosted runner', () => {
    // GitHub-hosted minutes are billing-blocked org-wide: a job pinned to a hosted
    // runner never starts, and a never-started job is indistinguishable from a
    // passing one in several GitHub views.
    const block = jobBlock(workflow, 'dependencies') ?? [];
    const runsOn = block.find((l) => l.trim().startsWith('runs-on:'));

    expect(runsOn).toBeDefined();
    expect(runsOn).toContain('self-hosted');
  });
});
