/**
 * v9-M1 T1.1 — unit tests for the boot-environment guard.
 *
 * Negative cases assert the SPECIFIC typed error and its EXACT message
 * (rules/testing.md § 4.1) — never merely "it throws". The exact-match
 * assertions are what stop the message from drifting away from the
 * integration test that imports the same constant (T3.1).
 */
import { describe, expect, it } from 'vitest';

import {
  BootConfigError,
  MALFORMED_PG_URI_MESSAGE,
  MISSING_PG_URI_MESSAGE,
  NODE_VERSION_FLOOR,
  validateBootEnvironment,
} from './env-guard.js';

describe('validateBootEnvironment — refusal (negative cases)', () => {
  it('throws BootConfigError naming LOOPRAG_PG_URI when the variable is absent', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({});
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MISSING_PG_URI_MESSAGE);
    expect((caught as BootConfigError).variable).toBe('LOOPRAG_PG_URI');
    expect((caught as BootConfigError).name).toBe('BootConfigError');
  });

  it('throws the same typed error when LOOPRAG_PG_URI is an empty string', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPRAG_PG_URI: '' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MISSING_PG_URI_MESSAGE);
  });

  it('throws a shape error naming both accepted prefixes when the URI is not postgres', () => {
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPRAG_PG_URI: 'mysql://x' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(BootConfigError);
    expect((caught as BootConfigError).message).toBe(MALFORMED_PG_URI_MESSAGE);
    expect(MALFORMED_PG_URI_MESSAGE).toContain('postgres://');
    expect(MALFORMED_PG_URI_MESSAGE).toContain('postgresql://');
  });

  it('never echoes the value of LOOPRAG_PG_URI in the error (EC-12 — credentials)', () => {
    const secretUri = 'mysql://user:hunter2@h:3306/d';
    let caught: unknown;
    try {
      validateBootEnvironment({ LOOPRAG_PG_URI: secretUri });
    } catch (error) {
      caught = error;
    }

    const err = caught as BootConfigError;
    expect(err.message).not.toContain('hunter2');
    expect(err.message).not.toContain(secretUri);
    expect(JSON.stringify(err)).not.toContain('hunter2');
    expect(JSON.stringify(err)).not.toContain(secretUri);
  });
});

describe('validateBootEnvironment — ephemeral opt-in (fail-closed parsing)', () => {
  it.each(['true', '1'])('returns ephemeral when the flag is the literal %s', (raw) => {
    expect(validateBootEnvironment({ LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: raw })).toEqual({
      mode: 'ephemeral',
    });
  });

  it.each(['True', 'TRUE', 'yes', 'false', ' true', '1 '])(
    'fails closed (refuses to boot) when the flag is %j',
    (raw) => {
      expect(() =>
        validateBootEnvironment({ LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: raw }),
      ).toThrow(BootConfigError);
    },
  );
});

describe('validateBootEnvironment — persistent mode', () => {
  it('returns the URI when LOOPRAG_PG_URI is a well-formed connection string', () => {
    expect(validateBootEnvironment({ LOOPRAG_PG_URI: 'postgresql://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('accepts the postgres:// prefix as well as postgresql://', () => {
    expect(validateBootEnvironment({ LOOPRAG_PG_URI: 'postgres://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgres://u:p@h:5432/d',
    });
  });

  it('trims a trailing newline from the URI and returns the trimmed value (EC-3)', () => {
    expect(validateBootEnvironment({ LOOPRAG_PG_URI: 'postgresql://u:p@h:5432/d\n' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('trims leading whitespace instead of reporting a confusing shape error (EC-3)', () => {
    expect(validateBootEnvironment({ LOOPRAG_PG_URI: '  postgresql://u:p@h:5432/d' })).toEqual({
      mode: 'persistent',
      pgUri: 'postgresql://u:p@h:5432/d',
    });
  });

  it('lets the ephemeral opt-in win when both the URI and the flag are set', () => {
    expect(
      validateBootEnvironment({
        LOOPRAG_PG_URI: 'postgresql://u:p@h:5432/d',
        LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true',
      }),
    ).toEqual({ mode: 'ephemeral' });
  });
});

// ── #120: boot accepted a Node below the declared floor ─────────────────────────────
//
// The reported symptom was `TypeError: webidl.util.markAsUncloneable is not a function`,
// 8 fatal crashes in the droplet worker, with a later boot that worked. The clue
// was in the intermittency: the machine had THREE Node versions installed through nvm (22.12.0,
// 22.18.0, 22.20.0) and each boot picked one. `undici@8.7` builds the global `CacheStorage`
// on import and calls an internal webidl API that only exists from 22.18 on.
//
// `package.json` declares `engines.node: ">=22.19.0"` at the root AND in packages/api. Nothing
// checked it. A floor declared and not checked is a promise, not a guarantee, and the
// way it fails is the worst possible one: a TypeError inside a dependency, with
// no mention of the runtime version, in a process that sometimes comes up.
//
// It does not fix undici; it turns a mysterious, intermittent crash into a refusal that
// NAMES the cause (Rule 8: fail early, fail clearly; same principle as ADR 0008).
describe('validateBootEnvironment: Node version floor (#120)', () => {
  const OK = { LOOPRAG_PG_URI: 'postgresql://u:p@h:5432/db' };

  it('test_refuses_boot_on_node_below_the_declared_floor', () => {
    expect(() => validateBootEnvironment(OK, { nodeVersion: 'v22.12.0' })).toThrow(BootConfigError);
  });

  it('test_the_refusal_names_the_found_version_and_the_floor', () => {
    try {
      validateBootEnvironment(OK, { nodeVersion: 'v22.12.0' });
      expect.unreachable('should have refused');
    } catch (err) {
      const msg = (err as Error).message;
      // Without this the operator gets "unsupported Node" and goes looking for where, on which
      // machine, against which floor. All three pieces of information must be in the message.
      expect(msg).toContain('22.12.0');
      expect(msg).toContain('22.19.0');
      expect(msg.toLowerCase()).toContain('node');
    }
  });

  it('test_accepts_node_at_the_exact_floor_and_above', () => {
    expect(validateBootEnvironment(OK, { nodeVersion: 'v22.19.0' }).mode).toBe('persistent');
    expect(validateBootEnvironment(OK, { nodeVersion: 'v22.22.2' }).mode).toBe('persistent');
    expect(validateBootEnvironment(OK, { nodeVersion: 'v24.0.0' }).mode).toBe('persistent');
  });

  it('test_ephemeral_mode_also_respects_the_floor', () => {
    // The ephemeral opt-in waives Postgres, not the runtime: undici breaks the same way.
    expect(() =>
      validateBootEnvironment({ LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL: 'true' }, { nodeVersion: 'v22.12.0' }),
    ).toThrow(BootConfigError);
  });
});

// Guard against drift: the constant duplicates `engines.node` out of necessity, since reading
// package.json at runtime from the packaged `dist/` is fragile. Duplicating is acceptable;
// duplicating WITHOUT locking both ends in the same commit is how a floor becomes fiction.
it('test_the_floor_in_code_matches_engines_node_in_package_json', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(
    readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
  ) as { engines?: { node?: string } };

  expect(pkg.engines?.node).toBe(`>=${NODE_VERSION_FLOOR}`);
});
