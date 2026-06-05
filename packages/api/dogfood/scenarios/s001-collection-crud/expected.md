# Scenario s001-collection-crud — Expected results

## Purpose

End-to-end validation of the full `/v1/collections` CRUD surface as a real user would observe it — over real HTTP, not via the in-process `app.request()` shortcut. This is the **integration layer** for `@usetheo/rag-api` per `testing.md` pyramid + `cycle-dogfood-run.md` (E2E lane).

This is the **first** entry of `packages/api/dogfood/scenarios/sN-{slug}/`. Each future slice (R4.1.2 collections+postgres, R4.1.3 documents, R4.1.4 retrievals, ...) appends `s002-`, `s003-`, ... folders here; the runner runs the whole catalog lexicographically.

## Sub-cases (8 — full R4.1.1 baseline coverage)

### POST `/v1/collections` (R4.1.1 initial — committed in v0.0.0-rc.9)

| # | Name | Request | Expected response |
|---|---|---|---|
| 1 | `status201_with_id` | `POST /v1/collections` with body `{}` | `201` + body `{ id: /^col_[a-z0-9]+$/, name: null, created_at: ISO8601 }` with `id.length >= 8` |
| 2 | `echoes_provided_name` | `POST /v1/collections` with body `{ "name": "dogfood-s001" }` | `201` + body's `name === "dogfood-s001"` |
| 3 | `consecutive_calls_different_ids` | Two POSTs with `{}` body | Both `201`, but `body1.id !== body2.id` (proves cuid2 is wired, not hardcoded) |
| 4 | `no_body_returns_201` | `POST /v1/collections` with NO body and NO content-type header | `201` + body's `id.startsWith("col_")` (proves Hono parses absent body as `{}`) |

### GET / PATCH / DELETE (R4.1.1 close-out — added with collections-baseline completion)

| # | Name | Request | Expected response |
|---|---|---|---|
| 5 | `list_includes_created` | POST a collection, then `GET /v1/collections` | `200` + `body.items[]` contains the created collection's id |
| 6 | `get_by_id_roundtrip` | POST then `GET /v1/collections/{id}`; plus `GET /v1/collections/col_does_not_exist_xyz` | `200` with matching `{id, name}` + 404 on unknown id with `{ error: "collection_not_found", id }` |
| 7 | `patch_rename` | POST then `PATCH /v1/collections/{id}` body `{ name: "patch-renamed" }`; plus PATCH on unknown id | `200` with updated name + 404 on unknown id |
| 8 | `delete_removes` | POST then `DELETE /v1/collections/{id}`; verify `GET` then 404; second DELETE | `204` no body + GET after DELETE 404 + second DELETE 404 (operator-visible idempotency) |

## What good looks like

- All 8 sub-cases `passed: true`
- `outcome: "pass"` in the ScenarioResult
- `failed: 0`, `passed: 8`, `sub_cases: 8`
- Runner emits `verdict: DOGFOOD_PASS` (assuming no regressions vs same-slice baseline)
- Evidence file under `.claude/knowledge-base/dogfood/evidence/{date}-{slice}/` with `outcome: pass`

## What "partial" or "fail" would mean

- **partial** — at least one sub-case passed AND at least one failed. Likely cause: a handler change that breaks one assertion while preserving others. INVESTIGATE the failing sub-case's error message in `run.json`.
- **fail** — all sub-cases failed. Likely cause: handler broken at the top (e.g., always 500), or server didn't boot. CHECK the server log section in `run.md` (if any) and re-run with `DEBUG=*` env to capture more detail.

## What this scenario does NOT exercise

- OpenAI calls — collections endpoint does not ingest documents
- Postgres persistence — current store is in-memory (R4.1.1 baseline); R4.1.2 will swap to Postgres and this scenario will keep passing
- Authentication — R4.1 has no auth (R4.1.x-auth-baseline future slice)
- Validation error paths (invalid body, malformed JSON) — covered by contract tests, NOT by dogfood

## Dependencies

- `@usetheo/rag-api` server bootable via `createApp()` from `packages/api/src/server/app.ts`
- Server listens on a kernel-assigned port (runner passes `baseUrl`)
- Node-native `fetch` (Node ≥ 18 — already satisfied by engines `>=20.6.0`)

## Concurrency safety

All 8 sub-cases are executed via `Promise.all` because each one creates its OWN collection (no cross-sub-case dependency). Per F-dom-1 absorbed in `eec8c98`, the API now defaults to a fresh `InMemoryCollectionsRepository` per `createApp()` call, so the singleton-leak that would have made Promise.all unsafe is closed.
