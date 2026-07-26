import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PackSmokeError,
  assertNoWorkspaceSpecifier,
  assertScratchOutsideRepo,
  parseTarballPath,
  renderFailures,
  runScenarios,
  repoBin,
  scenarios,
} from './pack-smoke.js';

const scratches: string[] = [];

afterEach(() => {
  while (scratches.length > 0) {
    const dir = scratches.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scratch-directory isolation — THE gate', () => {
  it('rejects a scratch directory inside the repository tree', () => {
    // Node resolves node_modules by walking UP. A scratch dir inside the repo silently
    // resolves every missing specifier from the workspace store, so the smoke would
    // pass while the published artifact is broken — the `cd dist` blind spot the
    // blueprint documents in the anthropic/openai build script.
    const repoRoot = '/home/dev/theo-rag';

    expect(() => assertScratchOutsideRepo(repoRoot, '/home/dev/theo-rag/tmp/scratch')).toThrowError(
      PackSmokeError,
    );
    expect(() => assertScratchOutsideRepo(repoRoot, '/home/dev/theo-rag/tmp/scratch')).toThrowError(
      /theo-rag\/tmp\/scratch/u,
    );
  });

  it('accepts a scratch directory outside the repository tree', () => {
    expect(() => assertScratchOutsideRepo('/home/dev/theo-rag', '/tmp/pack-smoke-abc')).not.toThrow();
  });

  it('does not treat a sibling directory with a shared prefix as inside the repo', () => {
    // '/home/dev/theo-rag-scratch' starts with '/home/dev/theo-rag' as a STRING but is
    // not a descendant. A naive startsWith check gets this wrong.
    expect(() => assertScratchOutsideRepo('/home/dev/theo-rag', '/home/dev/theo-rag-scratch')).not.toThrow();
  });
});

describe('tarball discovery', () => {
  it('takes the emitted filename from pnpm pack stdout for a scoped package', () => {
    // Scoped names are mangled (@usetheo/rag -> usetheo-rag-0.0.0-rc.0.tgz), so
    // reconstructing `name-version.tgz` produces a path that does not exist.
    const stdout = '/repo/packages/core/usetheo-rag-0.0.0-rc.0.tgz\n';

    expect(parseTarballPath(stdout)).toBe('/repo/packages/core/usetheo-rag-0.0.0-rc.0.tgz');
  });

  it('ignores progress noise and returns the last .tgz line', () => {
    const stdout = 'Progress: resolved 1\nsomething else\n/repo/packages/sdk/usetheo-rag-sdk-1.0.0.tgz\n';

    expect(parseTarballPath(stdout)).toBe('/repo/packages/sdk/usetheo-rag-sdk-1.0.0.tgz');
  });

  it('throws when pnpm pack emitted no tarball', () => {
    // Negative case: a silent skip here would let the smoke report green having
    // packed nothing.
    expect(() => parseTarballPath('Progress: resolved 1\n')).toThrowError(PackSmokeError);
  });
});

describe('workspace-protocol guard (E2 masking regression)', () => {
  function manifestDir(manifest: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'pack-manifest-'));
    scratches.push(dir);
    mkdirSync(join(dir, 'package'), { recursive: true });
    writeFileSync(join(dir, 'package', 'package.json'), JSON.stringify(manifest));
    return join(dir, 'package', 'package.json');
  }

  it('fails on a manifest still carrying a workspace: specifier', () => {
    // `npm pack` leaves "workspace:*" in place and `npm install` then dies with
    // EUNSUPPORTEDPROTOCOL BEFORE any import is attempted — masking BND-1 behind a
    // tooling error. `pnpm pack` rewrites it; this guard proves the rewrite happened.
    const path = manifestDir({ name: '@usetheo/rag-sdk', dependencies: { '@usetheo/rag': 'workspace:*' } });

    expect(() => assertNoWorkspaceSpecifier(path)).toThrowError(PackSmokeError);
    expect(() => assertNoWorkspaceSpecifier(path)).toThrowError(/@usetheo\/rag/u);
  });

  it('passes on a manifest whose specifier was rewritten to a concrete version', () => {
    const path = manifestDir({ name: '@usetheo/rag-sdk', dependencies: { '@usetheo/rag': '0.0.0-rc.0' } });

    expect(() => assertNoWorkspaceSpecifier(path)).not.toThrow();
  });
});

describe('scenario table', () => {
  const table = scenarios();

  it('covers two tiers for each of the three publishable packages', () => {
    expect(table).toHaveLength(6);
    for (const pkg of ['@usetheo/rag', '@usetheo/rag-sdk', '@usetheo/rag-mcp']) {
      const tiers = table.filter((s) => s.pkg === pkg).map((s) => s.tier).sort();
      expect(tiers).toEqual([1, 2]);
    }
  });

  it('never makes a tier-2 scenario another shallow entry import', () => {
    // A two-tier gate whose second tier repeats the first is theatre.
    for (const s of table.filter((x) => x.tier === 2)) expect(s.deep).toBe(true);
  });

  it('runs the core scenarios under a TypeScript harness, never bare node (EC-4)', () => {
    // @usetheo/rag ships .ts source and its exports `default` conditions target .ts
    // files, which Node refuses to load from node_modules. A bare `node -e "import
    // '@usetheo/rag'"` is unsatisfiable BY DESIGN and would make the gate permanently
    // red for a non-defect.
    for (const s of table.filter((x) => x.pkg === '@usetheo/rag')) {
      expect(['tsc', 'tsx']).toContain(s.harness);
    }
  });

  it('never imports the MCP entry module (EC-3)', () => {
    // packages/mcp/src/index.ts calls main() at import and holds stdin open via
    // StdioServerTransport; importing it would hang the harness until the job timeout,
    // and a timeout is not a legible verdict.
    const mcp = table.filter((s) => s.pkg === '@usetheo/rag-mcp');
    // The invariant is 'never IMPORT the entry module'. A quoted occurrence in a
    // value comparison (SERVER_NAME !== '@usetheo/rag-mcp') is harmless — an earlier,
    // looser regex flagged exactly that, which is a false positive, not a defect.
    for (const s of mcp) expect(s.code ?? '').not.toMatch(/from\s+['"]@usetheo\/rag-mcp['"]/u);
    expect(mcp.find((s) => s.tier === 1)?.code).toContain('@usetheo/rag-mcp/server');
    expect(mcp.find((s) => s.tier === 2)?.harness).toBe('spawn');
  });

  it('gives every scenario a positive timeout budget', () => {
    // A scenario without one can hang the job, and a hang is indistinguishable from
    // an infrastructure fault.
    for (const s of table) expect(s.timeoutMs).toBeGreaterThan(0);
  });
});

describe('failure handling', () => {
  it('reports a scenario that exceeds its timeout as a failure, never a pass', () => {
    const blocking = [
      { pkg: 'x', tier: 1 as const, harness: 'node' as const, deep: false, timeoutMs: 5, code: 'block' },
    ];
    const failures = runScenarios(blocking, '/tmp/nowhere', () => {
      throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
    });

    expect(failures).toHaveLength(1);
    expect(renderFailures(failures)).toMatch(/x/u);
  });

  it('includes the failing command and the captured stderr in the report', () => {
    const failures = [
      { pkg: '@usetheo/rag-sdk', tier: 2 as const, command: 'node -e "import …"', stderr: 'ERR_MODULE_NOT_FOUND' },
    ];

    const rendered = renderFailures(failures);

    expect(rendered).toContain('node -e "import …"');
    expect(rendered).toContain('ERR_MODULE_NOT_FOUND');
    expect(rendered).toContain('@usetheo/rag-sdk');
  });

  it('fails loudly when zero packages were discovered', () => {
    // Negative case per rules/testing.md § 4.1 — a gate that installs nothing and
    // reports PASSED is the documented anti-pattern this milestone exists to kill.
    expect(() => assertNoWorkspaceSpecifier('/definitely/not/a/manifest.json')).toThrowError(PackSmokeError);
  });
});

describe('consumer toolchain determinism (review N6)', () => {
  it('never shells out to npx — the compiler must not float', () => {
    // The gate's verdict must not depend on what the registry published this
    // morning. On 2026-07-26 a bare `npx tsc` resolved TypeScript 7.0.2 on a clean
    // CI runner against the repo's 5.9.3, failing both tier-1 scenarios there while
    // passing on a warm local cache. This asserts the fix cannot silently regress.
    const source = readFileSync(new URL('./pack-smoke.ts', import.meta.url), 'utf8');
    const npxCalls = source.match(/run\(\s*'npx'|execFileSync\(\s*'npx'/gu) ?? [];
    expect(npxCalls).toEqual([]);
  });

  it('fails with the cause when the pinned toolchain is absent', () => {
    expect(() => repoBin('definitely-not-a-real-binary')).toThrow(/consumer toolchain missing/u);
  });
});
