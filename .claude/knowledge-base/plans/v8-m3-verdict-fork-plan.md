---
slug: v8-m3-verdict-fork
milestone_id: M3
created_at: 2026-07-14
goal: Ship the v8 GO/NO-GO verdict ADR consolidating M1+M2 and annotate ROADMAP-v8 M4-M6 with the branch.
---

# Plan: v8 M3 — Verdict fork ADR (GO / NO-GO / CONDITIONAL)

> **Version 1.0** — M3 is the explicit fork ROADMAP-v8 branches on. It consolidates the M1 hypothesis test and
> the M2 scale-law measurement into ONE decision ADR (0006), stating the DISCONFIRMING evidence FIRST
> (anti-confirmation-bias, roadmap risk 2), then annotates ROADMAP-v8's M4-M6 objectives with the branch taken
> so the audit trail is unambiguous. No production code — the deliverable is a decision document + roadmap
> annotation, gated by an executable structural check.

## Goal

> "Enable the ROADMAP-v8 super-loop to branch M4-M6 on a single evidence-faithful decision, so that the v8
> GO/NO-GO verdict is recorded with disconfirming-evidence-first discipline, measured by
> `v8-m3-verdict-adr.integration.test.ts` returning green (ADR 0006 exists, disconfirming section precedes
> confirming, M1+M2 citations resolve, verdict token present, M4-M6 annotated)."

## Context

ROADMAP-v8 asked one question: does GraphRAG global-sensemaking beat vector at corpus SCALE? M1 (rc.77) ran the
hypothesis test — router-global `global_sensemaking` community-hit 0.38±0.27 vs vector 0.00, a GO-leaning but
heavily-qualified signal. M2 (rc.78, PR #114) ran the scale-law sweep — the community-hit advantage is positive
at every measured size and increases across 4→8→16 (R²=0.832, no crossover: global already ahead). Both point
GO-leaning ON THE COMMUNITY-HIT PROXY. M3 must now consolidate these into the v8 decision the roadmap branches
on — and the roadmap's own risk register mandates the disconfirming evidence be stated FIRST so the verdict is
not GO-by-default (confirmation bias). This milestone ALWAYS produces the decision document.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` (NEW) | 0 | — | (the decision ADR to create) | — |
| `ROADMAP-v8.md` | 300 | `62f81b9` (2026-07-14) | The v8 strategic roadmap; M4-M6 objectives await the branch annotation | M0-M3 headers + checkboxes unchanged; only M4-M6 objective bodies gain a v8-branch note |
| `packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts` (NEW) | 0 | — | (the executable structural check — RED first) | — |

Every file in a task `#### Files to edit` appears here.

### Current callers / dependents

- **Symbol:** none — this milestone adds an ADR (Markdown) + a roadmap annotation + one file-reading test. No
  production symbol is added, modified, or removed; nothing imports the ADR.
- **External (public API consumed by other repos):** no.

### Domain glossary

- **community-hit** — the gold-free proxy metric M1/M2 use: fraction of `global_sensemaking` cases whose
  retrieval returned a community-report-tagged chunk. A retrieval-surface signal, NOT answer quality.
- **crossover threshold T** — the corpus size at which the fitted global advantage crosses 0; "none" here means
  global is already ahead across the whole tested range.
- **CONDITIONAL GO** — the roadmap's borderline branch (risk 1): the proxy signal is real and consistent so the
  thin-productionization path is worth taking, but the core "beats vector on answer quality at true scale"
  question is INCONCLUSIVE, so the posture relax (M6) stays fail-closed / per-collection / evidence-gated.

### Architecture boundaries affected

None. Per `rules/architecture.md`, this milestone adds no code to any layer — it is a decision document plus a
file-reading integration test. No DIP boundary is crossed.

## Prior Art & Related Work

- **Internal audits (the evidence being consolidated):** `.claude/knowledge-base/audits/v8-m1-hypothesis-2026-07-14.md`
  (M1 hypothesis verdict) and `.claude/knowledge-base/audits/v8-m2-scale-law-2026-07-14.md` (M2 scale-law curve).
  Both resolve on disk and carry the numbers this ADR cites.
- **Internal ADR precedent:** `.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md` — the house ADR
  shape (Decision / Rationale / Alternatives / Consequences) this ADR follows.
- **Roadmap contract:** `ROADMAP-v8.md § M3` (the DoD + risk register mandating disconfirming-evidence-first)
  and `§ North-star` / `§ Hard constraints` (posture relax stays per-collection / fail-closed).
- **External literature:** the GraphRAG global-sensemaking claim (Edelman et al., "From Local to Global") is the
  hypothesis under test; its claim is about LARGE corpora — relevant because v8 tested only 4-16 docs, which
  bounds how far the M2 trend generalizes. (Cited in the roadmap prose, not re-fetched here.)

## Objective

- [ ] ADR 0006 emitted with a `CONDITIONAL GO` verdict token + M1+M2 evidence + crossover T=none — asserted by `v8_m3_adr_exists_with_disconfirming_first` green.
- [ ] The ADR's `Disconfirming` section precedes its `Confirming` section — asserted by `indexOf` ordering in the same test.
- [ ] The ADR body contains the thin-productionization scope (M4-M6) + the M6 relax gate condition — verified by `/review`'s domain read.
- [ ] `ROADMAP-v8.md` carries the branch marker 3× (M4/M5/M6) — asserted by `v8_m3_roadmap_m4_m6_annotated` green.
- [ ] `pnpm exec vitest run --config vitest.integration.config.ts v8-m3` exits 0 (the executable DoD gate).

## ADRs

### D1 — Verdict = CONDITIONAL GO (thin productionization; posture relax stays fail-closed / per-collection)

- **Decision:** The v8 verdict is **CONDITIONAL GO**. Take the thin-productionization path (M4-M6) because the
  proxy signal is real, consistent, and grows with scale; BUT the core "global beats vector on answer quality at
  true scale" question is INCONCLUSIVE on the current evidence, so M6's posture relax stays fail-closed,
  per-collection, and corpus-size-gated — never a blanket global default. M8's north-star must validate on an
  answer-quality metric at larger scale before any relax fires in production.
- **Rationale:** The evidence is GO-leaning but ONLY on the community-hit proxy (retrieval-surface, not answer
  quality); v7-M7's recall_at_k still favors vector (0.7167 > 0.3667) on a different, answer-shaped metric; the
  corpus is 4-16 docs, not the hundreds-to-thousands the GraphRAG claim concerns; M1's classifier accuracy is
  50%. A clean GO (flip the default) would overclaim; a NO-GO (FUNDAMENTAL_RETHINK) would discard a real,
  reproducible, scale-growing signal. CONDITIONAL GO is the honest borderline branch the roadmap risk 1
  explicitly provides for — take the valuable-regardless thin path (cost bounds M4, hierarchical revisit M5,
  per-collection gate M6) while refusing to overclaim the core question. Honors `ROADMAP-v8 § Hard constraints`
  (relax is per-collection / fail-closed) and Unbreakable Rule 3 (honesty).
- **Alternatives considered:**
  - **Clean GO (flip production default to global).** REJECTED — the proxy is not answer quality; v7 recall_at_k
    contradicts on the answer-shaped metric; 4-16 docs is not true scale. Flipping the default is explicitly out
    of scope in `ROADMAP-v8 § Explicitly out of scope`.
  - **NO-GO / FUNDAMENTAL_RETHINK.** REJECTED — the M1+M2 proxy signal is real, consistent, reproducible, and
    the FIRST v5→v8 measurement favoring global with scale. Discarding it as noise is not evidence-faithful; the
    honest gap is "proxy≠answer-quality at true scale", which is an INCONCLUSIVE-on-the-core-question, not a
    falsification.
  - **Pure INCONCLUSIVE (scope only more measurement, build nothing).** REJECTED — M4 (cost bound) and M6
    (per-collection gate) are valuable REGARDLESS of the final answer-quality verdict; deferring all of them
    wastes the thin, low-risk productionization the evidence already justifies.
- **Consequences:** Enables M4-M6 as a thin GO-path (documented in the roadmap annotation). Constrains M6 to a
  fail-closed, per-collection, evidence-gated relax and binds M8's north-star to an answer-quality metric at
  larger scale. The verdict is revisable if M8's answer-quality measurement contradicts the proxy.

### D2 — Executable structural check instead of prose-only sign-off

- **Decision:** Gate the DoD with a file-reading integration test asserting the ADR's structure (disconfirming
  precedes confirming; citations resolve; verdict token present; M4-M6 annotated), not a human-only read.
- **Rationale:** `cycle-implement` requires an executable RED→GREEN criterion; a decision milestone's rigor is
  its evidence fidelity + anti-confirmation-bias ordering, both mechanically checkable by reading the files.
  KISS (Rule 10) — a ~50-line file-reading test, no new runner, runs in the existing vitest integration suite.
- **Alternatives considered:** **Prose-only human sign-off.** REJECTED — leaves the anti-confirmation-bias
  ordering (roadmap risk 2) unenforced; a future edit could silently reorder the ADR and no gate would catch it.
- **Consequences:** The ADR shape becomes a tested contract. Constrains the ADR to keep the disconfirming
  section labeled + first; a reorder breaks the test (the intended guard).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| CONDITIONAL GO could read as fence-sitting / a coin-flip | Medium | The ADR states the disconfirming evidence FIRST and names the EXACT branch (thin GO-path + fail-closed relax gate), not "we'll see" — roadmap risk 1's "scope the minimal additional measurement, not a coin-flip" | author |
| Confirmation bias toward GO (the whole session has built the global machinery) | High | D1 leads with disconfirming evidence; the adversarial `/review` is briefed to challenge the verdict and check bias; the ADR binds M8 to an answer-quality (not proxy) metric before any real relax | reviewer |
| The structural test could pass on a hollow ADR (present-but-shallow) | Medium | The test asserts citation paths RESOLVE + the verdict token + section ordering; `/review`'s domain agent reads the ADR for substance (proxy caveats present, no overclaim) | reviewer |

## Unresolved Questions

- Q1 — Does the community-hit proxy translate to answer-quality superiority at true scale (hundreds+ docs)? NOT
  answerable by M1/M2 (4-16 docs, proxy metric) — the ADR records this as the core INCONCLUSIVE gap and binds
  M8's north-star to measure it. This is the load-bearing open question the CONDITIONAL verdict rests on.
- Q2 — Is the M6 relax gate expressible as a single per-collection corpus-size threshold, or does it need a
  per-collection measured-advantage signal? Deferred to M6's own plan; M3 records the CONDITION, not the exact
  gate arithmetic.

## Dependency Graph

```
Phase 1 (ADR + RED test) ──▶ Phase 2 (roadmap annotation + extend test) ──▶ Final: Integration Validation
```

Sequential — Phase 2's roadmap annotation is asserted by the test extended from Phase 1.

---

## Phase 1: The verdict ADR + its structural check (RED)

**Objective:** Emit ADR 0006 with the CONDITIONAL-GO verdict, disconfirming-evidence-first, and a RED
integration test that fails until the ADR exists with the required shape.

### T1.1 — Write ADR 0006 + the structural verification test

#### Objective
Author `0006-v8-corpus-scale-global-verdict.md` (verdict, disconfirming-first, M1+M2 citations, thin-GO scope +
M6 relax gate) and the integration test that mechanically asserts its shape.

#### Why this step (action + reasoning)

1. **What this step does** — writes the decision ADR and a file-reading integration test asserting: ADR exists;
   a "Disconfirming" heading precedes any "Confirming" heading; the M1 + M2 audit paths cited in the ADR resolve
   on disk; a verdict token (`CONDITIONAL GO`) is present.
2. **Why it is necessary now** — M3 is the fork the roadmap branches on (D1); the executable check (D2) enforces
   the anti-confirmation-bias ordering (roadmap risk 2) that a prose-only ADR would leave unguarded. The test is
   written RED first (asserts a not-yet-existing ADR) per `cycle-implement` TDD.

#### Evidence
- M1 verdict + numbers: `.claude/knowledge-base/audits/v8-m1-hypothesis-2026-07-14.md` (resolves, 695 bytes).
- M2 curve + numbers: `.claude/knowledge-base/audits/v8-m2-scale-law-2026-07-14.md` (resolves, 6108 bytes).
- ADR shape precedent: `.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md`.
- Roadmap risk register: `ROADMAP-v8.md § M3 Top risks` (lines around 172).

#### Files to edit
```
.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md (NEW) — the decision ADR
packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts (NEW) — RED structural check
```

#### Deep file dependency analysis
- The ADR is a standalone Markdown decision record; nothing imports it. It cites two audit files that already
  exist (Baseline Context § Prior Art).
- The test reads the ADR + the two audit files from disk (Node `fs`), asserts structure + citation resolution.
  It depends on the repo-relative paths being stable (they are — committed artifacts).

#### Deep Dives
- **Anti-confirmation-bias ordering (invariant) — EC-1 absorbed:** the ADR MUST contain the EXACT full heading
  lines `## Disconfirming evidence` and `## Confirming evidence`, and the disconfirming one MUST appear first.
  CRITICAL: "Disconfirming" CONTAINS the substring "confirming", so a substring/`/confirming/i` search would
  self-match inside the disconfirming heading. The test therefore matches the FULL heading strings
  (`text.indexOf('## Disconfirming evidence') < text.indexOf('## Confirming evidence')`, both `>= 0`), never a
  bare `Confirming` substring.
- **Repo-root path resolution — EC-2 absorbed:** the integration suite runs with cwd `packages/core`, but the
  ADR + `ROADMAP-v8.md` live at the repo root (3+ levels up). The test resolves repo root from its own module
  URL — `fileURLToPath(new URL('../../../../', import.meta.url))` (from `packages/core/tests/integration/eval/`
  → root) — and `path.join`s the ADR / roadmap / audit paths onto it. Mirrors the driver's repo-root
  convention (`run-v8-m2-scale-law.ts:241`). Never a bare relative path.
- **Citation resolution:** the test asserts `fs.existsSync(path.join(repoRoot, m1AuditRel))` and the M2 audit
  likewise, AND that the ADR body references each audit basename (the ADR cites what actually exists).
- **Verdict token:** the ADR contains the literal `CONDITIONAL GO` (the D1 decision).

#### Pseudo-code / Signatures
```pseudocode
repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))   -- EC-2: cwd-independent
adr = fs.readFileSync(path.join(repoRoot, '.claude/knowledge-base/adrs/0006-...md'))
assert adr.includes('CONDITIONAL GO')
-- EC-1: full heading lines, NOT a 'Confirming' substring (which lives inside 'Disconfirming')
disIdx = adr.indexOf('## Disconfirming evidence');  conIdx = adr.indexOf('## Confirming evidence')
assert disIdx >= 0 && conIdx >= 0 && disIdx < conIdx
for auditRel in [M1_AUDIT_REL, M2_AUDIT_REL]:
  assert fs.existsSync(path.join(repoRoot, auditRel)) && adr.includes(basename(auditRel))
```

#### Tasks
1. Write the RED test asserting the ADR shape (fails: ADR absent).
2. Write ADR 0006: verdict CONDITIONAL GO; `## Disconfirming evidence` FIRST (proxy≠answer-quality; v7 recall_at_k;
   4-16 docs; 50% classifier); then `## Confirming evidence` (M1 GO-leaning; M2 grows R²=0.83); crossover T =
   none; the thin-GO scope for M4-M6 + the M6 relax gate condition; consequences + revisability.
3. Run the test → GREEN.

#### TDD
```
RED:  v8_m3_adr_exists_with_disconfirming_first — asserts ADR present (repo-root-resolved, EC-2), CONDITIONAL GO token, and full-heading '## Disconfirming evidence' precedes '## Confirming evidence' (EC-1, no substring collision) (FAILS: ADR absent)
RED:  v8_m3_adr_citations_resolve — asserts the M1 + M2 audit paths cited in the ADR exist on disk via path.join(repoRoot, rel) (FAILS: ADR absent)
GREEN: write ADR 0006 to satisfy both
REFACTOR: None expected (Markdown + a file-reading test)
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m3
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `v8_m3_adr_exists_with_disconfirming_first` returns green — asserts ADR 0006 present, contains literal `CONDITIONAL GO`, and `indexOf('Disconfirming') < indexOf('Confirming')`.
- [ ] `v8_m3_adr_citations_resolve` returns green — asserts both M1 + M2 audit paths cited in the ADR return `fs.existsSync === true`.
- [ ] `pnpm exec vitest run --config vitest.integration.config.ts v8-m3` exits 0 (all cases pass).
- [ ] `pnpm lint` exits 0 with zero warnings on the changed test file.
- [ ] `wc -l` on the ADR and the test each returns ≤ 500.

#### DoD
- [ ] Test green — `pnpm exec vitest run --config vitest.integration.config.ts v8-m3`.
- [ ] Zero type errors — `pnpm test` (contract, includes typecheck).
- [ ] Zero lint warnings — `pnpm lint`.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Phase 2: Annotate ROADMAP-v8 M4-M6 with the branch

**Objective:** Record the CONDITIONAL-GO branch in the M4-M6 objectives so the audit trail is unambiguous, and
extend the test to assert the annotations.

### T2.1 — Annotate M4-M6 + extend the structural check

#### Objective
Add a one-line `> **v8 branch (M3 D1):** CONDITIONAL GO — <what this milestone does on this branch>` annotation
under each of M4/M5/M6 in `ROADMAP-v8.md`, and extend the test to assert all three annotations exist.

#### Why this step (action + reasoning)

1. **What this step does** — inserts a v8-branch annotation into each of the M4/M5/M6 objective bodies and
   extends the integration test to assert the three annotation markers are present.
2. **Why it is necessary now** — the roadmap DoD requires the branch be recorded in M4-M6 so a future reader
   sees which path the roadmap took without re-deriving it (roadmap M3 DoD item 4). The annotation is asserted
   mechanically so it cannot be silently dropped.

#### Evidence
- M4/M5/M6 headers: `ROADMAP-v8.md:172` (M4), `:193` (M5), `:214` (M6).

#### Files to edit
```
ROADMAP-v8.md — add a v8-branch annotation line under M4, M5, M6 objectives (M0-M3 headers/checkboxes untouched)
packages/core/tests/integration/eval/v8-m3-verdict-adr.integration.test.ts — assert the 3 annotation markers
```

#### Deep file dependency analysis
- `ROADMAP-v8.md` is the strategic roadmap; only the M4-M6 objective BODIES change (a single annotation line
  each). The M0-M3 headers + checkbox states + the single-flip invariant are preserved.
- The test gains 1 case asserting `ROADMAP-v8.md` contains the branch marker string 3 times (one per M4-M6).

#### Deep Dives
- **Invariant preserved:** no milestone header or checkbox is edited (Baseline Context: ROADMAP-v8 invariant).
  Only objective-body prose gains an annotation line — the release checkbox-flip machinery is untouched.

#### Tasks
1. Extend the test: assert `ROADMAP-v8.md` contains the branch marker under M4, M5, M6 (RED — markers absent).
2. Add the 3 annotation lines to ROADMAP-v8 M4/M5/M6 objectives.
3. Run the test → GREEN.

#### TDD
```
RED:  v8_m3_roadmap_m4_m6_annotated — asserts ROADMAP-v8.md contains the 'v8 branch (M3 D1): CONDITIONAL GO' marker for M4, M5, M6 (FAILS: markers absent)
GREEN: add the 3 annotation lines
REFACTOR: None expected
VERIFY: cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m3
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `v8_m3_roadmap_m4_m6_annotated` returns green — asserts `ROADMAP-v8.md` contains the `v8 branch (M3 D1): CONDITIONAL GO` marker string 3 times (M4, M5, M6).
- [ ] `git diff` on `ROADMAP-v8.md` shows edits only within the M4/M5/M6 objective bodies — the `## M0..## M3` header lines + `[x]`/`[ ]` checkboxes are byte-unchanged.
- [ ] `pnpm exec vitest run --config vitest.integration.config.ts v8-m3` exits 0 (all cases pass).
- [ ] `pnpm lint` exits 0 with zero warnings on the changed test file.

#### DoD
- [ ] Test green — `pnpm exec vitest run --config vitest.integration.config.ts v8-m3`.
- [ ] Zero lint warnings — `pnpm lint`.
- [ ] CHANGELOG `[Unreleased]` updated.

---

## Coverage Matrix

| # | Gap / Requirement (from ROADMAP-v8 M3 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | ADR stating v8 verdict + M1+M2 evidence + crossover T + branch | T1.1 | ADR 0006 with CONDITIONAL GO, disconfirming-first, citations, T=none |
| 2 | On GO: thin-productionization scope (M4-M6) + M6 relax gate | T1.1 | ADR § thin-GO scope + M6 fail-closed per-collection gate condition |
| 3 | On NO-GO: FUNDAMENTAL_RETHINK statement | T1.1 | ADR records why NO-GO was REJECTED (D1 alternatives) — the branch not taken, documented |
| 4 | Branch recorded in ROADMAP-v8 M4-M6 objectives | T2.1 | 3 annotation lines + test asserting them |
| 5 | Executable, evidence-faithful, anti-confirmation-bias verdict | T1.1, T2.1 | structural integration test (disconfirming-first + citation resolution + branch markers) |

**Coverage: 5/5 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm test` (contract) + `pnpm exec vitest run --config vitest.integration.config.ts v8-m3` green.
- [ ] Zero type errors — `pnpm test` (typecheck included).
- [ ] Zero lint warnings — `pnpm lint`.
- [ ] File-size budget respected (ADR + test ≤ 500 lines).
- [ ] CHANGELOG.md updated under `[Unreleased]`.
- [ ] Backward compatibility — N/A (no public API; ADR + roadmap annotation + one test).
- [ ] Plan-specific: the verdict is CONDITIONAL GO with disconfirming evidence FIRST (roadmap risk 2 honored).
- [ ] Runtime-metric proof — N/A (no runtime counter; the structural test IS the observable gate).
- [ ] Plan archived after merge.

## Failure scenarios (when I/O external)

```
(none — no external I/O touched)
```

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate the ADR + roadmap annotation pass the structural check in the real suite.

### Execution
```
cd packages/core && pnpm exec vitest run --config vitest.integration.config.ts v8-m3   # the structural check
cd packages/core && pnpm test                                                          # contract suite + typecheck
cd packages/core && pnpm lint                                                          # zero warnings
```

### Acceptance Criteria
- [ ] `v8-m3` integration test green (all cases).
- [ ] Contract suite green, 0 type errors.
- [ ] Zero lint warnings.
- [ ] Runtime-metric proof — N/A (structural gate is the observable).
- [ ] Failure scenarios — N/A (none — no external I/O touched).

### If Validation Fails
1. Identify plan-caused vs pre-existing failures.
2. Fix plan-caused failures before declaring complete.
3. Re-run the chain.
