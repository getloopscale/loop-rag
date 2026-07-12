/**
 * #104 T0.1 — reingestMetadata clears the server-authoritative `ocr_gap` so a re-ingest
 * (raw / url / file) never keeps a stale scanned-PDF flag; the ingest re-derives it.
 */
import { describe, expect, it } from 'vitest';

import { reingestMetadata } from './helpers.js';

describe('reingestMetadata (#104 stale-flag-clear)', () => {
  it('strips a stale ocr_gap (and still strips job_id, preserves other keys)', () => {
    const next = reingestMetadata({ ocr_gap: true, job_id: 'j1', keep: 'me' }, { keep: 'updated' });
    expect(next['ocr_gap']).toBeUndefined();
    expect(next['job_id']).toBeUndefined();
    expect(next['keep']).toBe('updated');
  });

  it('is a no-op for a document without ocr_gap', () => {
    const next = reingestMetadata({ a: 1 }, { b: 2 });
    expect(next).toMatchObject({ a: 1, b: 2 });
    expect('ocr_gap' in next).toBe(false);
  });
});
