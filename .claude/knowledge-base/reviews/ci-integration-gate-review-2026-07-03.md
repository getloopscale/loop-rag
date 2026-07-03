# Review: ci-integration-gate (issue #73)

**Date:** 2026-07-03
**Reviewers (spawned agents):** 2 — CI/DevOps, tests/cross-validation
**Slice:** `8058d78` (fix) → `4af49b0` (review fixes) on `develop`
**Verdict:** READY_TO_MERGE

## Findings summary

| Severity | Initial | After fixes |
|---|---|---|
| BLOCKER / HIGH | 0 | 0 |
| MEDIUM | 2 | 0 (both fixed) |
| LOW | 2 | 0 (1 fixed, 1 accepted) |
| INFO | 4 | — (addressed / noted) |

Both reviewers confirmed the workflow is structurally correct and will run green; the cross-validation reviewer verified every plan-task + acceptance criterion is MET and the local-reproduction evidence is honest.

## MEDIUM findings — FIXED (`4af49b0`)

### CI-F1 — "Build core" step coupled the gate to core's build health → FIXED (dropped)
`looprag`'s package `exports` map targets `./src/**` (verified), so the api integration tests resolve to TypeScript source (vitest transpiles) and never load `dist/`. The build step was redundant and would turn the integration gate RED for a non-integration reason if core's `tsc` ever broke. Dropped it. **Proven:** the from-scratch reproduction (fresh DB → `db:push:ci` → `test:integration`) is 108 green with NO core build.

### Tests-F1 — two webhook integration files skipped via an inline gate → FIXED (shared import)
`webhooks-document-created` + `webhooks-outbox` defined `const describeIntegration = process.env['LOOPKNOWLEDGE_PG_URI'] ? describe : describe.skip` — covered by the fail-loud guard only transitively (they import `db.js` → `env.js`). A future refactor dropping that import would revert them to silent-skip in a required lane (the exact #73 failure mode). Now they import the shared `describeIntegration`; fail-loud coverage is explicit + DRY. **Proven:** `REQUIRE_INTEGRATION=true` + no DB still fails 25 suites (all files, incl. these two).

## LOW / INFO

- **CI-F2 (LOW) → FIXED:** added a `concurrency` group (cancel in-flight per ref).
- **CI-F6 (INFO) → FIXED:** corrected the "105 tests" comment to "~108".
- **Tests-F3 (INFO) → FIXED:** wrote the implementation summary with the evidence (Global DoD literal).
- **CI-F3 (INFO) — accepted:** `pull_request` (all branches) + `push:[develop,main]` can double-run for the release PR — minor, acceptable under single-trunk.
- **CI-F4 / CI-F5 (INFO) — noted, out of scope:** core's own integration suite is not gated (this fix scopes to the api tenant-isolation guards #73 names); the raw-SQL migration mirror in `db.ts` is a pre-existing helper-coupling. Both are follow-up candidates, not #73 defects.
- **Tests-F4 (INFO):** the 105→108 count drift is the 3 new guard unit tests + prior additions — traceability only.

## Cross-validation — every acceptance criterion MET

| Requirement | Status | Evidence |
|---|---|---|
| CI job runs pgvector + schema + `test:integration` (required gate) | MET | `integration.yml` — service + `db:push:ci` + `test:integration` |
| Required lane cannot silently skip (fail-loud) | MET | `assertIntegrationDbAvailable` throws at module load; `REQUIRE_INTEGRATION=true` in the workflow; 25 failed suites proven |
| Backward-compat: local/contract lanes still skip cleanly | MET | no flag + no DB → 105 skipped, guard no-op |
| Guard unit-tested (RED→GREEN) | MET | `env.test.ts` 3/3; RED (symbol absent) confirmed |
| From-scratch evidence the CI commands work | MET (honest local) | fresh DB → `db:push:ci` (17 tables) → 108 green; GHA-can't-run-in-sandbox limitation stated |
| node 22 + pnpm 10.34.1 | MET | workflow |
| CHANGELOG references #73; develop; no Co-Authored-By | MET | verified |

## Genuine finding caught by the reproduction

The from-scratch reproduction (mandate: 100%-functional evidence) caught that plain `db:push` requires a TTY and **fails non-interactively in CI**. Fixed with `db:push:ci` (`--force`) — a real defect that a YAML-only review would have missed. This is why the reproduction is load-bearing.

## Quality gates

- Guard unit test 3 + full integration 108 (fresh DB) green; typecheck 0; lint 0; `/code-quality` PASS.
- Commits on `develop`, no Co-Authored-By. CHANGELOG `[Unreleased] § Changed` references #73.

## Handoff decision

**READY_TO_MERGE** — the integration suite (incl. the #60/#61 tenant-isolation guards) now runs in CI on every PR against a real pgvector, as a required gate; a required lane that can't reach the DB fails RED (never green-with-skips); the exact CI command sequence is proven from a clean DB. Both MEDIUM review findings fixed; the actual GitHub Actions run confirms on the PR.
