# Eval baselines

Each `eval-baseline-<dataset>[-openai].json` is the reference for `pnpm --filter looprag-core eval:live`.
A real run writes it; never edit the numbers by hand.

A run compares its scores with the file and exits with an error when a metric drops by more than
0.05 (`DEFAULT_THRESHOLDS`). The file does not change. To accept new scores, run once with
`LOOPRAG_EVAL_UPDATE_BASELINE=1` and commit the result with the reason.

The run uses the `k` of the baseline. `LOOPRAG_EVAL_K` changes it, and a `k` that differs from the
baseline is refused, because the scores are not comparable.

Files without `-openai` come from the stub embedder, whose vectors carry no meaning. They show that
the harness works and say nothing about search quality.

## Answers

`answers-v1.json` is the reference for `pnpm --filter looprag-core eval:answers`, which asks the
questions of `fixtures/answers-v1` in English and Portuguese. The tolerated drop of each score is in
`answer-scores.ts`. `LOOPRAG_EVAL_UPDATE_BASELINE=1` accepts new scores here too, and
`LOOPRAG_EVAL_OUTPUT_DIR` names a folder for the report and for every question, answer and verdict.

`fixtures/answers-v1/reference-labels.json` holds claims compared with the passages they cite by a
reader other than the judge, named in `labelled_by`. Today that reader is a model and not a person.
Some claims are answers of the product and others were changed on purpose to be wrong. A `supported`
of `null` means that nobody has read the claim yet. The report compares these labels with the judge.

`pnpm --filter looprag-core eval:judge` compares only the judge with the labels, three times, and
needs no database. It also reads `fixtures/answers-holdout/reference-labels.json`, whose claims were
all written for this check. Change the judge by its mistakes in `answers-v1`, and use the other sample
only to see whether the change holds there.
