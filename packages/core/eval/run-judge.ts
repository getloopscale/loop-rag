/**
 * Measures only the judge of the answers: how often it agrees with the labelled claims.
 *
 * `pnpm --filter looprag-core eval:judge` needs `OPENAI_API_KEY` and no database. Every run is paid.
 * `answers-v1` is the sample to work on when the judge changes. `answers-holdout` tells whether the
 * change also holds on claims it was not made for, so do not adjust the judge to its mistakes.
 * `LOOPRAG_EVAL_JUDGE_MODEL` tries another model.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createOpenAILlmProvider } from '../src/domain/llm-providers/index.js';

import { judgeLabelledClaims, type ReferenceLabel } from './run-answers.js';
import { withLlmTimeout } from './with-llm-timeout.js';

const SETS = ['answers-v1', 'answers-holdout'];
/** The verdict of the model varies between calls, so one run says little. */
const ATTEMPTS = 3;

const apiKey = process.env['OPENAI_API_KEY'];
if (!apiKey) throw new Error('OPENAI_API_KEY is not set: this run needs a real model');
const model = process.env['LOOPRAG_EVAL_JUDGE_MODEL'];
const judge = withLlmTimeout(createOpenAILlmProvider({ apiKey, ...(model ? { model } : {}) }), 60_000);

process.stdout.write(`## Judge against the labels${model ? `, ${model}` : ''}\n`);
for (const set of SETS) {
  const path = fileURLToPath(new URL(`./fixtures/${set}/reference-labels.json`, import.meta.url));
  const labels = JSON.parse(readFileSync(path, 'utf8')) as ReferenceLabel[];
  const wrong = new Map<string, number>();
  process.stdout.write(`\n### ${set}\n\n| Attempt | Agrees | Kappa | Accepted, not supported | Rejected, supported |\n| --- | --- | --- | --- | --- |\n`);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const a = await judgeLabelledClaims(judge, labels);
    process.stdout.write(
      `| ${attempt} | ${a.agreed} of ${a.labelled} | ${a.kappa?.toFixed(2) ?? 'none'} | ${a.judge_too_lenient} | ${a.judge_too_strict} |\n`,
    );
    for (const d of a.disagreements) {
      const key = `${d.judge ? 'accepted' : 'rejected'}, ${d.label.language}: ${d.label.claim}`;
      wrong.set(key, (wrong.get(key) ?? 0) + 1);
    }
  }
  process.stdout.write('\n');
  for (const [claim, times] of wrong) process.stdout.write(`- ${times} of ${ATTEMPTS} ${claim}\n`);
}
