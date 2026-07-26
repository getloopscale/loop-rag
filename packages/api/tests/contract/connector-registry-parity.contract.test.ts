/**
 * Connector-registry parity contract (milestone v9-M0, T2.1/T2.2 / ADR D5).
 *
 * Three surfaces advertise the connector list and NONE of them was bound to the others:
 *   1. `CONNECTOR_PROVIDERS` (the enum consumers see through the SDK and the MCP schema)
 *   2. `ConnectorBuilderSet` in the worker (what can actually be dispatched)
 *   3. the registered `POST /v1/connectors/{provider}/connect` routes (what is served)
 *
 * The measured drift was 14 builder keys vs 12 enum members — exactly `confluence`
 * and `jira`, both LIVE over HTTP since M18. T2.1 makes surfaces 1 and 2 a compile
 * error when they diverge; the route loop takes string literals and is therefore NOT
 * type-bound, which is why these runtime assertions exist as the companion the ADR
 * explicitly calls for.
 *
 * BOTH SIDES OF EVERY COMPARISON ARE DERIVED, never restated. A hard-coded list of
 * fourteen names would keep passing while the surfaces drifted from each other — the
 * exact failure of the hand-maintained blocked-list the blueprint documents. The
 * meta-assertion at the bottom is what enforces that discipline on this file itself.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONNECTOR_PROVIDERS, ConnectParamsSchema } from '@usetheo/rag/contract/connector';
import { describe, expect, it } from 'vitest';

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Reads the builder-set keys from the worker's type declaration — the dispatch surface. */
function builderSetProviders(): string[] {
  const worker = readFileSync(join(API_ROOT, 'src/worker.ts'), 'utf8');
  const dispatch = worker.slice(worker.indexOf('export function buildConnectorFactory'));
  // De-duplicated: the dispatch ternary chain compares some ids more than once.
  return [...new Set([...dispatch.matchAll(/providerId === '([a-z0-9-]+)'/gu)].map((m) => m[1] ?? ''))].sort();
}

/** Reads the provider ids that have a registered connect route — the served surface. */
function routedProviders(): string[] {
  const handlers = readFileSync(join(API_ROOT, 'src/server/handlers/connectors.ts'), 'utf8');
  const direct = [...handlers.matchAll(/app\.post\(\s*'\/v1\/connectors\/([a-z0-9-]+)\/connect'/gu)].map(
    (m) => m[1] ?? '',
  );
  // Providers registered through a loop over a literal tuple (the Atlassian pair).
  const looped = [...handlers.matchAll(/for \(const providerId of \[([^\]]+)\] as const\)/gu)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([a-z0-9-]+)'/gu)].map((x) => x[1] ?? ''),
  );
  const templated = [
    ...handlers.matchAll(/app\.post\(\s*`\/v1\/connectors\/\$\{providerId\}\/connect`/gu),
  ];
  return [...new Set([...direct, ...(templated.length > 0 ? looped : [])])].sort();
}

const enumProviders = [...CONNECTOR_PROVIDERS].sort();

describe('the enum, the builder set and the HTTP routes expose one provider list', () => {
  it('has an identical key set in the enum and the worker builder dispatch', () => {
    expect(builderSetProviders()).toEqual(enumProviders);
  });

  it('gives every registered connect route an enum member', () => {
    // This is the surface the `Record<ConnectorProvider, …>` type gate cannot reach:
    // the route loop takes provider ids as string literals, not as ConnectorProvider.
    for (const provider of routedProviders()) expect(enumProviders).toContain(provider);
  });

  it('gives every enum member a registered connect route', () => {
    // Reverse direction — catches a provider publicly advertised but unroutable.
    for (const provider of enumProviders) expect(routedProviders()).toContain(provider);
  });

  it('includes confluence and jira, both served over HTTP since M18', () => {
    expect(enumProviders).toContain('confluence');
    expect(enumProviders).toContain('jira');
  });
});

describe('the Atlassian connect body matches the live route, not a comment', () => {
  it('accepts the refresh-axis body for confluence', () => {
    const parsed = ConnectParamsSchema.safeParse({
      provider: 'confluence',
      collection_id: 'c1',
      refresh_token: 'r',
    });

    expect(parsed.success).toBe(true);
  });

  it('accepts the refresh-axis body for jira', () => {
    const parsed = ConnectParamsSchema.safeParse({
      provider: 'jira',
      collection_id: 'c1',
      refresh_token: 'r',
    });

    expect(parsed.success).toBe(true);
  });

  it('rejects confluence without a refresh_token, naming the field', () => {
    // Negative case per rules/testing.md § 4.1 — a missing credential must fail fast
    // with a path the caller can act on, never be silently accepted.
    const parsed = ConnectParamsSchema.safeParse({ provider: 'confluence', collection_id: 'c1' });

    expect(parsed.success).toBe(false);
    const paths = parsed.success ? [] : parsed.error.issues.flatMap((i) => i.path);
    expect(paths).toContain('refresh_token');
  });
});

describe('meta — the parity assertions derive both sides', () => {
  it('contains no hard-coded provider list in either parity test file', () => {
    // Unusual and deliberate: this suite's entire value depends on deriving rather
    // than restating, and nothing else enforces that.
    const files = [
      join(API_ROOT, 'tests/contract/connector-registry-parity.contract.test.ts'),
      join(API_ROOT, '../mcp/tests/contract/dependency-integrity.contract.test.ts'),
    ];
    // The candidate names are themselves DERIVED from the enum — writing them out here
    // would make this assertion trip over its own literals (it did, on first run).
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const namesPresent = enumProviders.filter((p) => text.includes(`'${p}'`));
      // Two or fewer is a targeted spot-check (e.g. confluence/jira); three or more
      // is a restated list masquerading as a derivation.
      expect(namesPresent.length).toBeLessThan(3);
    }
  });
});
