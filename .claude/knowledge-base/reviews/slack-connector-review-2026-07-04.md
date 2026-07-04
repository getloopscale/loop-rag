# Review: slack-connector (M17)

**Date:** 2026-07-04
**Reviewers (spawned agents):** 5 in parallel — architecture, test-quality, wiring, cross-validation, security/domain
**Findings:** 26 total (BLOCKER: 0, HIGH: 1, MEDIUM: 6, LOW: 9, INFO: 10)
**Verdict:** READY_TO_MERGE

All 5 agents ran against the M17 slice (`git log main..develop` M17 commits `2df067a`..`ba46bc7`). Every genuine defect they surfaced (1 HIGH + 5 MEDIUM code/test issues) was **remediated** in commit `e79efb7`; the residue is LOW/INFO backlog explicitly tied to inherited cross-provider patterns (not M17 regressions).

## Consolidated severity matrix (post-remediation)

| Sev | Finding | Source agent | Disposition |
|---|---|---|---|
| HIGH | TQ-01 — cursor-untouched-on-skip invariant asserted only in prose (silent-data-loss risk) | test-quality | **FIXED** — assertion added: skipped channel keeps prior watermark, drained channel advances (`slack-connector.test.ts` `test_not_in_channel_skipped_sweep_continues`) |
| MEDIUM | SLACK-SEC-01 / TQ-02 — `renderSlackText` double-unescape ordering (CWE-116): `&amp;` decoded first reconstructs tags from literal `&lt;` | security, test-quality | **FIXED** — reorder to `&lt;`/`&gt;` first, `&amp;` last (`slack-connector.ts:78`); regression tests + empirical proof `&amp;lt;`→`&lt;` |
| MEDIUM | ARCH-M17-01 — `fetch` dropped the M14 malformed-externalId fail-fast guard (silent corruption) | architecture | **FIXED** — `if (idx < 0) throw` + typed-error test |
| MEDIUM | ARCH-M17-02 / SLACK-INFO-01 — client only retried 429 (not 5xx) and `res.json()` unguarded → raw SyntaxError on non-JSON body | architecture, security | **FIXED** — 5xx → retryable `server_error` (M14 parity) before parse; guarded `json()` → typed `invalid_response`; 2 tests |
| MEDIUM | ARCH-M17-03 — dead exported `SlackPage<T>` (zero callers repo-wide → FAIL_HARD risk at `/code-quality`) | architecture | **FIXED** — deleted |
| MEDIUM | SLACK-SEC-02 — `Retry-After` had no upper bound (`999999` → ~11.5-day sleep wedges worker) | security | **FIXED** — capped at 60s (`MAX_RETRY_AFTER_S`) + test |
| MEDIUM | TQ-03 — error taxonomy sampled 1/6 fatal, 1/3 skippable (removing a code = undetected fail-open) | test-quality | **FIXED** — `it.each` over ALL 6 fatal + 3 skippable codes + unknown-code case |
| MEDIUM | TQ-04 — `Retry-After` DURATION not asserted (ADR-1 claimed covered) | test-quality | **FIXED** — sleep spy asserts `retryAfter*1000` |
| LOW | ARCH-M17-04 — `parseCursor` cursor-map codec duplicated with M14 | architecture | **DEFER** — follow-up refactor honoring the plan's stated intent (extract `cursor-map.ts`); DRY-of-knowledge, not a merge blocker |
| LOW | ARCH-M17-05 — unused `user`/`subtype` DTO fields | architecture | **DEFER** — cosmetic YAGNI |
| LOW | ARCH-M17-06 / SLACK-DEP-01 — Slack-only deploy needs Google/MS OAuth env (fallback token service) | architecture, security | **DEFER (by design)** — inherited from Notion (ADR-2); changing it (`slack` → `NON_OAUTH_PROVIDERS`) would break the "token seam byte-unchanged" thesis. Backlog: pass-through service for no-refresh providers |
| LOW | SLACK-SEC-03 — fatal token error → re-claimable `error` status (retry storm) vs terminal OAuthRevokedError | security | **DEFER** — robustness (fails closed, no leak); inherited across all OAuth-fallback providers; cross-cutting backlog |
| LOW | TQ-05/06/07/08/09, XVAL-F1 — test hygiene + parity | test-quality, cross-val | XVAL-F1 (re-sync no-op) + multi-channel watermark **FIXED**; multi-behavior-test/shared-mock split **DEFER** (cosmetic) |
| INFO | 10× positive confirmations | all | Clean adapter boundary (private `SlackEnvelope`), DIP (injected `fetch`), read-only scopes, secret encrypted-at-rest never-echoed, SSRF-safe (hardcoded base + `URLSearchParams`), wiring triad complete |

## Inviolable invariants (security agent — all HOLD for slack)

1. **CWE-441 both halves** — HOLDS (`requireScopeOnPrincipal('rag:write')` on connect; edge key-strip inherited).
2. **workspace_id == tenant_id** — HOLDS (connection stamped from Principal, never body; real-PG isolation proves tenant B cannot resolve).
3. **Resolve Principal, never trust body** — HOLDS.
4. **Per-verb scope** — HOLDS (`rag:write` gate; read key → 403).
5. **Fail closed** — HOLDS (missing vault → 503; missing token → 422; fatal token error propagates).
6. **Isolation proven through real edge** — HOLDS at slice (PG isolation + cross-tenant cursor no-op + fail-closed vault).

## Quality gates (post-remediation)

- api unit+contract: **1068 passed** (+15 hardening tests) | 3 todo
- core: 585 passed · sdk: 56 · mcp: 53
- real-PG integration: 29 files / 131 passed (slack isolation 3/3)
- `pnpm -r typecheck`: **0 errors**
- lint: **0 errors** (6 pre-existing warnings, none in slack files)
- `/code-quality`: PASS (delta clean; forced-TS false-positives documented)

## Cross-validation tally (all 6 plan tasks)

Plan tasks: 6 · fully implemented: 6 · partial: 0 · missing: 0 · diverged: 0 (benign supersets only). All 5 load-bearing claims verified: zero new deps · no-refresh reuse · token-seam byte-unchanged · per-channel watermark · thread assembly. All 15 human-evidence acceptance criteria: COVERED with test citations.

## Spawned agents (audit trail)

- architecture (af5cbf4d) · test-quality (a9913a1e) · wiring (a58cdbb9) · cross-validation (a33600b6) · security/domain (a90b132b)

## Handoff decision

**READY_TO_MERGE.** Zero BLOCKER; the single HIGH and all merge-relevant MEDIUMs are remediated in `e79efb7` with tests and (for CWE-116) empirical proof. Remaining LOW/INFO items are documented backlog tied to inherited cross-provider patterns that a single-provider slice must not unilaterally change.
