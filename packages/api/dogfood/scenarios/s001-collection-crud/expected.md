# Scenario s001-collection-crud — Expected results

## Purpose

End-to-end validation of the full `/v1/collections` CRUD surface as a real user would observe it — over real HTTP, not via the in-process `app.request()` shortcut. This is the **integration layer** for `@usetheo/rag-api` per `testing.md` pyramid + `cycle-dogfood-run.md` (E2E lane).

This is the **first** entry of `packages/api/dogfood/scenarios/sN-{slug}/`. Each future slice (R4.1.2 collections+postgres, R4.1.3 documents, R4.1.4 retrievals, ...) appends `s002-`, `s003-`, ... folders here; the runner runs the whole catalog lexicographically.

## Sub-cases (9 — R4.1.1 baseline + R4.1.2 persistence_roundtrip_pg)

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

### Persistence proof (R4.1.2 added — env-gated by `SLICE_SLUG=r4-api-collections-pg`)

| # | Name | Request | Expected response |
|---|---|---|---|
| 9 | `persistence_roundtrip_pg` | When `SLICE_SLUG=r4-api-collections-pg`: POST a collection then open own `pg.Client` and run `SELECT id, name FROM collections WHERE id = $1`. Otherwise: skipped-as-passed (no action). | When env-gated ON: row found in DB with matching id + name (proves persistence reached Postgres, not just Map). When env-gated OFF: `passed: true` (no-op for non-pg slices). |

## What good looks like

- All sub-cases `passed: true` (8/8 for non-pg slices and rc.9 baseline; 9/9 when `SLICE_SLUG=r4-api-collections-pg`)
- `outcome: "pass"` in the ScenarioResult
- `failed: 0`, `passed: 9`, `sub_cases: 9` (sub-case 9 always present in array; skipped-as-passed when env-gated off — preserves regression detector signal)
- Runner emits `verdict: DOGFOOD_PASS` (assuming no regressions vs same-slice baseline)
- Evidence file under `.claude/knowledge-base/dogfood/evidence/{date}-{slice}/` with `outcome: pass`

## What "partial" or "fail" would mean

- **partial** — at least one sub-case passed AND at least one failed. Likely cause: a handler change that breaks one assertion while preserving others. INVESTIGATE the failing sub-case's error message in `run.json`.
- **fail** — all sub-cases failed. Likely cause: handler broken at the top (e.g., always 500), or server didn't boot. CHECK the server log section in `run.md` (if any) and re-run with `DEBUG=*` env to capture more detail.

## What this scenario does NOT exercise

- OpenAI calls — collections endpoint does not ingest documents
- Authentication — R4.1 has no auth (R4.1.x-auth-baseline future slice)
- Validation error paths (invalid body, malformed JSON) — covered by contract tests, NOT by dogfood

## Postgres persistence coverage (R4.1.2)

- Sub-cases 1-8 run identically against the Postgres-backed repo when `SLICE_SLUG=r4-api-collections-pg` (regression detector confirms HTTP behavior preserved across the DIP swap).
- Sub-case 9 (`persistence_roundtrip_pg`) explicitly proves persistence by SELECT-ing the row back from the DB independent of the HTTP read path.
- When `SLICE_SLUG` is unset (rc.9 baseline OR other slices that don't exercise Postgres), sub-case 9 returns skipped-as-passed; backward compat preserved (8 effective sub-cases run, 9th is a no-op).

## Dependencies

- `@usetheo/rag-api` server bootable via `createApp()` from `packages/api/src/server/app.ts`
- Server listens on a kernel-assigned port (runner passes `baseUrl`)
- Node-native `fetch` (Node ≥ 18 — already satisfied by engines `>=20.6.0`)

## Concurrency safety

All 9 sub-cases are executed via `Promise.all` because each one creates its OWN collection (no cross-sub-case dependency). Per F-dom-1 absorbed in `eec8c98`, every `createApp()` call now constructs a fresh `CollectionsRepository` (in-memory OR Postgres-injected) — no module-level singleton leak. Sub-case 9 (`persistence_roundtrip_pg`) opens its own `pg.Client` independent of the runner's pool, so concurrent Promise.all execution does not contend with the app's pool.
