# SEPA — Iteration 1 (resumed) / Task T1.1 (retry under v1.3) / Phase PRE-RED

**MODE:** TIGHT
**Subagent path:** Fallback (general-purpose reading SEPA file)
**Verdict:** PROCEED (no CRITICAL/MAJOR)

## Plan recap
- Add `pg-boss ^10.4.2` (Node-20-compatible pin per ADR D1 v1.3 engine-history table) to `packages/api/package.json` `dependencies`; verify `@ladjs/graceful` stays absent (ADR D2 v1.2 invariant — graceful drain is in-tree at T2.6, not a dep).

## Findings
- INFO — v1.3 pin `^10.4.2` matches plan line 282 + AC line 297 verbatim; no drift.
- INFO — current `packages/api/package.json` deps confirm `pg-boss` absent AND `@ladjs/graceful` absent — clean baseline; the edit is purely additive (one entry between `"pg"` and `"zod"` to keep alpha order).
- INFO — TDD RED is N/A (deps mgmt task) — main session correctly skips RED and proceeds direct to GREEN (`pnpm install` + typecheck). Only legitimate RED-skip in this slice.
- INFO — VERIFY commands deterministic and runnable post-edit.

## Recommended action
- PROCEED. Edit `packages/api/package.json` insert `"pg-boss": "^10.4.2"` alphabetically between `"pg"` and `"zod"`. Then `pnpm install` → `pnpm --filter @usetheo/rag-api typecheck` → two jq VERIFY commands. Scope must stay limited to `packages/api/package.json` + `pnpm-lock.yaml`.
