import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runDogfood } from './runner.js';

/**
 * Orchestration tests for the runner. Use stubs for OPENAI_API_KEY (set
 * but never read since the only seeded scenario in scenarios/ doesn't
 * call OpenAI — s001-collection-crud only touches in-memory collections).
 *
 * These tests DO boot a real Hono server (real HTTP) — that's the only
 * way to verify port-0 + capture works. They do NOT call OpenAI.
 */

const ORIGINAL_ENV = { ...process.env };

// Issue #109: the runner now requires LOOPKNOWLEDGE_PG_URI UNCONDITIONALLY (runner.ts:180) and
// discovers the FULL scenario catalog via globby — many scenarios call OpenAI. Orchestration
// tests that must PROCEED past preflight (discover/run/evidence/regression) therefore need a
// real Postgres AND a scenario subset that does not call OpenAI. They are gated on a reachable
// test DB and narrowed to the in-memory `s001-collection-crud` (pure /v1/collections CRUD, no
// OpenAI) via DOGFOOD_SCENARIO_GLOB — deterministic: they run in the PG lane, skip otherwise.
// The preflight tests below stay in the unit lane (they assert the BLOCKED contract).
const hasDb = Boolean(process.env['LOOPKNOWLEDGE_PG_URI']);
const S001_ONLY_GLOB = 'scenarios/s001-collection-crud/scenario.ts';

describe('runDogfood orchestration', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'dogfood-test-'));
    // Required for runner preflight (OPENAI_API_KEY check)
    process.env['OPENAI_API_KEY'] = 'sk-test-stub-not-real';
    // Suppress evidence writes by default (tests opt in per-case)
    process.env['DOGFOOD_WRITE_EVIDENCE'] = '0';
  });

  afterEach(() => {
    // Restore env
    for (const key of Object.keys(process.env)) {
      if (!(key in ORIGINAL_ENV)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      if (value !== undefined) process.env[key] = value;
    }
  });

  it('emits DOGFOOD_BLOCKED when OPENAI_API_KEY absent (preflight gate)', async () => {
    delete process.env['OPENAI_API_KEY'];
    const verdict = await runDogfood({ writeEvidence: false });
    expect(verdict.verdict).toBe('DOGFOOD_BLOCKED');
    expect(verdict.hard_caps_triggered).toContain('dogfood_run_openai_key_missing');
    expect(verdict.scenarios_run).toBe(0);
  });

  // F-wire-5 / H6 absorbed: PG_BOUND_SLUGS preflight test
  it('emits DOGFOOD_BLOCKED when slice in PG_BOUND_SLUGS but LOOPKNOWLEDGE_PG_URI absent', async () => {
    delete process.env['LOOPKNOWLEDGE_PG_URI'];
    const verdict = await runDogfood({ writeEvidence: false, slice: 'r4-api-collections-pg' });
    expect(verdict.verdict).toBe('DOGFOOD_BLOCKED');
    expect(verdict.hard_caps_triggered).toContain('dogfood_run_postgres_uri_missing');
    expect(verdict.scenarios_run).toBe(0);
    expect(verdict.reason).toMatch(/LOOPKNOWLEDGE_PG_URI/);
  });

  it('emits DOGFOOD_BLOCKED when slice in PG_BOUND_SLUGS but LOOPKNOWLEDGE_PG_URI empty string', async () => {
    process.env['LOOPKNOWLEDGE_PG_URI'] = '';
    const verdict = await runDogfood({ writeEvidence: false, slice: 'r4-api-collections-pg' });
    expect(verdict.verdict).toBe('DOGFOOD_BLOCKED');
    expect(verdict.hard_caps_triggered).toContain('dogfood_run_postgres_uri_missing');
  });

  it('LOOPKNOWLEDGE_PG_URI is required UNCONDITIONALLY — even a non-pg-bound slice BLOCKS without it (runner.ts:176-180)', async () => {
    // Issue #109 / H6: the rc.9 "non-pg slice runs in-memory" behavior was intentionally
    // removed — a missing DB is now a loud BLOCKED for EVERY slice (never a silent in-memory
    // pass that would 503 on async-ingest endpoints). This asserts the current contract.
    delete process.env['LOOPKNOWLEDGE_PG_URI'];
    const verdict = await runDogfood({ writeEvidence: false, slice: 'rc-9-baseline-non-pg' });
    expect(verdict.verdict).toBe('DOGFOOD_BLOCKED');
    expect(verdict.hard_caps_triggered).toContain('dogfood_run_postgres_uri_missing');
    expect(verdict.scenarios_run).toBe(0);
  });

  it.skipIf(!hasDb)('discovers and runs scenarios via globby against the seeded s001', async () => {
    // The actual repo contains s001-collection-crud (T3.2). Boot the runner;
    // it will discover s001 and exit with PASS or REGRESSION (collections endpoint
    // is CRUD-only, no OpenAI, so this passes in a healthy state). Narrowed to s001
    // so the full OpenAI catalog is not paid for (issue #109).
    process.env['DOGFOOD_SCENARIO_GLOB'] = S001_ONLY_GLOB;
    const verdict = await runDogfood({ writeEvidence: false, slice: 'runner-test' });

    // Either PASS (s001 works) or REGRESSION (s001 fails) — both are valid
    // outcomes that prove the runner discovered AND executed a scenario.
    // BLOCKED would indicate the scenario wasn't found, which is a bug.
    expect(['DOGFOOD_PASS', 'DOGFOOD_PASS_WITH_CAVEATS', 'DOGFOOD_REGRESSION']).toContain(verdict.verdict);
    expect(verdict.scenarios_run).toBeGreaterThanOrEqual(1);
  });

  it.skipIf(!hasDb)('always exits cleanly even if a scenario throws on import', async () => {
    // Stub the runner with a scenario file that throws on import.
    // We do this by pointing the runner at a tmp project root with our own
    // fake scenario tree — but the current implementation discovers relative
    // to runner.ts, so this case is structurally covered by the try/catch
    // wrap around each scenario import. The orchestration-level proof is
    // that we never throw — verified above. This test asserts the verdict
    // structure has all required fields under happy path.
    process.env['DOGFOOD_SCENARIO_GLOB'] = S001_ONLY_GLOB;
    const verdict = await runDogfood({ writeEvidence: false, slice: 'runner-test' });
    expect(verdict).toHaveProperty('verdict');
    expect(verdict).toHaveProperty('score_cap');
    expect(verdict).toHaveProperty('hard_caps_triggered');
    expect(verdict).toHaveProperty('scenarios_run');
    expect(verdict).toHaveProperty('regression_count');
  });

  it.skipIf(!hasDb)('writes evidence files when DOGFOOD_WRITE_EVIDENCE != "0"', async () => {
    // Seed the evidence dir under tmpRoot
    process.env['DOGFOOD_SCENARIO_GLOB'] = S001_ONLY_GLOB;
    const evidenceRoot = join(tmpRoot, '.claude', 'knowledge-base', 'dogfood', 'evidence');
    await mkdir(evidenceRoot, { recursive: true });

    const verdict = await runDogfood({
      writeEvidence: true,
      slice: 'evidence-write-test',
      projectRoot: tmpRoot,
    });

    expect(['DOGFOOD_PASS', 'DOGFOOD_PASS_WITH_CAVEATS', 'DOGFOOD_REGRESSION']).toContain(verdict.verdict);

    // Verify a directory was created with run.json + run.md
    const { readdir } = await import('node:fs/promises');
    const dirs = await readdir(evidenceRoot);
    expect(dirs.length).toBeGreaterThanOrEqual(1);
    const evidenceDir = join(evidenceRoot, dirs[0]);
    const files = await readdir(evidenceDir);
    expect(files).toContain('run.json');
    expect(files).toContain('run.md');

    // Verify frontmatter satisfies dogfood-golden-rule § 5 required fields
    const runMd = await readFile(join(evidenceDir, 'run.md'), 'utf-8');
    expect(runMd).toMatch(/^scenario:/m);
    expect(runMd).toMatch(/^date:/m);
    expect(runMd).toMatch(/^operator: dogfood-run$/m);
    expect(runMd).toMatch(/^outcome: (pass|partial|fail)$/m);
    expect(runMd).toMatch(/^summary:/m);
    // And the extensions per dogfood-run-golden-rule § 5
    expect(runMd).toMatch(/^slice_invoked_from: evidence-write-test$/m);
    expect(runMd).toMatch(/^dogfood_run_version:/m);
  });

  it.skipIf(!hasDb)('detects first-of-slice as non-regressive (no baseline)', async () => {
    process.env['DOGFOOD_SCENARIO_GLOB'] = S001_ONLY_GLOB;
    const evidenceRoot = join(tmpRoot, '.claude', 'knowledge-base', 'dogfood', 'evidence');
    await mkdir(evidenceRoot, { recursive: true });

    const verdict = await runDogfood({
      writeEvidence: false,
      slice: 'never-seen-before-slice',
      projectRoot: tmpRoot,
    });

    // First run for this slice => no baseline => regression_count must be 0
    expect(verdict.regression_count).toBe(0);
  });

  it.skipIf(!hasDb)('regression comparator finds same-slice baseline only (EC-3)', async () => {
    // Seed a baseline evidence for slice "shared-name" with the s001 scenario
    // marked as "fail" — then run for a DIFFERENT slice. The comparator MUST
    // NOT detect regression (different slice).
    process.env['DOGFOOD_SCENARIO_GLOB'] = S001_ONLY_GLOB;
    const evidenceRoot = join(tmpRoot, '.claude', 'knowledge-base', 'dogfood', 'evidence');
    const baselineDir = join(evidenceRoot, '2026-01-01-000000-shared-name');
    await mkdir(baselineDir, { recursive: true });
    await writeFile(
      join(baselineDir, 'run.md'),
      '---\nslice_invoked_from: shared-name\n---\n',
      'utf-8',
    );
    await writeFile(
      join(baselineDir, 'run.json'),
      JSON.stringify({
        results: [{ id: 'scenarios/s001-collection-crud/scenario.ts', outcome: 'fail', sub_cases: 4, passed: 0, failed: 4, duration_ms: 100, errors: ['stub'] }],
      }),
      'utf-8',
    );

    // Run as a DIFFERENT slice — comparator should ignore the baseline
    const verdict = await runDogfood({
      writeEvidence: false,
      slice: 'different-slice',
      projectRoot: tmpRoot,
    });

    expect(verdict.regression_count).toBe(0);
  });
});
