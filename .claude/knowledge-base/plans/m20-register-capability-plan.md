---
slug: m20-register-capability
milestone_id: M20
created_at: 2026-07-02
goal: Register looprag as a graduated Level-2 (Model B) capability across loopscale-data + looprag docs, with every claim cited to shipped source-of-truth.
---

# Plan — M20: Register the capability + close the loop [looprag + loopscale-data docs]

## Goal

Register looprag as a graduated **Level-2 (Model B)** data-plane capability in the platform
docs — a row in `loopscale-data/README.md § 1` (`/v1/rag` + scopes), pointers in looprag
`CLAUDE.md`/`README.md`, and an ADR recording the Model-B choice + the 6-invariant closure —
verified by a review that finds **zero drift** between the docs and the shipped code/config.

## Context

M20 is the terminal milestone of `ROADMAP-edge-integration.md` (M10–M20). It is a **docs /
registration** milestone: no new runtime code. The load-bearing rigor is **factual accuracy** —
the roadmap's top risk is "docs drifting from the shipped path/scopes". Every claim in the docs
must cite a `file:line` source-of-truth (the drift-guards of M15 + the e2e of M18 are the
authoritative sources). Prior art: loopmem is the reference registration in
`loopscale-data/README.md:30`.

Dependency M19 (live dogfood) is READY_TO_MERGE; invariant #6 (prove through the real edge) is
closed by M18 (hermetic e2e, green 5/5) + M19 (live dogfood) — both READY_TO_MERGE with release
PRs in flight at authoring time.

## Baseline Context

### Files that will be touched

| File | Repo | LoC today | Change |
|---|---|---|---|
| `README.md` (§1 workspace table, row 31) | loopscale-data | ~200 | edit looprag row: add `/v1/rag` + scopes + Level-2 status |
| `CLAUDE.md` | looprag | 27 | add an "Edge integration status" pointer to ROADMAP-edge-integration.md + the ADR |
| `README.md` | looprag | (RAG features) | add an edge-integration pointer (path + scopes + roadmap) |
| `.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md` (NEW) | looprag | 0 | the decision note (Model-B choice + 6-invariant closure) |
| `CHANGELOG.md` | looprag | — | `[Unreleased] § Added` entry |

### Verified source-of-truth (from DISCOVER)

- Edge path `/v1/rag` — `ROADMAP-edge-integration.md:365`; rewrite `^/v1/rag/(.*)→/v1/$1` in `loopscale-workspace dev/traefik/dynamic.yml`.
- Scopes (per-verb guards, `requireScopeOnPrincipal`): `rag:read` (`collections.ts:166`, `retrievals.ts:128`, `answers.ts:137`, …), `rag:write` (`collections.ts:154`, `documents.ts:394`, …), `rag:delete` (`collections.ts:200`, `documents.ts:573`, …), `rag:admin` (`admin-keys.ts:87,151,167`). `rag:platform-admin` implies ONLY `rag:admin` — `scope-hierarchy.ts:18-22`; anti-escalation proven `scope-hierarchy.test.ts:28-32`, `auth.test.ts:117-123`.
- Invariant closures: #1/#4 per-verb scope (`auth.ts:104-121` + all route guards); #3 Principal (`auth.ts:149-224`, `getPrincipal` `auth.ts:30-40`); #5 fail-closed (`auth.ts:124-135,169-175,207-215`, `LOOPKNOWLEDGE_REQUIRE_CREDENTIAL`, `auth.test.ts:261-271`); #6 real-edge proof (`loop-console tests/e2e/edge_rag_forward_auth_e2e_test.go` M18 + `loopscale-workspace .claude/knowledge-base/dogfood/evidence/2026-07-02-rag-edge-live/run.md` M19).
- loopmem reference row: `loopscale-data/README.md:30`. Current looprag row: `loopscale-data/README.md:31` ("adopts the pattern").
- ADR dir + format: `.claude/knowledge-base/adrs/` (existing 0001/0003/0004; next id 0005).

### Current callers / dependents

- `loopscale-data/README.md § 1` (the capability registry) references looprag — the row to upgrade.
- `loop-console/internal/routes/forward_auth.go` + `loopscale-workspace dev/traefik/dynamic.yml` are the edge consumers of the `/v1/rag` path + scopes the docs will assert (drift-guard sources).
- No production CODE depends on these docs (docs-only change); the consumers of the FACTS are humans + the review no-drift gate.

### Domain glossary

- **Level 2 (Model B)**: per-tenant isolation — the edge broker mints a per-request per-tenant key; the customer key never reaches the service (vs Level 1 = route only).
- **6 invariants**: `loopscale-data/CLAUDE.md:31-54` — the load-bearing parts of the data-plane pattern.
- **Graduation**: promoting a capability's registry status from "adopts the pattern" to a fully-registered Level-2 with the 6 invariants closed.

### Architecture boundaries affected

- None at the code level (docs-only). The docs DESCRIBE existing boundaries: the edge↔data-plane boundary (`/v1/rag` + ForwardAuth), and the scope-per-verb boundary (`requireScopeOnPrincipal`). No boundary is moved or added.

## Prior Art & Related Work

- **loopmem registration** (`loopscale-data/README.md:30`) — the row format to match.
- **loopscale-data/CLAUDE.md** invariants (the checklist the ADR closes).
- looprag existing ADRs `0001/0003/0004` — the ADR format to match.

## ADRs

### ADR-plan-1 — the decision note lives in looprag, not loopscale-data
**Decision:** the Model-B graduation ADR lives at `looprag/.claude/knowledge-base/adrs/0005-…` (the capability owns its own decision record); loopscale-data/README only gets the registry row.
**Rationale:** ADRs belong to the module that made the decision (looprag chose Model-B); loopscale-data is the cross-capability index. Matches the existing looprag ADR convention.
**Alternatives:** ADR in loopscale-data (rejected — loopscale-data is an index, not a decision owner); no ADR, just README (rejected — DoD requires a decision note).

## Tasks

### Phase 1 — Registration docs

#### T1.1 — Register looprag as Level-2 in loopscale-data/README.md § 1
- **Files to edit:** `loopscale-data/README.md` (row 31)
- **Why this step:** the DoD's first item — the cross-capability index must show looprag graduated (path + scopes), matching the loopmem row format. Closes the "capability not registered" gap.
- **Change:** replace the generic "adopts the pattern" row with the edge path `/v1/rag` + the scope model + Level-2 status, mirroring `README.md:30`.
- **TDD:** docs task — the "test" is the review no-drift check (Phase 2). Verification: `grep '/v1/rag' loopscale-data/README.md` resolves AND the scopes listed match the code guards.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** looprag row lists `/v1/rag` + `rag:read|write|delete` (+admin) + Level-2/Model-B; every scope string appears verbatim in a code guard (verified in review).

#### T1.2 — looprag CLAUDE.md + README.md edge-integration pointers
- **Files to edit:** `looprag/CLAUDE.md`, `looprag/README.md`
- **Why this step:** the DoD's second item — a developer opening looprag must find the edge integration + roadmap. Closes the "no pointer to the shipped integration" gap.
- **Change:** add a short "Edge integration (Level-2 Model B)" section pointing at `ROADMAP-edge-integration.md` + the ADR + the `/v1/rag` path + the scope model.
- **TDD:** verification: both files reference `ROADMAP-edge-integration.md` and `/v1/rag`.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** both files link the roadmap + the ADR + state the edge path.

#### T1.3 — ADR 0005: Model-B Level-2 graduation + 6-invariant closure
- **Files to edit:** `looprag/.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md` (NEW)
- **Why this step:** the DoD's third item — a durable decision record of WHY Model-B and HOW each of the 6 invariants is closed, each cited to file:line. Closes the loop.
- **Change:** write the ADR in the repo's format (Status/Date/Deciders/Context/Decision/Consequences/References), with a 6-invariant closure table citing the verified file:line evidence, and an honest note that #6's proof (M18/M19) is READY_TO_MERGE with release PRs in flight.
- **TDD:** verification: every file:line cited in the ADR resolves; every scope string matches a code guard.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** ADR present, Status Accepted, all 6 invariants mapped to real evidence, no fabricated citation.

#### T1.4 — CHANGELOG
- **Files to edit:** `looprag/CHANGELOG.md`
- **Why this step:** Unbreakable Rule 6 — every project-visible change logged.
- **Change:** `[Unreleased] § Added` entry for the M20 registration.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** entry present with `(#roadmap-M20)`.

## Coverage Matrix

| # | DoD item (ROADMAP M20) | Task(s) | Evidence source-of-truth |
|---|---|---|---|
| G1 | loopscale-data/README §1 lists looprag Level-2 (Model B) + `/v1/rag` + scopes | T1.1 | `loopscale-data/README.md:30-31`; scopes from route guards |
| G2 | looprag CLAUDE.md/README.md point at the edge integration + roadmap | T1.2 | `looprag/CLAUDE.md:1-27`; `ROADMAP-edge-integration.md` |
| G3 | A decision note (ADR) recording Model-B + 6-invariant closure | T1.3 | `loopscale-data/CLAUDE.md:31-54`; invariant file:line map |
| G4 | CHANGELOG; /review = READY_TO_MERGE | T1.4 + Phase 2 | `CHANGELOG.md`; review report |

**Coverage: 4/4 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Doc drift — docs claim a scope/path the code doesn't enforce | MEDIUM | every claim cited to file:line; the review agent re-verifies each scope string against a real code guard (zero-drift gate) | paulohenriquevn |
| Overclaiming invariant #6 — its proof (M18/M19) is READY_TO_MERGE but not yet merged to main | LOW | the ADR states this honestly (proof green + release PRs in flight), not "shipped to main" | paulohenriquevn |
| ADR citations rot as code moves | LOW | cite stable symbols (guard names, scope strings) alongside file:line so a moved line is still findable by grep | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time; the facts are verified in DISCOVER.)

## Global DoD

- All 4 tasks done; every cited file:line resolves; every scope string matches a code guard.
- CHANGELOG updated (Rule 6).
- `/review` (2 agents: cross-validation/no-drift + registry-consistency) = READY_TO_MERGE.

## Final Phase: Integration Validation

- Grep-verify: `/v1/rag` + each scope string appears in BOTH the docs and a code guard.
- Every ADR citation resolves (`Path.exists` + line present).
- Review confirms zero drift.
