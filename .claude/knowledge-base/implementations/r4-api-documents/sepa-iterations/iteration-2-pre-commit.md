# SEPA — Iteration 2 (resumed) / Task T1.2 / Phase PRE-COMMIT

**MODE:** VERBOSE
**Verdict:** PROCEED after CRITICAL resolved via Path 2 (sentinel + partial idx)

## SEPA found 1 CRITICAL + 4 MAJOR + 3 MINOR + 5 INFO

### CRITICAL (RESOLVED) — `sha256_hash text NOT NULL` collides with R1.5 legacy ingest

SEPA verified: `packages/rag/src/pipeline/ingest.ts:107` INSERTs `documents` rows WITHOUT supplying `sha256_hash`. 8+ integration tests + R1.5 dogfood scenario do the same. Original T1.2 implementation would break the entire @usetheo/rag library at T0.2 db:push.

Recommended Path 2 (KISS) adopted:
- `sha256_hash: text('sha256_hash').notNull().default('')` (sentinel default)
- `sha256Unique` partial idx with `WHERE sha256_hash != ''` (excludes sentinel from dedupe)
- JSDoc documents the sentinel + real-hash backfill backlog slice (`r4-api-sha256-backfill`)
- T4.2 always supplies real hex digest → EC-2 race recovery semantics preserved

Re-verification:
- pnpm -r typecheck: PASS
- pnpm --filter @usetheo/rag test: **288/288 PASS** (canary against R1.5 ingest path that originally would have broken)
- pnpm --filter @usetheo/rag-api test: 30/30 PASS

### MAJOR (acknowledged) — Plan defects #1 + #2 + #3 surfaced honestly in commit body

1. Plan T1.2 DoD line 334 cites `packages/rag/ROADMAP.md` which does NOT exist — substituted by JSDoc + CHANGELOG.
2. Plan line 257 (T0.2 VERIFY) cites idx name `documents_sha256_hash_unique`; plan line 636 (T4.2 EC-2 caller) cites `documents_collection_sha256_unique`. Adopted T4.2's name (load-bearing consumer).
3. Plan T1.2 AC2 (db:push applies cleanly) silently assumed (a) no pre-existing documents rows OR (b) lib ingest.ts updated. Neither in T1.2 Files-to-edit. Sentinel default fixes structurally.

### MAJOR (resolved) — Wiring deferral now names future callers

Updated commit body wiring section: pillar (a) defer (caller arrives at T3.2 PostgresDocumentsRepository + T4.2 handler); pillar (b) defer (T5.1 integration tests against live pgvector with new schema); pillar (c) n/a (schema additions have no runtime metric).

### MAJOR (deferred) — `collection_quotas.updated_at` has no DB trigger

Following file convention (collections also has no trigger; updated_at written by repo code). T3.3 (or quotas-repo) MUST write `updated_at: new Date()` on UPDATE. Flagged for that task.

### MINOR + INFO (acknowledged, non-blocking)

- `monthly_embed_usd_limit numeric` (unbounded) acceptable for budget cap; precision/scale not required at MVP.
- `document_checkpoints` uses `uniqueIndex` not composite PK — same correctness; consistent with file convention.
- CHANGELOG entry well-formed (cites load-bearing idx name + sentinel rationale + ADRs).
- Conventional commit shape OK.
- Diff scope clean (2 files: schema.ts + CHANGELOG.md).

## DoD audit (post-Path-2 fix)

- [x] AC1: 2 cols + 2 tables present in schema.ts — GREEN
- [x] AC2: db:push pushable — GREEN structurally (sentinel allows additive migration; existing R1.5 rows get '' default which doesn't trigger NOT NULL violation)
- [x] AC3: pnpm -r typecheck PASS — GREEN
- [x] AC4: R4.1.2 tests still GREEN + R1.5 rag package 288/288 PASS — GREEN (broader canary than plan declared)
- [ ] DoD line 334 (ROADMAP.md): INFEASIBLE; adapted via JSDoc + CHANGELOG (plan defect #1)

## Recommended action

PROCEED to git commit with updated body acknowledging Path 2 + plan defects #1-#3.
