/**
 * M2 eval-harness DEMONSTRATION runner.
 *
 * ⚠️  HONESTY LABEL (Unbreakable Rule 3 / EC-3): this runner scores three RIGGED
 * stub configs over a tiny hand-labeled fixture. The `corrective` config's
 * `retrieve` returns the gold chunks by construction; `baseline` misses them.
 * So `corrective.recall_at_k >= baseline.recall_at_k` holds BY CONSTRUCTION.
 *
 * What this PROVES: the harness can detect + report a recall/MRR/faithfulness
 * difference between configs, and the metric math is correct end-to-end.
 * What this does NOT prove: that the real `corrective`/`self_check` pipeline
 * improves real answers — that requires the SAME Evaluator wired to live
 * retrieve/answer fns against a labeled production corpus (deferred; see the
 * eval-harness plan Drawbacks + ROADMAP M2 DoD).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { ScoredChunk } from '../src/contract/chunk/scored-chunk.js';
import { runEvaluation } from '../src/domain/eval/index.js';
import type { EvalCase, EvalConfig, EvalDataset, EvalReport } from '../src/domain/eval/index.js';
import { createStubGrader } from '../src/domain/graders/stub-grader.js';

interface FixtureFile {
  readonly k: number;
  readonly cases: readonly EvalCase[];
}

function loadDataset(): EvalDataset {
  const path = fileURLToPath(new URL('./fixtures/dataset.json', import.meta.url));
  const raw = JSON.parse(readFileSync(path, 'utf8')) as FixtureFile;
  return { k: raw.k, cases: raw.cases };
}

function chunk(id: string): ScoredChunk {
  return {
    id,
    text: `text of ${id}`,
    score: 0.9,
    index: 0,
    metadata: {},
    document_id: `doc_${id}`,
    document_name: 'fixture.md',
    document_metadata: {},
    links: {},
    content_type: 'text',
  };
}

/**
 * Build the three rigged demonstration configs over a dataset.
 * - baseline: retrieves an irrelevant chunk (misses gold) → recall 0.
 * - self_check: retrieves gold → recall 1; has an answer fn → faithfulness graded.
 * - corrective: retrieves gold → recall 1 (models the corrective re-retrieve win).
 */
export function demoConfigs(dataset: EvalDataset): readonly EvalConfig[] {
  const goldFor = (question: string): ScoredChunk => {
    const found = dataset.cases.find((c) => c.question === question);
    const goldId = found?.gold_chunk_ids[0] ?? 'chk_missing';
    return chunk(goldId);
  };
  return [
    { name: 'baseline', retrieve: () => Promise.resolve([chunk('chk_irrelevant')]) },
    {
      name: 'self_check',
      retrieve: (q) => Promise.resolve([goldFor(q)]),
      answer: (q) => Promise.resolve({ answer: `grounded answer to "${q}"`, chunks: [goldFor(q)] }),
    },
    { name: 'corrective', retrieve: (q) => Promise.resolve([goldFor(q)]) },
  ];
}

export async function runFixtures(): Promise<EvalReport> {
  const dataset = loadDataset();
  return runEvaluation(dataset, demoConfigs(dataset), {
    grader: createStubGrader({ grounded: true }),
    // Deterministic clock so the demonstration report is byte-stable across runs.
    now: ((): (() => number) => {
      let t = 0;
      return () => {
        const v = t;
        t += 1;
        return v;
      };
    })(),
  });
}

function render(report: EvalReport): string {
  const lines: string[] = [];
  lines.push('=== eval-harness DEMONSTRATION (rigged fixtures — NOT a production quality result) ===');
  lines.push(`k = ${report.k}`);
  lines.push('config       recall@k   mrr      faithfulness   evaluated/cases  errored');
  for (const [name, r] of Object.entries(report.configs)) {
    const faith = r.faithfulness === null ? 'n/a' : r.faithfulness.toFixed(3);
    const coverage = `${r.evaluated}/${r.cases}`;
    lines.push(
      `${name.padEnd(12)} ${r.recall_at_k.toFixed(3).padEnd(10)} ${r.mrr.toFixed(3).padEnd(8)} ${faith.padEnd(14)} ${coverage.padEnd(16)} ${r.errored}`,
    );
  }
  lines.push('Note: corrective/self_check beat baseline BY CONSTRUCTION (rigged retrieve).');
  lines.push('This validates the harness + metric math, not real pipeline quality.');
  lines.push('Means are over `evaluated` cases only; cost is not measured (no LLM cost on fixtures).');
  return lines.join('\n');
}

// Run when invoked directly (pnpm --filter @usetheo/rag eval).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runFixtures()
    .then((report) => {
      process.stdout.write(render(report) + '\n');
    })
    .catch((err: unknown) => {
      process.stderr.write(`eval run failed: ${String(err)}\n`);
      process.exitCode = 1;
    });
}
