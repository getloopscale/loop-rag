# ROADMAP-v8 M1 hypothesis test — 2026-07-14

Successful runs: 3 (>=3 required for a rigorous verdict).

# ROADMAP-v8 M1 hypothesis test — router-global vs always-vector (mean±std over runs)

| stratum | metric | router | vector |
|---|---|---|---|
| global_sensemaking | community-hit | 0.38±0.27 | 0.00±0.00 |
| local_fact | recall@k | 0.00±0.00 | 0.00±0.00 |
| multi_hop | recall@k | 0.00±0.00 | 0.00±0.00 |

GO rule: router-global community-hit − vector community-hit ≥ 0.10 AND no factoid regression.

VERDICT: GO


Router classifier accuracy (guardrail): 50.0% over 16 queries.

Reproduce: `pnpm --filter looprag eval:v8-m1` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).
