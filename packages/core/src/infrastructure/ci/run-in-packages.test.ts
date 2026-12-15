// scripts/run-in-packages.sh runs lint, typecheck and the suites of several packages in one job.
// One package that fails has to fail the job, and must not keep the next ones from running.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const SCRIPT = resolve(fileURLToPath(import.meta.url), '../../../../../../scripts/run-in-packages.sh');

describe('run-in-packages.sh', () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'run-in-packages-'));
    // Stand-in for `pnpm --filter <package> run <script>`: prints the call, fails for "broken".
    writeFileSync(join(bin, 'pnpm'), '#!/usr/bin/env bash\necho "ran $2 $4"\n[ "$2" != broken ]\n');
    chmodSync(join(bin, 'pnpm'), 0o755);
  });

  afterEach(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    spawnSync(SCRIPT, args, { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` } });

  test('runs the script in every package and passes when all of them pass', () => {
    const { status, stdout } = run('lint', 'first', 'second');
    expect(status).toBe(0);
    expect(stdout).toContain('ran first lint');
    expect(stdout).toContain('ran second lint');
  });

  test('fails when one package fails, names it, and still runs the next ones', () => {
    const { status, stdout } = run('test', 'broken', 'second');
    expect(status).toBe(1);
    expect(stdout).toContain('::error::broken: test failed');
    expect(stdout).toContain('ran second test');
  });

  test('refuses a call without a package, which would check nothing and pass', () => {
    expect(run('lint').status).toBe(2);
  });
});
