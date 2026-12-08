/**
 * ROADMAP-v9 M2 T1.1 — `RetrievalStrategySchema` carries exactly the three
 * strategies that do something. `'graph'` and `'global'` are removed (ADR 0009);
 * the rejection names the removal instead of silently falling back to vector.
 */
import { describe, expect, it } from 'vitest';

import { REMOVED_STRATEGY_MESSAGE, RetrievalStrategySchema } from './strategy.js';

describe('RetrievalStrategySchema', () => {
  it('rejects graph with a message naming the removal', () => {
    const parsed = RetrievalStrategySchema.safeParse('graph');
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('rejects global with a message naming the removal', () => {
    const parsed = RetrievalStrategySchema.safeParse('global');
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(REMOVED_STRATEGY_MESSAGE);
  });

  it('still accepts the three surviving strategies', () => {
    for (const s of ['vector', 'keyword', 'hybrid'] as const) {
      expect(RetrievalStrategySchema.safeParse(s).success).toBe(true);
    }
  });

  it('rejects an unknown strategy', () => {
    expect(RetrievalStrategySchema.safeParse('ftp').success).toBe(false);
  });

  it('exposes exactly the three surviving strategies', () => {
    expect([...RetrievalStrategySchema.options].sort()).toEqual(['hybrid', 'keyword', 'vector']);
  });

  it('names the removal AND the replacement in the message', () => {
    expect(REMOVED_STRATEGY_MESSAGE).toContain('graph');
    expect(REMOVED_STRATEGY_MESSAGE).toContain('global');
    expect(REMOVED_STRATEGY_MESSAGE).toContain('hybrid');
  });
});
