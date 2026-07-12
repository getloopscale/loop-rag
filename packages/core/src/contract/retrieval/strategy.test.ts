/**
 * M22 T0.1 — RetrievalStrategySchema includes 'graph' (the shipped bounded graph retriever
 * is now a selectable strategy; #99).
 */
import { describe, expect, it } from 'vitest';

import { RetrievalStrategySchema } from './strategy.js';

describe('RetrievalStrategySchema', () => {
  it('accepts graph', () => {
    expect(RetrievalStrategySchema.safeParse('graph').success).toBe(true);
  });

  it('accepts global (ROADMAP-v5 M2)', () => {
    expect(RetrievalStrategySchema.safeParse('global').success).toBe(true);
  });

  it('still accepts the existing strategies', () => {
    for (const s of ['vector', 'keyword', 'hybrid'] as const) {
      expect(RetrievalStrategySchema.safeParse(s).success).toBe(true);
    }
  });

  it('rejects an unknown strategy', () => {
    expect(RetrievalStrategySchema.safeParse('ftp').success).toBe(false);
  });

  it('exposes exactly the five strategies', () => {
    expect([...RetrievalStrategySchema.options].sort()).toEqual(['global', 'graph', 'hybrid', 'keyword', 'vector']);
  });
});
