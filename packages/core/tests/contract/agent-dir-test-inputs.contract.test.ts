/**
 * Repository-shape contract: no test reads a file under `.claude/` (#210).
 *
 * `.claude/` is the agent's tooling directory. It is never versioned, so a test that reads
 * from it passes on the machine that has the file and fails on a clean checkout with a bare
 * ENOENT. That happened three times: the ADRs and the row-count baseline (#209, fixed by
 * moving them to `docs/`), and the v8-m3 gate that read an untracked roadmap and two audits
 * (#240).
 *
 * The only exceptions are fixtures copied from third-party reference clones, which are too
 * large or not ours to version. Each one sits behind `existsSync` and `skipIf`, so it runs
 * where the clone exists and is skipped elsewhere; the second test holds that guard.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const PACKAGES = join(REPO_ROOT, 'packages');
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.turbo', 'coverage']);
const TEST_FILE = /\.(test|spec)\.tsx?$/u;

/** Third-party reference fixtures, read only behind an existsSync + skipIf guard. */
const GUARDED_REFERENCE_FIXTURES = new Set([
  'packages/core/tests/integration/loaders/pdf-layout.integration.test.ts',
  'packages/core/eval/datasets/v8-scale/build-2wiki-slice.test.ts',
  'packages/core/eval/datasets/v8-scale/global-questions.test.ts',
]);

function testFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIPPED_DIRS.has(name)) return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return testFiles(full);
    return TEST_FILE.test(name) ? [full] : [];
  });
}

/** Lines that name a `.claude/` path in code, leaving comments out. */
function agentDirReads(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    // Drop a trailing `// comment` so a note after the code does not count as a read.
    .map((line, i) => ({ line: line.replace(/\s\/\/\s.*$/u, '').trim(), n: i + 1 }))
    .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('/*'))
    .filter(({ line }) => /['"`][^'"`]*\.claude\//u.test(line))
    .map(({ n }) => `${relative(REPO_ROOT, file)}:${String(n)}`);
}

describe('test inputs outside the agent directory (#210)', () => {
  const files = testFiles(PACKAGES);

  it('finds the test files of every package', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('reads no agent-directory path outside the guarded reference fixtures', () => {
    const reads = files
      .filter((file) => !GUARDED_REFERENCE_FIXTURES.has(relative(REPO_ROOT, file)))
      .flatMap(agentDirReads);
    expect(reads).toEqual([]);
  });

  it('guards every reference fixture with existsSync and skipIf', () => {
    const unguarded = [...GUARDED_REFERENCE_FIXTURES].filter((rel) => {
      const text = readFileSync(join(REPO_ROOT, rel), 'utf8');
      return !(text.includes('existsSync(') && text.includes('.skipIf('));
    });
    expect(unguarded).toEqual([]);
  });
});
