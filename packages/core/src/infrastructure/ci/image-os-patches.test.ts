// The runtime stage patches its Alpine packages with `apk upgrade`, and that layer has to run
// on every publish. With nothing that changes between builds above it, BuildKit served the
// layer from the cache of an earlier build: run 2247 on the forge shipped busybox 1.37.0-r31
// and openssl 3.5.9 although Alpine had the fixed packages, and the Trivy gate refused the
// image (#290).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const read = (path: string): string => readFileSync(resolve(REPO_ROOT, path), 'utf8');

const runtimeStage = (): string[] =>
  (read('packages/api/Dockerfile').split(/^FROM\s/mu).at(-1) ?? '').split('\n');

const lineOf = (lines: string[], pattern: RegExp): number => lines.findIndex((line) => pattern.test(line));

describe('the runtime image gets the current Alpine security fixes on every publish', () => {
  test('the OS patch layer depends on a build arg that changes per run', () => {
    const lines = runtimeStage();
    const arg = lineOf(lines, /^ARG OS_PATCH_RUN\b/u);
    const upgrade = lineOf(lines, /^RUN\b.*\bapk upgrade --no-cache\b/u);
    expect(arg).toBeGreaterThanOrEqual(0);
    expect(upgrade).toBeGreaterThan(arg);
    expect(lines[upgrade]).toContain('${OS_PATCH_RUN}');
  });

  test('no apk upgrade runs before that build arg, where the cache would serve a stale layer', () => {
    const lines = runtimeStage();
    const arg = lineOf(lines, /^ARG OS_PATCH_RUN\b/u);
    expect(lines.slice(0, arg).some((line) => /\bapk upgrade\b/u.test(line))).toBe(false);
  });

  test('the publish passes a value unique to the run', () => {
    expect(read('.github/workflows/publish.yml')).toContain(
      'OS_PATCH_RUN=${{ github.run_id }}-${{ github.run_attempt }}',
    );
  });
});
