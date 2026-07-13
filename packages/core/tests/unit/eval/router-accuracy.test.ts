/**
 * ROADMAP-v7 M1 (T0.1, part A) — the heuristic router's classification accuracy against the gold
 * `stratum` labels in graphrag-v6-real.json. Pure (no infra): classify each gold question, compare to
 * its gold class, score per-class precision/recall/F1 + overall accuracy. This records the BASELINE the
 * M2 classifier upgrade must beat — the value is reported honestly, not asserted to a target (Rule 3).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { classifierMetrics } from '../../../src/domain/eval/classifier-metrics.js';
import { createHeuristicQueryClassifier } from '../../../src/domain/query-classifier/index.js';
import type { QueryClass } from '../../../src/domain/query-classifier/index.js';

const DATASET_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real.json', import.meta.url));
const CLASSES: readonly QueryClass[] = ['local_fact', 'global_sensemaking', 'multi_hop'];

interface GoldCase {
  readonly id: string;
  readonly question: string;
  readonly stratum: QueryClass;
}

function loadGold(): readonly GoldCase[] {
  const raw = JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as { cases: GoldCase[] };
  // Every M1-relevant case carries a stratum (the class label); ignore any stratum-less case.
  return raw.cases.filter((c) => CLASSES.includes(c.stratum));
}

describe('heuristic router accuracy on gold strata (ROADMAP-v7 M1 part A)', () => {
  it('test_heuristic_router_accuracy_on_gold_strata', async () => {
    const classifier = createHeuristicQueryClassifier();
    const gold = loadGold();
    expect(gold.length).toBeGreaterThanOrEqual(7); // 3 gs + 2 lf + 2 mh

    const pairs = await Promise.all(
      gold.map(async (c) => ({ gold: c.stratum, predicted: await classifier.classify(c.question) })),
    );
    const report = classifierMetrics(pairs, CLASSES);

    // Honest baseline: the accuracy + per-class recall are RECORDED (not asserted to a target). Assert
    // only that they are well-formed in [0,1] and every class is present — the number itself is M2's target.
    expect(report.accuracy).toBeGreaterThanOrEqual(0);
    expect(report.accuracy).toBeLessThanOrEqual(1);
    for (const c of CLASSES) {
      expect(report.per_class[c].recall).toBeGreaterThanOrEqual(0);
      expect(report.per_class[c].recall).toBeLessThanOrEqual(1);
    }
    // Surface the baseline for the M1 evidence (visible in the test log).
    // eslint-disable-next-line no-console
    console.log(
      `M1ACCURACY overall=${report.accuracy.toFixed(4)} ` +
        CLASSES.map((c) => `${c}[p=${report.per_class[c].precision.toFixed(2)},r=${report.per_class[c].recall.toFixed(2)},f1=${report.per_class[c].f1.toFixed(2)},n=${report.per_class[c].support}]`).join(' '),
    );
  });
});
