# Review: dogfood program (DF0 + DF1 batches 1–3, DF2, DF3)

**Date:** 2026-07-11
**Reviewer:** 1 independent fresh-eyes agent (general-purpose) over the last 8 commits' diff
**Scope:** production contract fixes (#95 `context_aware` optional, #96 `collection` → `collection_id`), `packages/mcp/src/tools.ts`, `packages/api/dogfood/runner.ts`, and the dogfood helpers + scenarios s000/s003/s004/s006/s007/s008/s009/s010/s011/s012/s013.
**Verdict:** READY_TO_MERGE (0 BLOCKER, 0 HIGH)

## Contract-drift check — PASS

`collection_id` (#96) and `context_aware` (#95) are fully aligned across core ↔ mcp ↔ server:

- Server reads `body.collection_id` on the document-create path (`packages/api/src/server/handlers/documents.ts:181,398,459,481,533`); the old `collection` field name appears nowhere on that path.
- The `.collection` reads that remain belong to a **different** contract (`RetrieveParams` / webhook filtering) and must not be renamed — no cross-contamination.
- `context_aware`: the strict `POST /v1/collections` schema (`collections.ts:71-74`, `.strict()`) never accepts it; dropping it from the create-params type is correct. Remaining references are the DB schema default + the read-side `Collection` response contract (both correct).

## Findings

| Sev | ID | File | Summary | Status |
|---|---|---|---|---|
| MEDIUM | M1 | s013-mcp-tools/scenario.ts:55-58 | Comment claimed 503/404-tolerance ("WARN-only") for ingest/retrieve/ask, but the code hard-fails on `isError` — comment↔code honesty gap | **FIXED** (comment corrected: the runner's Postgres+queue hard-cap guarantees the worker, so these tools legitimately hard-assert success) |
| LOW | L2 | s007/scenario.ts:34-37 | `document_retry_not_retryable` asserts 422 without asserting seed `ready`; holds for ready|processing, would flip only if ingest truly `failed` | Accepted (determinism smell; retry-on-non-failed is 422 for all non-failed states) |
| LOW | L3 | s010/scenario.ts:29-45 | Adaptive `{201,503}`/`{422,503}`/`{404,503}` does not assert the 503 body shape (fail-closed vs incidental) | Accepted (a 500 or wrong 2xx still fails — no real error can slip through) |
| LOW | L4 | runner.ts:165 | `void isPgBoundSlug;` keeps a now-unconditional import "used" for future re-introduction | Accepted (intentional, honestly commented; not flagged as unused by CQ) |
| INFO | I5 | runner.ts:196-197 | Runner mutates `process.env['LOOPKNOWLEDGE_API_KEY']` — process-global, but confined to the harness process | Accepted |
| INFO | I6 | runner.ts / app.ts:481 | `rateLimitRpm` ceiling is per-instance (not env/global); production boot unaffected; operator override respected | Positive |
| INFO | I7 | _helpers/evidence.ts | No secrets in evidence files or logs (diff-wide scan empty); CHANGELOG updated (Rule 6) | Positive |

## Coverage honesty

- s003/s004 gate the OpenAI-bound happy path on an unconditional `seed_ready_*` sub-case that **fails** if the corpus never reaches `ready` — a broken embedding pipeline is surfaced, not swallowed.
- s010 adaptive assertions are a legitimate fail-closed contract test (a 500 cannot pass).
- No tautological assertions. All new helpers are wired (no dead exports).

## Outcome

The two production bugs (#95, #96) found by multi-surface dogfooding are correctly fixed and contract-aligned. The single MEDIUM (comment honesty) is fixed. Full suite: 13 scenarios / 78 sub-cases green on real HTTP + Postgres + OpenAI.
