/**
 * Unit tests for resolveQueue + JOB_NAMES — mirror of `resolvePool` tests
 * in `packages/api/src/server.test.ts` (same DIP shape; same warn-on-empty
 * contract). The `buildQueue` slot is the test seam — no real pg-boss
 * connection is opened.
 */
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import { JOB_NAMES, resolveQueue } from './queue.js';

describe('resolveQueue (lib/queue.ts env→Boss)', () => {
  it('returns undefined AND warns when LOOPKNOWLEDGE_PG_URI is absent', () => {
    const warn = vi.fn<(msg: string) => void>();
    const buildQueue = vi.fn<(config: PgBoss.ConstructorOptions) => PgBoss>();

    const result = resolveQueue({ env: {}, warn, buildQueue });

    expect(result).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[0]).toMatch(/LOOPKNOWLEDGE_PG_URI not set/);
    expect(warn.mock.calls[0]?.[0]).toMatch(/queue/);
    expect(buildQueue).not.toHaveBeenCalled();
  });

  it('builds a Boss with connectionString when LOOPKNOWLEDGE_PG_URI is set', () => {
    const warn = vi.fn<(msg: string) => void>();
    const fakeBoss = { __marker: 'fake-boss' } as unknown as PgBoss;
    const buildQueue = vi.fn<(config: PgBoss.ConstructorOptions) => PgBoss>(
      () => fakeBoss,
    );

    const result = resolveQueue({
      env: { LOOPKNOWLEDGE_PG_URI: 'postgresql://user:pass@host:5432/db' },
      warn,
      buildQueue,
    });

    expect(result).toBe(fakeBoss);
    expect(warn).not.toHaveBeenCalled();
    expect(buildQueue).toHaveBeenCalledOnce();
    const config = buildQueue.mock.calls[0]?.[0];
    expect(config?.connectionString).toBe('postgresql://user:pass@host:5432/db');
    expect(config?.application_name).toBe('looprag-api');
  });
});

describe('JOB_NAMES const', () => {
  it('is a frozen record with INGEST_DOCUMENT entry (extension requires r4-api ADR)', () => {
    expect(Object.isFrozen(JOB_NAMES)).toBe(true);
    expect(JOB_NAMES.INGEST_DOCUMENT).toBe('ingest_document');
    expect(() => {
      // @ts-expect-error — runtime mutation forbidden by Object.freeze
      JOB_NAMES.INGEST_DOCUMENT = 'mutated';
    }).toThrow();
  });
});
