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
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONNECTOR_PROVIDERS } from '@usetheo/rag-sdk';
import { describe, expect, it } from 'vitest';

import { registerTools } from '../../src/tools.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const CI_WORKFLOW = join(REPO_ROOT, '.github/workflows/ci.yml');

/**
 * Runner fleets a job in THIS repository may legitimately run on.
 *
 * GitHub-hosted `ubuntu-latest` is the fleet since 2026-09-29: the org has no runner serving
 * the Blacksmith labels any more, so a job pinned to `blacksmith-*` waits in the queue until it
 * is cancelled — and a job that never starts does not show up as failed. The engine's shared
 * build workflow moved to `ubuntu-latest` on 2026-09-16 and theo-cloud followed (f0f3cdc4).
 *
 * What the list FORBIDS is the whole point of the guard: a label nobody serves.
 */
const APPROVED_FLEETS = ['ubuntu-latest'] as const;
const RETIRED_FLEETS = ['blacksmith-', 'self-hosted'] as const;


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

  it('runs the dependency job on an approved fleet', () => {
    // A job pinned to a label no runner serves never starts, and a job that never starts
    // reads as not-failed on several GitHub screens. A gate that never runs is worse than
    // no gate, because it gives the feeling of coverage.
    const block = jobBlock(workflow, 'dependencies') ?? [];
    const runsOn = block.find((l) => l.trim().startsWith('runs-on:'));

    expect(runsOn).toBeDefined();
    expect(
      APPROVED_FLEETS.some((fleet) => runsOn?.includes(fleet)),
      `runs-on "${runsOn?.trim()}" is not on an approved fleet (${APPROVED_FLEETS.join(', ')})`,
    ).toBe(true);
  });

  it('pins no workflow job to a retired fleet', () => {
    // Every workflow, not only ci.yml: one job left on a retired label is one gate that
    // silently never runs.
    const workflowsDir = join(REPO_ROOT, '.github/workflows');
    const offenders = readdirSync(workflowsDir)
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .flatMap((f) =>
        readFileSync(join(workflowsDir, f), 'utf8')
          .split('\n')
          .filter((l) => l.trim().startsWith('runs-on:'))
          .filter((l) => RETIRED_FLEETS.some((fleet) => l.includes(fleet)))
          .map((l) => `${f}: ${l.trim()}`),
      );

    expect(offenders).toEqual([]);
  });
});

describe('package topology — mcp keeps `mcp -> sdk` as its only edge (T1.1)', () => {
  const MCP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

  interface Manifest {
    readonly dependencies?: Record<string, string>;
    readonly devDependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
    readonly optionalDependencies?: Record<string, string>;
  }

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const abs = join(dir, entry);
      if (statSync(abs).isDirectory()) out.push(...sourceFiles(abs));
      else if (abs.endsWith('.ts')) out.push(abs);
    }
    return out;
  }

  it('imports @usetheo/rag nowhere in its source', () => {
    // Routing the single core import through the SDK keeps MCP's dependency graph at
    // one edge — the topology ROADMAP-v9 § M0 Top risks explicitly asks us to preserve.
    const offenders = sourceFiles(join(MCP_ROOT, 'src')).filter((file) =>
      /from\s+['"]@usetheo\/rag(\/[^'"]*)?['"]/u.test(readFileSync(file, 'utf8')),
    );

    expect(offenders).toEqual([]);
  });

  it('declares @usetheo/rag in no manifest block', () => {
    // Leaving the declaration behind would keep the `mcp -> core` edge alive on paper.
    const m = JSON.parse(readFileSync(join(MCP_ROOT, 'package.json'), 'utf8')) as Manifest;

    for (const block of [m.dependencies, m.devDependencies, m.peerDependencies, m.optionalDependencies]) {
      expect(block?.['@usetheo/rag']).toBeUndefined();
    }
  });
});

describe('cross-surface registry parity — enum, SDK re-export, MCP tool schema (T2.2)', () => {
  /**
   * Compares two provider sets and renders the symmetric difference on failure.
   * Both inputs are always DERIVED by the callers below — never a restated literal.
   */
  function diffProviderSets(left: readonly string[], right: readonly string[]): string[] {
    const l = new Set(left);
    const r = new Set(right);
    return [...new Set([...left.filter((p) => !r.has(p)), ...right.filter((p) => !l.has(p))])].sort();
  }

  /**
   * Reads the provider options out of the REGISTERED connect-tool schema — the exact
   * object an MCP client receives — by driving `registerTools` against a stub server
   * and capturing what it hands over. Never a literal, and never a re-derivation from
   * the enum (that would make the assertion compare a value with itself).
   */
  function providersInConnectToolSchema(): string[] {
    const captured = new Map<string, { provider?: { options?: readonly string[] } }>();
    const stubServer = {
      registerTool(name: string, config: { inputSchema?: Record<string, unknown> }) {
        captured.set(name, (config.inputSchema ?? {}) as { provider?: { options?: readonly string[] } });
      },
    };
    const stubClient = {};
    registerTools(
      stubServer as unknown as Parameters<typeof registerTools>[0],
      stubClient as unknown as Parameters<typeof registerTools>[1],
    );
    return [...(captured.get('connect_source')?.provider?.options ?? [])].sort();
  }

  /**
   * Reads core's canonical enum from DISK as text.
   *
   * Deliberately not an import: `packages/mcp` must not gain a `mcp -> core` edge
   * (T1.1). A test-only filesystem read gives the assertion an INDEPENDENT source —
   * without it, comparing the MCP schema against the SDK array compares one value with
   * itself, since the schema is built from that very array.
   */
  function providersInCoreEnum(): string[] {
    const file = join(REPO_ROOT, 'packages/core/src/contract/connector/connect-params.ts');
    const text = readFileSync(file, 'utf8');
    const block = text.slice(text.indexOf('export const CONNECTOR_PROVIDERS'), text.indexOf('] as const;'));
    return [...block.matchAll(/^\s*'([a-z0-9-]+)',/gmu)].map((m) => m[1] ?? '').sort();
  }

  it('keeps the SDK registry identical to core\'s canonical enum', () => {
    const fromCore = providersInCoreEnum();
    const fromSdk = [...CONNECTOR_PROVIDERS].sort();

    expect(fromCore.length).toBeGreaterThan(0);
    expect(diffProviderSets(fromCore, fromSdk)).toEqual([]);
  });

  it('exposes the same providers in the MCP connect tool schema as in the SDK registry', () => {
    // MCP consumes the enum through @usetheo/rag-sdk (the topology T1.1 established),
    // so this is the assertion that the schema a client actually sees is complete.
    const fromSchema = providersInConnectToolSchema();
    const fromSdk = [...CONNECTOR_PROVIDERS].sort();

    expect(fromSchema.length).toBeGreaterThan(0);
    expect(diffProviderSets(fromSchema, fromSdk)).toEqual([]);
  });

  it('reports the differing member when two surfaces disagree', () => {
    // Negative case: proves the comparison CAN fail, and names what drifted. A parity
    // helper that cannot fail is decoration.
    const drifted = [...CONNECTOR_PROVIDERS, 'a-drifted-provider'];

    expect(diffProviderSets([...CONNECTOR_PROVIDERS], drifted)).toEqual(['a-drifted-provider']);
  });

  it('compares order-insensitively', () => {
    // z.enum options are a readonly tuple; a future reordering must not read as drift.
    const reversed = [...CONNECTOR_PROVIDERS].reverse();

    expect(diffProviderSets([...CONNECTOR_PROVIDERS], reversed)).toEqual([]);
  });
});

describe('publishing from a developer machine is blocked by default (T3.2 / ADR D6)', () => {
  interface PublishManifest {
    readonly private?: boolean;
    readonly scripts?: Record<string, string>;
  }

  /** Derives the publishable set from the workspace — never a hard-coded list of three. */
  function publishableManifests(): { name: string; manifest: PublishManifest }[] {
    const out: { name: string; manifest: PublishManifest }[] = [];
    for (const entry of readdirSync(join(REPO_ROOT, 'packages'))) {
      const file = join(REPO_ROOT, 'packages', entry, 'package.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as PublishManifest & { name: string };
      if (manifest.private !== true) out.push({ name: manifest.name, manifest });
    }
    return out;
  }

  it('declares a prepublishOnly guard on every publishable package', () => {
    // theo-rag has no npm-publish job today, so THIS is the moment to encode the
    // invariant — after a publish habit forms, the guard reads as an obstacle.
    const manifests = publishableManifests();

    expect(manifests.length).toBeGreaterThan(0);
    for (const { name, manifest } of manifests) {
      expect(manifest.scripts?.['prepublishOnly'], `${name} has no prepublishOnly guard`).toContain('exit 1');
    }
  });

  it('names the intended publish path in the guard message', () => {
    // A guard that only says "no" teaches nothing when it fires.
    for (const { manifest } of publishableManifests()) {
      expect(manifest.scripts?.['prepublishOnly'] ?? '').toContain('pnpm');
    }
  });

  it('uses npm pack or npm publish in no publishable manifest script', () => {
    // D6: `npm pack` leaves the workspace protocol in place, so the install fails with
    // EUNSUPPORTEDPROTOCOL and MASKS the dependency defect behind a tooling error.
    for (const { name, manifest } of publishableManifests()) {
      for (const [script, body] of Object.entries(manifest.scripts ?? {})) {
        // \b matters: "pnpm pack" contains "npm pack" as a substring, and the guard
        // message itself names the pnpm path. Only a REAL npm invocation may fail this.
        expect(body, `${name} script "${script}" uses npm where pnpm is required`).not.toMatch(
          /\bnpm\s+(pack|publish)\b/u,
        );
      }
    }
  });

  it('declares a packaging job in CI that is not continue-on-error', () => {
    const block = jobBlock(workflow, 'packaging');

    expect(block).not.toBeNull();
    expect(block?.join('\n')).toContain('test:pack');
    expect(block?.some((l) => l.includes('continue-on-error'))).toBe(false);
    const packagingRunsOn = block?.find((l) => l.trim().startsWith('runs-on:'));
    expect(
      APPROVED_FLEETS.some((fleet) => packagingRunsOn?.includes(fleet)),
      `packaging runs-on "${packagingRunsOn?.trim()}" is not on an approved fleet`,
    ).toBe(true);
  });
});

describe('the optional-dependency decision is recorded, not just executed (T4.1)', () => {
  const ADR = join(REPO_ROOT, '.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md');
  const DRAFT = join(REPO_ROOT, 'system-design-output/adr/0012-contrato-de-optional-dependencies.md');

  it('publishes ADR 0007 with the frontmatter its siblings use', () => {
    expect(existsSync(ADR)).toBe(true);
    const text = readFileSync(ADR, 'utf8');
    expect(text).toMatch(/\*\*Status:\*\*\s*Accepted/u);
    expect(text).toMatch(/\*\*Deciders:\*\*/u);
    expect(text).toMatch(/\*\*Milestone:\*\*/u);
  });

  it('records at least two rejected alternatives, each with a reason', () => {
    const text = readFileSync(ADR, 'utf8');
    const rejected = [...text.matchAll(/^###\s+Rejected\s+—/gmu)];

    expect(rejected.length).toBeGreaterThanOrEqual(2);
    // "Rejected" without a reason is a list, not a decision record.
    for (const section of text.split(/^###\s+Rejected\s+—/mu).slice(1)) {
      expect(section.toLowerCase()).toMatch(/because|rejected because|reason|—/u);
    }
  });

  it('states the decision as EXECUTED, not as an open choice', () => {
    // The draft explicitly declines to pick, saying "escolher A ou B". An ADR that
    // records a decision not yet taken is a proposal, not a record.
    const text = readFileSync(ADR, 'utf8');

    expect(text).not.toMatch(/escolher\s+\*{0,2}A\s+ou\s+B/iu);
    for (const token of ['peerDependenciesMeta', 'await import', 'OptionalDependencyMissingError']) {
      expect(text).toContain(token);
    }
  });

  it('marks the audit draft superseded and points it at 0007, when the draft is present', () => {
    // Leaving the draft `proposed` after the decision shipped is the orphan-draft
    // failure mode ROADMAP-v9 § M2 names explicitly.
    //
    // CONDITIONAL by necessity, not by convenience: `system-design-output/` is
    // .gitignored, so the draft exists on the auditor's machine but never in a fresh
    // checkout. Asserting unconditionally would make this suite fail in CI for a reason
    // that has nothing to do with the code. The committed, always-checkable half of the
    // contract is ADR 0007 itself, asserted above.
    if (!existsSync(DRAFT)) return;
    const draft = readFileSync(DRAFT, 'utf8');

    expect(draft).toMatch(/status:\s*superseded/u);
    expect(draft).toContain('0007');
  });

  it('records the milestone in the CHANGELOG for consumers', () => {
    const changelog = readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
    const unreleased = changelog.slice(changelog.indexOf('## [Unreleased]'), changelog.indexOf('## [v0.'));

    for (const claim of ['peerDependenciesMeta', '@usetheo/rag-mcp', 'test:deps']) {
      expect(unreleased).toContain(claim);
    }
  });
});
