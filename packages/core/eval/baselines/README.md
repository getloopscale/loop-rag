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
