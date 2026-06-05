# Scenario s001-collection-crud — Expected results

## Purpose

End-to-end validation that `POST /v1/collections` works as a real user would observe it — over real HTTP, not via the in-process `app.request()` shortcut. Mirrors the smoke + contract test cases but executes them as part of the evolutive dogfood suite.

This is the **first** entry of `packages/api/dogfood/scenarios/sN-{slug}/`. Each future slice (R4.1.2 collections+postgres, R4.1.3 documents, R4.1.4 retrievals, ...) appends `s002-`, `s003-`, ... folders here; the runner runs the whole catalog lexicographically.

## Sub-cases (4)

| # | Name | Request | Expected response |
|---|---|---|---|
| 1 | `status201_with_id` | `POST /v1/collections` with body `{}` | `201` + body `{ id: /^col_[a-z0-9]+$/, name: null, created_at: ISO8601 }` with `id.length >= 8` |
| 2 | `echoes_provided_name` | `POST /v1/collections` with body `{ "name": "dogfood-s001" }` | `201` + body's `name === "dogfood-s001"` |
| 3 | `consecutive_calls_different_ids` | Two POSTs with `{}` body | Both `201`, but `body1.id !== body2.id` (proves cuid2 is wired, not hardcoded) |
| 4 | `no_body_returns_201` | `POST /v1/collections` with NO body and NO content-type header | `201` + body's `id.startsWith("col_")` (proves Hono parses absent body as `{}`) |

## What good looks like

- All 4 sub-cases `passed: true`
- `outcome: "pass"` in the ScenarioResult
- `failed: 0`, `passed: 4`, `sub_cases: 4`
- Runner emits `verdict: DOGFOOD_PASS` (assuming no regressions vs same-slice baseline)
- Evidence file under `.claude/knowledge-base/dogfood/evidence/{date}-{slice}/` with `outcome: pass`

## What "partial" or "fail" would mean

- **partial** — at least one sub-case passed AND at least one failed. Likely cause: a handler change that breaks one assertion (e.g., name not echoed) while preserving others. INVESTIGATE the failing sub-case's error message in `run.json`.
- **fail** — all 4 sub-cases failed. Likely cause: handler broken at the top (e.g., always 500), or server didn't boot. CHECK the server log section in `run.md` (if any) and re-run with `DEBUG=*` env to capture more detail.

## What this scenario does NOT exercise

- OpenAI calls — collections endpoint does not ingest documents
- Postgres persistence — current store is in-memory (R4.1.1 baseline); R4.1.2 will swap to Postgres and this scenario will keep passing
- Authentication — R4.1 has no auth (R4.1.x-auth-baseline future slice)
- Error paths (invalid body, malformed JSON) — covered by contract tests, NOT by dogfood

## Dependencies

- `@usetheo/rag-api` server bootable via `createApp()` from `packages/api/src/server/app.ts`
- Server listens on a kernel-assigned port (runner passes `baseUrl`)
- Node-native `fetch` (Node ≥ 18 — already satisfied by engines `>=20.6.0`)
