# Discovery Plan: Privacy-first RAG query analytics (aggregate event store + retention)

> **Version 1.1** (edge-cases absorbed 2026-06-23: EC-1 ast-grep→grep fallback checkpoint for JS member calls; EC-2 map r2r `user_id` → our `workspace_id`; EC-3 token/cost SOURCE deferred to `/to-plan`, out of discovery scope) — Investigate how mature systems (r2r, anythingllm) persist per-query/answer analytics WITHOUT storing raw query text, including the event schema, the fail-soft write wrapper, the opt-out toggle, and retention/rollup. Blueprint output: a privacy-clean `query_events` table shape + fail-soft sink contract + opt-out design + retention recommendation for M5, feeding the implementation plan.

**Slug:** `rag-analytics`
**Owner:** paulohenriquevn
**Created:** 2026-06-23
**Time budget:** 1.5h (per-project breakdown in ADR D1)

## Context

ROADMAP M5 (added 2026-06-23). The live system emits only HTTP-level OTel spans (`packages/api/src/server/middleware/observability.ts:48-71`) — no query-level retrieval-quality or faithfulness telemetry, so a regression in grounded-answer rate or a spike in empty retrievals is invisible until a user complains. M5 builds the operational half of the M2 measure→improve loop: an **aggregate, privacy-first** analytics layer (NO raw query text). Before writing code, study how r2r (`request_log`) and anythingllm (`EventLogs` + telemetry) shape the event, keep it PII-free, fail soft, and handle opt-out + retention. Per `rules/architecture.md` the sink is an injectable port (DIP); per `rules/testing.md` the store gets unit + integration coverage.

## Objective

Enable the M5 implementation plan to adopt a proven privacy-clean event schema + fail-soft write + opt-out design. Success criteria for the blueprint:

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for r2r and anythingllm
- [ ] Recommendations section provides a concrete `query_events` column shape + fail-soft sink contract + opt-out + retention design for M5
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/providers/database/limits.py`, `py/core/main/api/v3/base_router.py` | `request_log` is the privacy-clean per-request event store (time/user_id/route, no payload) — direct schema analog |
| `.claude/knowledge-base/references/anythingllm/` | `server/models/eventLogs.js`, `server/prisma/schema.prisma`, `server/models/telemetry.js`, `server/utils/telemetry/index.js` | `EventLogs` (event + metadata JSON) + fail-soft wrapper + `DISABLE_TELEMETRY` opt-out — event-shape + opt-out + fail-soft model |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/` everything except the 2 files above | rate-limiting internals, ingestion, auth — irrelevant to analytics shape |
| `.claude/knowledge-base/references/anythingllm/` frontend + non-analytics models | UI + unrelated domain |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a feature without reading source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r: 0.5h, anythingllm: 1h (total 1.5h).

**Rationale:** anythingllm has the richer model (event+metadata, fail-soft wrapper, opt-out) so it gets the deeper dive; r2r contributes only the privacy-clean column shape, a quick read.

**Alternatives considered:** equal split (over-invests in r2r's narrow contribution); single-project (loses the cross-check between r2r's columnar shape and anythingllm's JSON-metadata shape).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty after 3 retries with different query variants, mark it BLOCKED with reason "Fase A exhausted" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's budget is exhausted with questions pending, mark them BLOCKED "budget exhausted" and continue. If every remaining question is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` (never `BLUEPRINT_COMPLETE`).

**Anti-pattern:** NEVER fabricate Fase B answers to close an exhausted question (Unbreakable Rule 3).

**Consequences:** the loop stops on budget exhaustion; blocked questions surface in the blueprint as next-discovery seed.

### D2 — Investigation depth

**Decision:** Read the cited files end-to-end (small, focused model/handler files), not Grep-only.

**Rationale:** the privacy invariant + fail-soft + opt-out live in the exact write-path lines + comments; a Grep-only pass would miss the toggle-vs-DB-write gap. Alternatives: Grep-only (too shallow); full-repo read (over budget).

**Consequences:** deeper but slower per file; justified by the 4-file core scope.

### D3 — Retention/rollup is a greenfield design decision

**Decision:** Treat retention + raw→rollup as a design output of the blueprint, not a pattern to copy.

**Rationale:** neither reference implements age-based pruning or a rollup tier (both are flat append-only tables; r2r aggregates live via COUNT, anythingllm only offers a manual bulk DELETE). The blueprint must propose our own retention story.

**Consequences:** Q6 is expected to return a NEGATIVE finding (proven absence) — that is a valid answer (per `cycle-discover` honest-blocked discipline), and the recommendation is designed, not borrowed.

### D4 (EC-2) — adapt r2r's identity column to our workspace model

**Decision:** r2r's `request_log` keys on `user_id`; OUR schema keys on `workspace_id` (mandatory, per the store-triad tenancy convention) + optional `user_id`. The blueprint ADAPTS r2r's columnar shape, it does not transcribe it.

**Consequences:** the recommended `query_events` table is workspace-scoped first.

### D5 (EC-3) — token/cost field SOURCE is deferred to the implementation plan

**Decision:** The blueprint recommends the privacy-clean SCHEMA (which MAY include optional token columns) but DEFERS the "plumb `LlmResponse.usage` through `packages/core` onto `Answer` vs record null" decision to `/to-plan` — no reference can answer a code-design choice.

**Consequences:** Q1's schema output stays reference-grounded; the token-plumbing ADR lives in the M5 implementation plan.

## Research Questions

- **Fase A (broad, ast-grep)** — hotspot map. Skipped for text-shape questions (mark SKIP).
- **Fase B (deep, Read)** — reads each hotspot, capturing intent + line-exact citation.

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is r2r's privacy-clean per-request event schema (`request_log`), and what does it deliberately NOT store? | techniques | `.claude/knowledge-base/references/r2r/` | SKIP Fase A — text-shape; Read `r2r/py/core/providers/database/limits.py` around `create_tables` + `log_request` | Read `limits.py:34-43` (schema) + `:212-219` (write) | Column list + the no-payload invariant + citation |
| Q2 | How does anythingllm shape its `EventLogs` event (event + metadata JSON), and how does it keep chat events PII-free? | techniques | `.claude/knowledge-base/references/anythingllm/` | `ast-grep run -p 'logEvent($$$)' --lang js .claude/knowledge-base/references/anythingllm/server/` to map call sites | Read `eventLogs.js:4-23` + `schema.prisma:270-278` + a chat call site (`endpoints/api/workspace/index.js`) | Schema + metadata fields recorded for a chat event (proving no raw text) + citations |
| Q3 | How does anythingllm fail-soft its analytics write, and how does its opt-out toggle behave (does it gate the DB write)? | techniques | `.claude/knowledge-base/references/anythingllm/` | `ast-grep run -p 'try { $$$ } catch ($E) { $$$ }' --lang js .claude/knowledge-base/references/anythingllm/server/models/eventLogs.js` | Read `eventLogs.js:4-23` (try/catch→null) + `telemetry.js` opt-out (`DISABLE_TELEMETRY`) + confirm whether `EventLogs` honors the flag | Fail-soft pattern + opt-out behavior + the documented GAP (DB write ignores the flag) we must avoid |
| Q4 | How are these analytics writes TESTED (or are they)? | tests | `.claude/knowledge-base/references/anythingllm/`, `.claude/knowledge-base/references/r2r/` | SKIP Fase A — Glob for `*event*test*` / `*log*test*` / `test_*limits*` in both | Read any matching test; if none, record the proving grep | Cited tests to mirror, OR proven "not tested" (negative finding) |
| Q5 | Does either add a NEW dependency for analytics, or reuse the existing DB layer (raw SQL / ORM)? | deps | `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/anythingllm/` | SKIP Fase A — Read r2r `limits.py` (raw SQL via connection_manager) + anythingllm `eventLogs.js` (prisma, existing ORM) | Confirm no analytics-specific runtime dep added | Statement: zero new dep (raw SQL / existing ORM) — parity with our drizzle approach |
| Q6 | Do either implement retention/pruning or a raw→rollup aggregate tier? | tools | `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/anythingllm/` | `ast-grep`/grep `prune|retention|date_trunc|rollup|GROUP BY|deleteMany` across both analytics paths | Read any match; if none, record the proving grep | Proven NEGATIVE (no retention/rollup) → greenfield design recommendation (D3) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| **(anchor) Before answering Q1/Q2** | The blueprint states the concrete privacy-clean column set AND explicitly lists what is NOT stored (no raw query text) | Re-iterate; refuse done while the no-PII invariant is vague |
| **(EC-1) Q2 Fase A fallback** | If `ast-grep -p 'logEvent($$$)'` returns 0 hits, fall back to `grep -rn 'logEvent(' server/` before marking Fase A exhausted (JS member calls `EventLogs.logEvent(...)` may not match a bare-callee pattern) | Use grep; do NOT false-BLOCK a method that exists |
| Before answering Q3 | The blueprint states whether anythingllm's opt-out gates the DB write, and recommends our toggle gate BOTH the sink AND the DB write | Re-iterate |
| Before answering Qx | `.claude/knowledge-base/references/{project}/{path}` declared exists | Mark Qx BLOCKED "path not found", continue |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Before promising complete | All 4 coverage corners populated | Refuse promise, continue |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions taken
- [ ] The blueprint states a concrete privacy-clean `query_events` schema + fail-soft sink + opt-out + retention design
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/rag-analytics-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules (DIP/KISS/YAGNI in `architecture.md`, real-DB integration + fail-soft in `testing.md`)
