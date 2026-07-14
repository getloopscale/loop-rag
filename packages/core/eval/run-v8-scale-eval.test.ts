/**
 * ROADMAP-v8 M0 T3.1 — unit test for the corpus-scale measurement orchestrator's
 * LOAD-BEARING correctness: stratum → metric routing.
 *
 * With an INJECTED fake `retrieve` (deterministic, NO OpenAI/Postgres — EC-1 DIP
 * seam), assert that:
 *   - factoid strata (gold present) get recall, and get NO global_hit_rate;
 *   - the global stratum (no gold) gets community-hit-rate, and gets NO recall.
 * This is the invariant the plan calls "the load-bearing correctness".
 */
import { describe, expect, it } from 'vitest';

import type { EvalDataset } from '../src/domain/eval/index.js';

import { runV8ScaleEval } from './run-v8-scale-eval.js';
import type { V8Retrieved } from './run-v8-scale-eval.js';

/** A factoid dataset: two strata with gold, matched on document_id. */
const factoidDataset: EvalDataset & { matchOn?: 'id' | 'document_id' } = {
  k: 5,
  matchOn: 'document_id',
  cases: [
    { id: 'lf-1', stratum: 'local_fact', question: 'q-lf', gold_chunk_ids: ['doc-a'] },
    { id: 'mh-1', stratum: 'multi_hop', question: 'q-mh', gold_chunk_ids: ['doc-b'] },
  ],
};

/** A global dataset: one stratum, no gold. */
const globalDataset: EvalDataset = {
  k: 5,
  cases: [{ id: 'gq-1', stratum: 'global_sensemaking', question: 'q-gs', gold_chunk_ids: [] }],
};

describe('run-v8-scale-eval routing', () => {
  it('v8_scale_eval_routes_metric_by_stratum', async () => {
    // Arrange — a deterministic fake retrieve (no I/O). Global strategy tags a
    // community_id (a genuine community-report hit); vector strategy does not.
    // Factoid retrievals return the gold document id so recall is measurable.
    const fakeRetrieve = (question: string, strategy: 'global' | 'vector'): Promise<readonly V8Retrieved[]> => {
      if (question === 'q-gs') {
        return Promise.resolve(
          strategy === 'global'
            ? [{ chunk_id: 'c-global', metadata: { community_id: 'com-1' } }]
            : [{ chunk_id: 'c-vec' }],
        );
      }
      // factoid: return the gold document id as the chunk_id (matchOn document_id).
      const gold = question === 'q-lf' ? 'doc-a' : 'doc-b';
      return Promise.resolve([{ chunk_id: gold }]);
    };

    // Act
    const report = await runV8ScaleEval({ retrieve: fakeRetrieve, factoidDataset, globalDataset });

    // Assert — factoid strata: recall defined, global_hit_rate undefined.
    expect(report.per_stratum.local_fact.recall_global).toBeGreaterThan(0);
    expect(report.per_stratum.local_fact.recall_vector).toBeGreaterThan(0);
    expect(report.per_stratum.local_fact.global_hit_rate).toBeUndefined();
    expect(report.per_stratum.local_fact.vector_hit_rate).toBeUndefined();

    expect(report.per_stratum.multi_hop.recall_global).toBeGreaterThan(0);
    expect(report.per_stratum.multi_hop.global_hit_rate).toBeUndefined();

    // Assert — global stratum: hit-rate defined, recall undefined.
    expect(report.per_stratum.global_sensemaking.global_hit_rate).toBe(1);
    expect(report.per_stratum.global_sensemaking.vector_hit_rate).toBe(0);
    expect(report.per_stratum.global_sensemaking.recall_global).toBeUndefined();
    expect(report.per_stratum.global_sensemaking.recall_vector).toBeUndefined();
  });

  it('routing_test_runs_without_io', async () => {
    // The fake retrieve touches no OpenAI/Postgres; the report is produced purely.
    const emptyRetrieve = (): Promise<readonly V8Retrieved[]> => Promise.resolve([]);
    const report = await runV8ScaleEval({
      retrieve: emptyRetrieve,
      factoidDataset,
      globalDataset,
    });
    // Empty retrievals → recall 0 for factoid, hit-rate 0 for global; still routed.
    expect(report.per_stratum.local_fact.recall_global).toBe(0);
    expect(report.per_stratum.global_sensemaking.global_hit_rate).toBe(0);
    // Counts default to zero when no ingest is injected; cost elapsed is a number.
    expect(report.counts).toEqual({ docs: 0, chunks: 0, communities: 0 });
    expect(typeof report.cost.elapsed_ms).toBe('number');
  });
});
