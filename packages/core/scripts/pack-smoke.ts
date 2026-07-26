/**
 * Pack -> clean-install -> two-tier import smoke — the SECONDARY gate of v9-M0 (ADR D1).
 *
 * `check-dependencies.ts` is the primary gate, but a static AST walk cannot RUN code.
 * T1.3 deliberately introduced three `await import()` call sites, so the false-negative
 * window is open exactly where this milestone wrote new code. Only a gate that actually
 * installs the packed artifact outside the workspace and executes it closes that window.
 *
 * Design constraints, each measured rather than assumed:
 *  - `pnpm pack`, NEVER `npm pack`: npm leaves `workspace:*` in the tarball manifest and
 *    `npm install` then dies with EUNSUPPORTEDPROTOCOL before any import runs, masking
 *    the very defect this gate exists to catch (blueprint E2/E3, ADR D6).
 *  - The scratch directory MUST live outside the repository tree: Node resolves
 *    node_modules by walking UP, so a scratch dir inside the repo silently resolves
 *    every missing specifier from the workspace store and the gate passes while broken.
 *  - `@usetheo/rag` ships `.ts` SOURCE, so its consumer contract is a TYPECHECK, not a
 *    bare Node import (EC-4).
 *  - `@usetheo/rag-mcp`'s entry module boots a stdio server at import, so it is never
 *    imported — tier 1 targets the non-booting `/server` subpath and tier 2 spawns the
 *    bin with a bounded timeout (EC-3).
 *
 * Every scenario carries a timeout; a scenario that exceeds it is a FAILURE with the
 * elapsed budget reported, never a hang (a hang is indistinguishable from an
 * infrastructure fault, which is not a legible verdict).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { discoverPublishablePackages, findWorkspaceRoot } from './check-dependencies.js';

/** Typed failure so every abort names what went wrong instead of surfacing a bare stack. */
export class PackSmokeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PackSmokeError';
  }
}

export type Harness = 'node' | 'tsc' | 'tsx' | 'spawn';

/**
 * The consumer toolchain comes from the REPO's own node_modules, by absolute path.
 *
 * It used to run through bare `npx tsc` / `npx tsx`. The scratch dir lives outside the
 * repository (by design — see assertScratchOutsideRepo), so npx has no local
 * node_modules to resolve from and fetches the LATEST published version instead. That
 * made the gate non-deterministic and network-dependent: a warm-cache developer machine
 * typechecked under one compiler while a clean CI runner fetched another. On 2026-07-26
 * that divergence was TypeScript **7.0.2** in CI versus **5.9.3** in the repo — a major
 * gap that failed both tier-1 scenarios in CI while passing locally.
 *
 * Installing the toolchain INTO the scratch was tried and rejected: the `--no-optional`
 * variant strips optional deps, and `tsx` -> `esbuild` needs its platform binary, so the
 * install died in esbuild's postinstall. Running the repo's binaries with `cwd: scratch`
 * keeps module resolution in the scratch tree (Node resolves from the importing FILE,
 * which lives there) while the COMPILER stays pinned to what this repo develops against —
 * which is also the honest semantic: "do our published types work for a consumer on the
 * TypeScript we claim to support?"
 */
export function repoBin(name: string): string {
  const bin = fileURLToPath(new URL(`../node_modules/.bin/${name}`, import.meta.url));
  if (!existsSync(bin)) {
    // Fail with the CAUSE, not a bare ENOENT from execFileSync surfacing inside a
    // catch that would misreport it as a scenario failure — i.e. as "the published
    // package is broken" when the truth is "the toolchain is missing".
    throw new PackSmokeError(
      `consumer toolchain missing: ${bin}. The gate runs the repo's own pinned ` +
        `binaries (never npx — see the note above). Run \`pnpm install\` in packages/core.`,
    );
  }
  return bin;
}

export interface Scenario {
  readonly pkg: string;
  readonly tier: 1 | 2;
  readonly harness: Harness;
  /** True when the scenario drives a deep subtree rather than repeating the entry import. */
  readonly deep: boolean;
  readonly timeoutMs: number;
  readonly code?: string;
}

export interface Failure {
  readonly pkg: string;
  readonly tier: 1 | 2;
  readonly command: string;
  readonly stderr: string;
}

/**
 * Rejects a scratch path that is a DESCENDANT of the repository root.
 *
 * Uses a path-relative check rather than `startsWith`: `/x/theo-rag-scratch` shares a
 * string prefix with `/x/theo-rag` but is not inside it.
 */
export function assertScratchOutsideRepo(repoRoot: string, scratch: string): void {
  const rel = relative(resolve(repoRoot), resolve(scratch));
  const inside = rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !/^[a-zA-Z]:/u.test(rel);
  if (inside) {
    throw new PackSmokeError(
      `scratch directory must live outside the repository tree, got ${scratch}. ` +
        'Node resolves node_modules by walking up, so an in-repo scratch dir would ' +
        'resolve every specifier from the workspace store and pass while broken.',
    );
  }
}

/** Takes the emitted filename from `pnpm pack` stdout — scoped names are mangled. */
export function parseTarballPath(stdout: string): string {
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.endsWith('.tgz'));
  const last = lines.at(-1);
  if (last === undefined || last === '') {
    throw new PackSmokeError(`pnpm pack produced no tarball. stdout was:\n${stdout}`);
  }
  return last;
}

/** Proves the package manager rewrote every `workspace:` specifier to a real version. */
export function assertNoWorkspaceSpecifier(manifestPath: string): void {
  if (!existsSync(manifestPath)) {
    throw new PackSmokeError(`no manifest to verify at ${manifestPath} — nothing was packed`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
    string,
    Record<string, string> | undefined
  >;
  for (const block of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(manifest[block] ?? {})) {
      if (typeof range === 'string' && range.startsWith('workspace:')) {
        throw new PackSmokeError(
          `${manifestPath}: ${block}.${name} is still "${range}". ` +
            'Use `pnpm pack`, never `npm pack` — npm does not rewrite the workspace protocol.',
        );
      }
    }
  }
}

const CORE_CONSUMER = `
import { CONNECTOR_PROVIDERS } from '@usetheo/rag/contract/connector';
import type { ConnectorProvider } from '@usetheo/rag/contract';
const p: ConnectorProvider = 'jira';
if (!CONNECTOR_PROVIDERS.includes(p)) throw new Error('core deep subpath lost a provider');
`;

const SDK_CONSUMER = `
import { RagClient, type RetrievalParams } from '@usetheo/rag-sdk';
const c = new RagClient({ apiKey: 'sk-x' });
if (c === undefined) throw new Error('sdk entry did not construct');
export type _P = RetrievalParams;
`;

/**
 * The six scenarios: two tiers per publishable package. Tier 1 proves the entry
 * resolves; tier 2 drives a DEEP path, so a shallow check cannot pass a broken subtree.
 */
export function scenarios(): Scenario[] {
  return [
    // @usetheo/rag — TypeScript consumer harness, never bare node (EC-4).
    { pkg: '@usetheo/rag', tier: 1, harness: 'tsc', deep: false, timeoutMs: 120_000, code: CORE_CONSUMER },
    { pkg: '@usetheo/rag', tier: 2, harness: 'tsx', deep: true, timeoutMs: 120_000, code: CORE_CONSUMER },
    // @usetheo/rag-sdk — ships compiled dist, so plain Node works.
    // Tier 1 is a TYPECHECK, not a Node import. After EC-1 the SDK's emitted JS names
    // no core specifier at all, so its runtime graph would resolve even with the
    // dependency undeclared — the declaration is load-bearing for TYPES (E5: 10 x
    // TS2307). A `node -e` tier 1 here would leave the gate unable to catch E5, which
    // is exactly what the first falsifiability run proved.
    {
      pkg: '@usetheo/rag-sdk',
      tier: 1,
      harness: 'tsc',
      deep: false,
      timeoutMs: 120_000,
      code: SDK_CONSUMER,
    },
    {
      pkg: '@usetheo/rag-sdk',
      tier: 2,
      harness: 'node',
      deep: true,
      timeoutMs: 60_000,
      code:
        "import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk';" +
        " if (!CONNECTOR_PROVIDERS.includes('jira')) throw new Error('sdk registry incomplete');",
    },
    // @usetheo/rag-mcp — NEVER the entry module (EC-3): it boots a stdio server on import.
    {
      pkg: '@usetheo/rag-mcp',
      tier: 1,
      harness: 'node',
      deep: false,
      timeoutMs: 60_000,
      code:
        "import { createServer, SERVER_NAME } from '@usetheo/rag-mcp/server';" +
        " if (typeof createServer !== 'function' || SERVER_NAME !== '@usetheo/rag-mcp')" +
        " throw new Error('mcp /server subpath surface changed');",
    },
    { pkg: '@usetheo/rag-mcp', tier: 2, harness: 'spawn', deep: true, timeoutMs: 60_000 },
  ];
}

/** Renders every failure with the exact command and full stderr — this gate's stack traces need context. */
export function renderFailures(failures: readonly Failure[]): string {
  return failures
    .map((f) => `FAIL ${f.pkg} tier ${String(f.tier)}\n  cmd: ${f.command}\n  stderr: ${f.stderr}`)
    .join('\n');
}

export type ScenarioRunner = (scenario: Scenario, scratch: string) => void;

/** Executes each scenario, converting any throw (including a timeout kill) into a Failure. */
export function runScenarios(
  table: readonly Scenario[],
  scratch: string,
  runner: ScenarioRunner,
): Failure[] {
  const failures: Failure[] = [];
  for (const scenario of table) {
    try {
      runner(scenario, scratch);
    } catch (error) {
      const err = error as { killed?: boolean; stderr?: Buffer | string; message?: string };
      const timedOut = err.killed === true;
      const stderr = timedOut
        ? `exceeded its ${String(scenario.timeoutMs)}ms budget`
        : String(err.stderr ?? err.message ?? error);
      failures.push({
        pkg: scenario.pkg,
        tier: scenario.tier,
        command: `${scenario.harness}: ${scenario.code ?? '(spawn bin)'}`,
        stderr,
      });
    }
  }
  return failures;
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): string {
  return execFileSync(cmd, args, { cwd, timeout: timeoutMs, encoding: 'utf8', stdio: 'pipe' });
}

function defaultRunner(scenario: Scenario, scratch: string): void {
  if (scenario.harness === 'node') {
    run('node', ['--input-type=module', '-e', scenario.code ?? ''], scratch, scenario.timeoutMs);
    return;
  }
  if (scenario.harness === 'tsc' || scenario.harness === 'tsx') {
    writeFileSync(join(scratch, 'consumer.ts'), scenario.code ?? '');
    if (scenario.harness === 'tsc') {
      // NO --skipLibCheck: the E5 defect is TS2307 raised INSIDE the SDK's published
      // .d.ts files. Skipping lib checks would hide the exact failure this must catch.
      run(repoBin('tsc'), ['--noEmit', '--strict', '--module', 'nodenext',
        '--moduleResolution', 'nodenext', '--target', 'es2022', 'consumer.ts'],
        scratch, scenario.timeoutMs);
    } else {
      run(repoBin('tsx'), ['consumer.ts'], scratch, scenario.timeoutMs);
    }
    return;
  }
  // spawn: drive the bin and require the stdio readiness banner on stderr (EC-3).
  // Never `import '@usetheo/rag-mcp'` — the entry module calls main() at import and
  // connects a StdioServerTransport, so importing it would hang the harness.
  const bin = join(scratch, 'node_modules', '.bin', 'theo-rag-mcp');
  // Dummy credentials: the bin reads them from the environment before connecting. This
  // scenario asserts MODULE RESOLUTION of the spawned graph — the exact graph blueprint
  // E4 measured failing with ERR_MODULE_NOT_FOUND — never a real API call.
  const result = spawnSync(bin, ['--transport', 'stdio'], {
    cwd: scratch,
    timeout: scenario.timeoutMs,
    encoding: 'utf8',
    input: '',
    env: { ...process.env, THEORAG_API_KEY: 'sk-pack-smoke', THEORAG_API_URL: 'http://127.0.0.1:9' },
  });
  const stderr = result.stderr ?? '';
  if (!stderr.includes('connected over stdio')) {
    throw new PackSmokeError(
      `mcp bin never announced readiness (status=${String(result.status)}). stderr:\n${stderr}`,
    );
  }
}


/**
 * SIS-3 proof, as a RUN rather than an inspection.
 *
 * Installs `@usetheo/rag` with optional peers excluded and imports two public barrels
 * that reach the OpenAI providers. Before T1.3 this threw `ERR_MODULE_NOT_FOUND` at
 * import time, because three top-level value imports made an "optional" package
 * mandatory. Now the barrels must resolve and NOT throw; only actually calling an
 * OpenAI factory may fail, and then with a typed error.
 */
export function runNoOptionalVariant(repoRoot: string, tarballs: readonly string[]): Failure[] {
  const scratch = mkdtempSync(join(tmpdir(), 'theo-pack-noopt-'));
  assertScratchOutsideRepo(repoRoot, scratch);
  const core = tarballs.find((t) => t.includes('usetheo-rag-0.'));
  if (core === undefined) {
    return [{ pkg: '@usetheo/rag', tier: 1, command: '--no-optional install', stderr: 'core tarball not found' }];
  }
  try {
    writeFileSync(
      join(scratch, 'package.json'),
      JSON.stringify({ name: 'no-optional-consumer', private: true, type: 'module' }),
    );
    run('npm', ['install', '--no-save', '--no-package-lock', '--omit=optional', core], scratch, 300_000);
    writeFileSync(
      join(scratch, 'consumer.ts'),
      "import '@usetheo/rag/llm-providers';\nimport '@usetheo/rag/embedders';\n",
    );
    run(repoBin('tsx'), ['consumer.ts'], scratch, 120_000);
    rmSync(scratch, { recursive: true, force: true });
    return [];
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    return [
      {
        pkg: '@usetheo/rag',
        tier: 2,
        command: 'npm install --omit=optional && import llm-providers + embedders',
        stderr: `${String(err.stderr ?? err.message ?? error)}\n  scratch retained at ${scratch}`,
      },
    ];
  }
}

export function packSmoke(log: (line: string) => void = (l) => process.stdout.write(`${l}\n`)): number {
  const root = findWorkspaceRoot(process.cwd());
  const packages = discoverPublishablePackages(root);
  if (packages.length === 0) {
    log('pack smoke: FAILED — zero publishable packages discovered');
    return 1;
  }
  const scratch = mkdtempSync(join(tmpdir(), 'theo-pack-smoke-'));
  assertScratchOutsideRepo(root, scratch);

  const tarballs: string[] = [];
  for (const dir of packages) {
    const out = run('pnpm', ['pack'], dir, 180_000);
    // pnpm prints the bare filename; resolve it against the package dir it was written in.
    tarballs.push(resolve(dir, parseTarballPath(out)));
  }

  writeFileSync(join(scratch, 'package.json'), JSON.stringify({ name: 'pack-smoke-consumer', private: true, type: 'module' }));
  run('npm', ['install', '--no-save', '--no-package-lock', ...tarballs], scratch, 300_000);

  for (const pkgDir of ['@usetheo/rag', '@usetheo/rag-sdk', '@usetheo/rag-mcp']) {
    assertNoWorkspaceSpecifier(join(scratch, 'node_modules', pkgDir, 'package.json'));
  }

  const failures = runScenarios(scenarios(), scratch, defaultRunner);
  failures.push(...runNoOptionalVariant(root, tarballs));
  for (const tarball of tarballs) rmSync(tarball, { force: true });

  if (failures.length === 0) {
    rmSync(scratch, { recursive: true, force: true });
    log(`pack smoke: OK (${String(packages.length)} packages, ${String(scenarios().length)} scenarios)`);
    return 0;
  }
  log(renderFailures(failures));
  log(`scratch retained for reproduction at ${scratch}`);
  return 1;
}

if (process.argv[1]?.endsWith('pack-smoke.ts') === true) {
  process.exit(packSmoke());
}
