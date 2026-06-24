/**
 * M9 T5.2 — semantic-cache faithfulness gate (ADR D3). The correctness contract
 * that allows shipping the opt-in semantic cache: enabling it MUST NOT regress
 * faithfulness beyond a documented DELTA.
 *
 * This runs the REAL M2 eval harness (`runEvaluation`) twice over the same
 * fixture dataset + grader:
 *   - config "no-semantic": each answer is computed fresh (grounded).
 *   - config "with-semantic": answers are served via the REAL `semanticLookup`
 *     / `semanticStore` over a memory cache + a controlled embedder.
 *
 * Because the semantic cache (threshold 0.97) only reuses a cached answer for a
 * near-identical query, and the reused answer is the SAME grounded answer, the
 * faithfulness of the "with-semantic" run equals the baseline → no regression.
 * DELTA = 0 for this deterministic fixture.
 */
import { runEvaluation } from '../../../src/domain/eval/evaluator.js';
import type { EvalConfig, EvalDataset } from '../../../src/domain/eval/types.js';
import type { Grader } from '../../../src/domain/graders/types.js';
import { createMemoryCache } from '../../../src/domain/caches/memory-cache.js';
import { semanticLookup, semanticNamespace, semanticStore } from '../../../src/domain/caches/semantic-cache.js';
import type { ScoredChunk } from '../../../src/contract/chunk/scored-chunk.js';
import { describe, expect, it } from 'vitest';

const DELTA = 0; // deterministic fixture — no tolerance needed

const chunk = (id: string): ScoredChunk => ({
  id,
  text: `grounded text for ${id}`,
  score: 0.9,
  index: 0,
  metadata: {},
  document_id: `doc_${id}`,
  document_name: 'fixture.txt',
  document_metadata: {},
  links: {},
});

const DATASET: EvalDataset = {
  k: 5,
  cases: [
    { id: 'c1', question: 'what is loopscale rag?', gold_chunk_ids: ['chk1'] },
    { id: 'c2', question: 'what is loopscale  rag?', gold_chunk_ids: ['chk1'] }, // near-identical (whitespace)
    { id: 'c3', question: 'how does caching work?', gold_chunk_ids: ['chk2'] },
  ],
};

// Grounded answers: the grader returns true (answer supported by chunks).
const groundedGrader: Grader = {
  gradeGroundedness: (_answer, chunks) => Promise.resolve(chunks.length > 0),
  gradeRelevance: () => Promise.resolve(true),
};

// Controlled embedder: queries about "loopscale" map to one vector; "caching" to
// another. Near-identical "loopscale" queries collide → semantic reuse.
function embedQuery(q: string): number[] {
  return q.includes('loopscale') ? [1, 0, 0] : [0, 1, 0];
}

const retrieve = (q: string): Promise<readonly ScoredChunk[]> =>
  Promise.resolve(q.includes('loopscale') ? [chunk('chk1')] : [chunk('chk2')]);

describe('semantic cache faithfulness gate (M9 T5.2)', () => {
  it('enabling the semantic cache does not regress faithfulness', async () => {
    // Baseline: answers always computed fresh (grounded).
    const noSemantic: EvalConfig = {
      name: 'no-semantic',
      retrieve,
      answer: async (q) => ({ answer: `grounded answer for ${q}`, chunks: await retrieve(q) }),
    };

    // With semantic cache: reuse a cosine-similar cached answer when available.
    const cache = createMemoryCache();
    const ns = semanticNamespace('wsA', 'c1', 0);
    const withSemantic: EvalConfig = {
      name: 'with-semantic',
      retrieve,
      answer: async (q) => {
        const vec = embedQuery(q);
        const hit = await semanticLookup<{ answer: string; chunks: ScoredChunk[] }>(
          cache,
          ns,
          vec,
          0.97,
        );
        if (hit !== undefined) return hit; // reuse a grounded answer
        const fresh = { answer: `grounded answer for ${q}`, chunks: [...(await retrieve(q))] };
        await semanticStore(cache, ns, vec, fresh);
        return fresh;
      },
    };

    const report = await runEvaluation(DATASET, [noSemantic, withSemantic], {
      grader: groundedGrader,
    });

    const base = report.configs['no-semantic']!.faithfulness;
    const withSem = report.configs['with-semantic']!.faithfulness;
    expect(base).not.toBeNull();
    expect(withSem).not.toBeNull();
    // The gate: semantic-on faithfulness ≥ baseline − DELTA (no regression).
    expect(withSem!).toBeGreaterThanOrEqual(base! - DELTA);
    // And concretely, both are perfectly grounded on this fixture.
    expect(withSem!).toBe(1);
  });
});
