# ROADMAP-v8 M8 — north-star proof (global vs vector at scale) — 2026-07-15

<!-- machine-readable: verdict=NORTH_STAR_INCONCLUSIVE proxy_slope=0.120224586740747 proxy_r2=0.8321917808219181 gold_router_gs=0.3667 gold_vector_gs=0.7167 production_changed=false -->

## North-star verdict: **NORTH_STAR_INCONCLUSIVE**

INCONCLUSIVE — the gold-free community-hit proxy supports global at scale (advantage grows with corpus size) but it is coverage-not-quality (M5) AND the gold recall_at_k favors vector (v7-M7) AND at-scale answer-quality is not yet confirmed: the core "global beats vector on answer quality at true scale" question is unresolved. Production `strategy:'global'` stays UNCHANGED (STAY); the shipped v8 capability is scale observability + the fail-closed per-collection relax gate, ready to relax once answer-quality confirms. A definitive answer-quality-at-scale eval is the v9 follow-up.

## The evidence

- **M2 scale-law (gold-free community-hit PROXY):** advantage = 0.1202·ln(size) + 0.0525 (r²=0.832) over 4–16 docs — advantage POSITIVE at every tested size, growing with scale. A GO-shaped scale signal, but the proxy is COVERAGE, not answer quality (M5).
- **v7-M7 gold recall_at_k (the answer-shaped signal available):** router-global 0.3667 vs always-vector 0.7167 — vector BEAT global. The only gold-based signal favors vector.
- **Corpus size:** 4–16 docs — a trend within a bounded range, NOT true scale (ADR 0006 Disconfirming #3); the fit MUST NOT be extrapolated.
- **Regression status:** production `strategy:'global'` default UNCHANGED (STAY); no `src/` default diff; `local_fact`/`multi_hop` routing unaffected.

## The v8 story (M0–M7)

- **M0** corpus-scale eval harness · **M1** hypothesis test (GO-leaning, near-margin) · **M2** scale-law (advantage grows, no crossover, r²=0.83) · **M3** verdict fork → CONDITIONAL GO (ADR 0006).
- **M4** corpus-scale ingest throughput + cost bound (shipped) · **M5** hierarchical community-report quality → STAY_LEVEL_0 (all-levels lossy) · **M6** posture gate → STAY (fail-closed per-collection relax gate, pending answer-quality) · **M7** live dogfood at scale + scale observability (`/v1/analytics` scale section, DOGFOOD_PASS 8/8).

## What shipped (the thin-GO-path value, ADR-M8-3)

- Scale ingest throughput + cost bound (M4), the fail-closed per-collection posture gate (M6, ready to relax once answer-quality confirms), and per-collection scale observability (M7). Production default is UNCHANGED (vector/opt-in).
- **v9 follow-up:** a definitive answer-quality-at-scale eval (gold answers / LLM-judge at true scale) is the decisive measurement that would resolve the north-star MET vs FALSIFIED. An honest INCONCLUSIVE with three roadmaps of deferral resolved is the highest-value scientific outcome (M8 top-risk 1).

Reproduce: `pnpm --filter @usetheo/rag eval:v8-m8` (reads the committed M2 scale curve; no OpenAI needed).
