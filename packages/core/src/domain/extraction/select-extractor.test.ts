import { describe, expect, it } from 'vitest';

import type { Extraction, GraphExtractor } from './graph-extractor.js';
import { selectExtractor } from './select-extractor.js';

const EMPTY: Extraction = { entities: [], edges: [] };
const llm: GraphExtractor = { extract: () => Promise.resolve(EMPTY) };
const heuristic: GraphExtractor = { extract: () => EMPTY };

describe('selectExtractor (v7 M6)', () => {
  it('test_selectExtractor_picks_llm_at_threshold', () => {
    expect(selectExtractor({ signal: 0.5, threshold: 0.5, llm, heuristic })).toBe(llm);
  });

  it('test_selectExtractor_picks_llm_above_threshold', () => {
    expect(selectExtractor({ signal: 0.9, threshold: 0.5, llm, heuristic })).toBe(llm);
  });

  it('test_selectExtractor_picks_heuristic_below_threshold', () => {
    expect(selectExtractor({ signal: 0.4, threshold: 0.5, llm, heuristic })).toBe(heuristic);
  });

  it('test_selectExtractor_returns_a_GraphExtractor', () => {
    const chosen = selectExtractor({ signal: 1, threshold: 0.5, llm, heuristic });
    expect(typeof chosen.extract).toBe('function');
  });

  it('test_selectExtractor_is_pure_same_identity', () => {
    const a = selectExtractor({ signal: 0.6, threshold: 0.5, llm, heuristic });
    const b = selectExtractor({ signal: 0.6, threshold: 0.5, llm, heuristic });
    expect(a).toBe(b); // same-identity extractor, no side effects
  });
});
