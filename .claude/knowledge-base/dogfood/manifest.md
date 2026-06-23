# Dogfood Manifest — TheoRag

Source-of-truth for the `/dogfood` (judge) skill. Per `.claude/rules/dogfood-golden-rule.md § 1`, declares the project's anchor scenario that, if it cannot be exercised on the team's own infrastructure, blocks any `production-ready` / `v1.0` claim.

## Anchor scenario

**Slug:** `rag-api-rest-e2e`

**Status:** `wired`

> Flipped `planned → wired` on 2026-06-22 (release v0.0.0-rc.35, slice `r4-api-dogfood-live-foundation`). First successful real-infrastructure run — real Postgres + pgvector, real OpenAI embeddings, real HTTP listener — persisted at `.claude/knowledge-base/dogfood/evidence/2026-06-22-215149-r4-api-dogfood-live-foundation/` with `verdict: DOGFOOD_PASS`, s001 9/9 + s002 5/5 `outcome: pass`, `openai_cost_usd > 0`. Bar for `running` (≥ 3 consecutive R4.1.x slices with green evidence) not yet met.

**Description:** Run `pnpm --filter @usetheo/rag-api dogfood-run` against the team's own infrastructure — real Postgres + pgvector (via the project `docker-compose.yaml`'s pgvector service), real OpenAI (API key in `.env`), real HTTP listener (kernel-assigned port via `@hono/node-server`). The runner exercises an evolutive catalog of scenarios under `packages/api/dogfood/scenarios/sN-{slug}/`. The first scenario `s001-collection-crud` (R4.1.1 baseline) validates `POST /v1/collections` four ways via real `fetch()` against real HTTP. Each new R4.1.x slice adds one folder.

**Why this scenario:** TheoRag's primary promise is to expose `@usetheo/rag` as an HTTP API that real users — not synthetic benchmarks — can call from real applications. If `pnpm dogfood-run` does not work against real infrastructure when the maintainers themselves invoke it, the v1.0 claim that "TheoRag is production-ready as a REST service" is unfounded.

## Status evolution

The `Status` field above transitions per `dogfood-golden-rule § 2`:

| Status | Definition | Bar to reach this |
|---|---|---|
| `planned` | Anchor identified; runner skill exists; no real-infrastructure run yet logged in evidence | T0.1–T5.2 of dogfood-run plan committed |
| `wired` (current) | Runner has executed end-to-end against real Postgres + real OpenAI at least once with evidence file persisted | First successful `pnpm --filter @usetheo/rag-api dogfood-run` against the dev machine writes an evidence file with `outcome: pass` ✓ (2026-06-22, v0.0.0-rc.35) |
| `running` | Anchor is **actively used by the team on real infrastructure** for ≥ 3 consecutive R4.1.x slices, each with persisted evidence | After R4.1.2 Collections+Postgres, R4.1.3 Documents, and R4.1.4 Retrievals each ship with green dogfood-run evidence |
| `paused` | Was `running`; explicitly stopped (documented reason — e.g., OpenAI cost ceiling exceeded, integration env down) | Requires written rationale in this file |
| `abandoned` | Anchor no longer pursued — requires ADR per golden rule § 6 | ADR + project-owner sign-off |

`/dogfood` accepts ONLY `running` as satisfying hard cap #2 (`anchor_not_running`). So no `production-ready` claim until ≥ 3 slices have ridden `running` status.

## Cross-references

- Golden rule (judge): `.claude/rules/dogfood-golden-rule.md`
- Producer: `.claude/rules/cycle-dogfood-run.md` + `.claude/skills/dogfood-run/SKILL.md`
- Runner: `packages/api/dogfood/runner.ts`
- First scenario: `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts`
- Evidence directory: `.claude/knowledge-base/dogfood/evidence/` (populated by dogfood-run runs)
- Project roadmap: `CLAUDE.md § Roadmap → Fase 4 → R4.1` (the slices that will drive Status → `running`)
