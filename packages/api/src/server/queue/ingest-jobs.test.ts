import { describe, expect, it } from 'vitest';

import { parseIngestConcurrency } from './ingest-jobs.js';

describe('parseIngestConcurrency', () => {
  it('is 4 unless the operator says another number', () => {
    expect([undefined, '', '1', '16'].map(parseIngestConcurrency)).toEqual([4, 4, 1, 16]);
  });

  it.each(['0', '-1', '1.5', 'many'])('refuses %s and names the variable', (raw) => {
    expect(() => parseIngestConcurrency(raw)).toThrow(/LOOPRAG_INGEST_CONCURRENCY/);
  });
});
