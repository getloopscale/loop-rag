# Plan: `/dogfood-run` — REST E2E executor for `@usetheo/rag-api`

> **Version 1.1** — Ship a new Skill `/dogfood-run` that executes REAL end-to-end scenarios against `@usetheo/rag-api` (real HTTP → real Hono server → real Postgres+pgvector → real OpenAI) after each `/implement` IMPLEMENTATION_COMPLETE as a WARN-but-continue gate, with an evolutive scenario catalog (one folder per slice) and evidence files compatible with the existing `/dogfood` judge.
>
> **v1.1 (2026-06-05)** — Auto-absorbed 5 MUST FIX from `.claude/knowledge-base/reviews/dogfood-run-skill-edge-cases-plan-2026-06-05.md` via `inject_must_fix.py`. Each EC-1..EC-5 is listed in the new `## Absorbed MUST-FIX items` section at the end with the exact fix instructions; `/implement` halt-loop SHALL consult that section while executing T3.1 (4 fixes apply there) and T4.1 (1 fix applies there).

## Goal

> "Enable `@usetheo/rag-api` slices to be validated end-to-end against real Postgres + real OpenAI after each `/implement` IMPLEMENTATION_COMPLETE, measured by `pnpm --filter @usetheo/rag-api dogfood-run` exiting 0 with `DOGFOOD_PASS` AND `.claude/knowledge-base/dogfood/evidence/{date}-{slice}/run.json` written containing scenario `s001-collection-crud` with `outcome: pass`."

## Context

`packages/api/` is in active R4.1 development with `packages/api/scripts/smoke.sh` as the only gate — single-shot, single-endpoint, exits on first failure, writes no evidence. The discovery blueprint (`.claude/knowledge-base/discoveries/blueprints/dogfood-run-skill-blueprint.md`, SHIPPABLE 95.0/100) ranked 8 recommendations for shipping `/dogfood-run` as a WARN-but-continue executor wired into `.claude/skills/implement/scripts/run_validation.py:268` (canonical CQ gate location, validated). The existing `/dogfood` skill (`.claude/skills/dogfood/SKILL.md`) is a JUDGE of evidence files — it consumes what `/dogfood-run` produces. The two cycles are complementary, not overlapping.

User decisions locked in the planning session above:
- Name `/dogfood-run` (distinct from `/dogfood` judge)
- Scope REST-only via HTTP real
- Providers 100% OpenAI real, key in `.env` (gitignored at `.gitignore:18`)
- Gatilho post-`IMPLEMENTATION_COMPLETE`, before `/code-quality`
- **WARN-but-continue** policy (never blocks downstream)
- Sem `OPENAI_API_KEY` → `DOGFOOD_BLOCKED` (gracioso, sem fail)

Project rules consulted (Step 0): `architecture.md` (DIP nas fronteiras — runner injeta provider no top), `testing.md` (E2E lane of pyramid — `/dogfood-run` é o E2E previamente ausente), `cycle-rule-schema.md` (canonical verdict vocabularies — novo row a registrar), `cycle-implement.md`, `cycle-code-quality.md`, `dogfood-golden-rule.md`. Zero patterns skills disponíveis (`ls .claude/skills/ | grep patterns` → empty; `ls .claude/skills/generated/` → empty).

## Objective

- [ ] `cycle-dogfood-run` registered as first-class sibling of `cycle-code-quality` in `cycle-rule-schema.md` (R5, blueprint D5)
- [ ] `.claude/rules/cycle-dogfood-run.md` + `.claude/rules/dogfood-run-golden-rule.md` exist, mirror sibling shape (R6)
- [ ] `.claude/skills/dogfood-run/SKILL.md` + `scripts/df_invoke.py` exist; skill is user-invocable (R1)
- [ ] `packages/api/dogfood/runner.ts` boots server on port 0, polls healthz, runs glob-discovered scenarios in lexicographic order, writes evidence file (R1, blueprint D1/D3)
- [ ] `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` AND its companion `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` exist and the scenario exercises POST /v1/collections via real `fetch()` against real HTTP (R3)
- [ ] `check_dogfood_run()` inserted in `run_validation.py` BEFORE `check_code_quality()`, with `--no-dogfood-run` flag mirror (R2)
- [ ] `packages/api/package.json` engines bumped to `>=20.6.0` + `globby ^14` devDep + CHANGELOG entry (R4, blueprint D2)
- [ ] ADR `0002-cq-gate-in-validate.md` materialized in `.claude/knowledge-base/adrs/` (R7, blueprint D5 / plan v1.1 EC-3)

## ADRs

### D1 — Real HTTP via `@hono/node-server`, NOT in-process `app.request()`

**Decision:** dogfood-run runner boots a real HTTP listener and exercises endpoints via Node-native `fetch()`. NOT `app.request()` despite that being the contract-test idiom.

**Rationale:** User explicit "como usuário real" rules out the in-process shortcut. Real HTTP proves bind+listen+TCP+HTTP/1.1 work end-to-end — the existing contract tests already cover the in-process layer (`testing.md` pyramid principle: each layer tests what the layer below cannot).

**Alternatives considered:** (a) `app.request()` — fast but bypasses the network stack; (b) supertest — adds a dep for what native `fetch` does; (c) HTTP/2 — over-engineered for v1.

**Consequences:** runner needs port management (resolved by D3) + startup polling (pattern reused from `smoke.sh`). Per-scenario latency rises ~10-50ms vs in-process — negligible next to real-OpenAI roundtrip.

### D2 — Bump `engines.node` to `>=20.6.0`; use `node --env-file=.env` natively

**Decision:** Update `packages/api/package.json:9` from `"node": ">=20.0.0"` to `">=20.6.0"`. Use Node-native `--env-file` for `.env` loading. NO new runtime dep (no `dotenv`).

**Rationale:** Node 20.0-20.5 are >2 years old, all superseded by 20.18+ LTS. Unbreakable Rule 9 (don't reinvent) — `--env-file` is the standard library way; `dotenv` would be unnecessary surface area.

**Alternatives considered:** (a) `dotenv ^16.x` runtime dep — works without engines bump but adds transitive surface; (b) shell `export OPENAI_API_KEY=...` only — breaks interactive dev; (c) handwritten `.env` parser — violates Rule 9.

**Consequences:** Anyone on Node < 20.6 sees `engines` warning on `pnpm install`. Mitigated by `[Unreleased] § Changed` CHANGELOG entry.

### D3 — Port 0 (kernel-assigned), captured from `serve()` callback

**Decision:** Runner boots with `PORT=0`; reads actual port from the callback at `packages/api/src/server.ts:13-15` (`({ port: actualPort }) => ...`).

**Rationale:** Fixed `PORT=8787` (smoke.sh default) collides if another smoke or dev server is running. Port 0 is the POSIX-standard zero-collision pattern.

**Alternatives considered:** (a) `lsof -i :8787` precheck — TOCTOU race; (b) random port in range — non-zero collision probability.

**Consequences:** Server log line becomes dynamic. Validated: only `smoke.sh:13-14` references the literal 8787, and dogfood-run replaces smoke.sh for evolutive runs.

### D4 — Evidence file extends `dogfood-golden-rule § 5` without breaking the judge

**Decision:** Every evidence file includes the 5 required frontmatter fields verbatim (`scenario`, `date`, `operator`, `outcome`, `summary`) PLUS dogfood-run extensions below the required block (`dogfood_run_version`, `slice_invoked_from`, `duration_ms`, `openai_tokens_in/out`, `openai_cost_usd`, `scenarios[]`, `regression_vs_last_run`).

**Rationale:** `.claude/rules/dogfood-golden-rule.md:71-81` locks the contract — any change to required fields needs ADR + operator sign-off + CHANGELOG. Extensions below the locked block are append-only metadata; judge parser ignores unknown keys (forward-compatible).

**Alternatives considered:** (a) new evidence directory parallel to `evidence/` — fragments judge's consumer surface; (b) propose changes to golden rule — heavyweight + premature.

**Consequences:** `/dogfood` (judge) consumes dogfood-run-produced files with zero changes. Extensions enrich `/review`'s narrative and inform future cost/regression thresholds.

### D5 — `cycle-dogfood-run` is a NEW cycle sibling of `cycle-code-quality`, NOT a sub-mode of `cycle-dogfood`

**Decision:** Treat dogfood-run as its own cycle with own rule file (`.claude/rules/cycle-dogfood-run.md`), own golden rule (`.claude/rules/dogfood-run-golden-rule.md`), own row in `cycle-rule-schema.md`. NOT a sub-mode of `cycle-dogfood` (judge) — different decision shapes (executor vs judge).

**Rationale:** `cycle-rule-schema.md:65` says: "Do NOT introduce a new verdict token without adding it to this matrix and explaining why an existing token does not fit." dogfood-run's `DOGFOOD_PASS/_WITH_CAVEATS/_REGRESSION/_BLOCKED` don't fit dogfood's evidence-readiness vocabulary — semantic gap is real.

**Alternatives considered:** (a) reuse `cycle-dogfood` vocabulary — loses regression-vs-baseline semantic; (b) reuse `cycle-code-quality` vocabulary — loses WARN-only nuance and BLOCKED-on-precondition lane; (c) keep unregistered — violates schema rule.

**Consequences:** Implementation must include all 4 artifacts (cycle rule, golden rule, schema row, addendum paragraph). CHANGELOG `[Unreleased] § Added` entry mandatory.

### D6 — WARN-but-continue: dogfood-run NEVER blocks downstream

**Decision:** In `run_validation.py`, `check_dogfood_run()` status translation is: any non-PASS verdict → `WARN` (never `FAIL`). The function returns status `WARN` for `DOGFOOD_REGRESSION` AND `DOGFOOD_BLOCKED` AND `DOGFOOD_PASS_WITH_CAVEATS`. Only `DOGFOOD_PASS` returns status `PASS`. Validation script aggregator does NOT exit non-zero on any dogfood-run outcome.

**Rationale:** User explicit decision in session ("avisar mas seguir"). The HARD gate is `/code-quality` (which already lives in the same validation script and blocks `IMPLEMENTATION_COMPLETE` on `FAIL_HARD`/`INVALID` per ADR 0002). Doubling-up gates risks false positives blocking shipping on LLM flakiness or transient OpenAI 429s.

**Alternatives considered:** (a) HARD gate on `DOGFOOD_REGRESSION` — risks blocking on OpenAI rate-limit (regression = transient infrastructure, not code defect); (b) hybrid (HARD on persistence-layer regressions, WARN on LLM regressions) — over-engineered for v1.

**Consequences:** Operators must consume dogfood-run output via `/review` (which can promote regressions to HIGH severity per discretion). Regressions remain visible in 3 places: (i) `[DOGFOOD-RUN]` section of `run_validation.py` report; (ii) evidence file persisted to `knowledge-base/dogfood/evidence/`; (iii) operator-readable run.json.

### D7 — Scenario auto-discovery via `globby`, NOT `node:fs.glob`

**Decision:** Runner uses `globby ^14` (devDep) for scenario discovery via `packages/api/dogfood/scenarios/s*/scenario.ts` pattern. NOT Node-native `fs.glob` (stable Node 22+).

**Rationale:** `engines.node: >=20.6.0` (per D2) does NOT guarantee Node 22+. `globby` is a 3-line `import` with well-known semantics. When engines is later bumped to `>=22`, swap to `fs.glob` in one task.

**Alternatives considered:** (a) `fs.glob` direct — fails on Node 20.x; (b) manual `readdir` + filter — reinvents `globby`; (c) hardcoded scenario manifest — defeats the "evolutive" requirement.

**Consequences:** One devDep added. Documented swap path when engines bumps to >=22. Per Unbreakable Rule 9 (don't reinvent).

## Dependency Graph

```
Phase 0: Cycle infra + golden rule (HARD prereq for everything else)
  T0.1 cycle-dogfood-run.md ──┐
  T0.2 dogfood-run-golden-rule.md ──┤
  T0.3 cycle-rule-schema.md row ──┤
  T0.4 ADR 0002 materialize ──┘
                        │
                        ▼
Phase 1: Workspace deps (engines + globby + CHANGELOG)
  T1.1 packages/api/package.json bump ──▶ T1.2 CHANGELOG
                        │
                        ▼
Phase 2: Skill scaffold (parallel-safe with Phase 3 once Phase 1 done)
  T2.1 .claude/skills/dogfood-run/SKILL.md
  T2.2 .claude/skills/dogfood-run/scripts/df_invoke.py + tests
                        │
                        ▼
Phase 3: Runner + first scenario (depends on Phase 1+2)
  T3.1 packages/api/dogfood/runner.ts
  T3.2 packages/api/dogfood/scenarios/s001-collection-crud/{scenario.ts, expected.md}
  T3.3 pnpm dogfood-run script in package.json
                        │
                        ▼
Phase 4: Validation gate integration (depends on Phase 2 + Phase 3)
  T4.1 check_dogfood_run() in run_validation.py
  T4.2 --no-dogfood-run flag
  T4.3 test_df_gate.py mirror of test_cq_gate.py
                        │
                        ▼
Phase 5: Dogfood manifest setup (depends on Phase 0)
  T5.1 knowledge-base/dogfood/manifest.md with anchor "@usetheo/rag-api smoke"
  T5.2 knowledge-base/dogfood/evidence/.gitkeep
                        │
                        ▼
Final Phase: Integration Validation (depends on ALL above)
```

Phases 0 → 1 → 2 → 3 → 4 are sequential (each depends on prior). Phase 5 can run parallel with Phase 3+4 (independent). Final Phase runs after all.

---

## Phase 0: Cycle infrastructure + golden rule

**Objective:** Register `cycle-dogfood-run` as a first-class cycle in the schema and materialize its golden rule BEFORE any skill or runner code is written. Per `cycle-rule-schema.md:65`, new verdict tokens must be in the matrix before being emitted.

### T0.1 — Create `.claude/rules/cycle-dogfood-run.md`

#### Objective
Materialize the cycle SoT mirroring `cycle-code-quality.md` shape (which is the closest sibling per blueprint D5).

#### Evidence
Blueprint D5 (`.claude/knowledge-base/discoveries/blueprints/dogfood-run-skill-blueprint.md` § ADRs § D5) requires the cycle rule file to exist before any skill artifact references it. `cycle-rule-schema.md:9-30` mandates all `cycle-*.md` files include sections: Purpose, Pre-conditions, Chain, Anti-patterns, Cross-references (required) + Verdicts + Output (recommended for utility cycles).

#### Files to edit
```
.claude/rules/cycle-dogfood-run.md — (NEW) cycle SoT mirroring cycle-code-quality.md
```

#### Deep file dependency analysis
- `.claude/rules/cycle-dogfood-run.md` will be cross-referenced from: (i) `cycle-rule-schema.md` (row added in T0.3); (ii) `.claude/skills/dogfood-run/SKILL.md` (§ Cycle contract, T2.1); (iii) `.claude/rules/cycle-implement.md` (§ Hard gates post-halt-loop — must mention dogfood-run as WARN-only sibling of /code-quality).
- Cross-reference check (`scripts/check_xrefs.py` — referenced by `cycle-rule-schema.md:74`) will validate every backtick-quoted path resolves. New file paths cited must exist or be (NEW) tagged in this plan.

#### Deep Dives
- **Sections required** (per `cycle-rule-schema.md:9-30`): Purpose, Pre-conditions, Chain (fenced code block), Anti-patterns, Cross-references. Recommended: Verdicts (verdict matrix locked vocabulary), Output (evidence files).
- **Verdicts to document**: `DOGFOOD_PASS` (100), `DOGFOOD_PASS_WITH_CAVEATS` (89, e.g., latency above p95 threshold), `DOGFOOD_REGRESSION` (49 — recoverable lane), `DOGFOOD_BLOCKED` (0 — precondition absent). Mirror exact band ranges from `cycle-code-quality.md`.
- **Pre-conditions**: (a) `OPENAI_API_KEY` present in `.env` OR exported in shell; (b) docker-compose `pgvector` healthy (`pg_isready`); (c) `THEORAG_PG_URI` exported; (d) `pnpm install` ran for `packages/api`. If any absent → `DOGFOOD_BLOCKED`.
- **Anti-patterns**: (i) running dogfood-run against mocks (defeats purpose); (ii) committing the `.env` (gitignored at `.gitignore:18` — never bypass); (iii) treating `DOGFOOD_REGRESSION` as `FAIL_HARD` (violates D6 WARN-only); (iv) deleting old evidence files (audit trail per `audit-trail-rotation.md`).

#### Tasks
1. Read `cycle-code-quality.md` and `cycle-rule-schema.md` (sections "Required sections" + "Canonical verdict vocabularies") for shape compliance.
2. Write `.claude/rules/cycle-dogfood-run.md` with all required sections + Verdicts table + Output section.
3. Verify cross-references resolve (manually grep each backtick-quoted path).

#### TDD
```
RED:     scripts/check_xrefs.py — should report 100% references resolved AFTER T0.1 + T0.3 land (run BEFORE T0.3 to confirm new refs from this file would fail; defer the assert until T0.3 completes)
RED:     test_cycle_dogfood_run_has_required_sections() — assert file exists; assert each required section header present; assert verdict matrix row format matches cycle-rule-schema.md:9-30. Place at .claude/skills/dogfood-run/tests/test_cycle_rule_shape.py (NEW path; runner via pytest if Python tests exist, else as a small standalone smoke script).
GREEN:   Implement cycle-dogfood-run.md
REFACTOR: Trim prose; ensure single source of truth (no duplicate content vs schema)
VERIFY:  python3 scripts/check_xrefs.py (when wired) OR manual: for path in $(grep -oE '`[^`]+\.(md|txt|py|sh|ts)`' .claude/rules/cycle-dogfood-run.md | tr -d '`'); do test -e "$path" || echo "MISS $path"; done
```

#### Acceptance Criteria
- [ ] `.claude/rules/cycle-dogfood-run.md` exists
- [ ] All 5 required sections present (Purpose, Pre-conditions, Chain, Anti-patterns, Cross-references)
- [ ] Verdicts section documents 4 tokens with band ranges + cap values
- [ ] Output section lists `knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/run.json` + `.md` evidence file
- [ ] Every cited path exists in the repo or is marked (NEW) in this plan
- [ ] File ≤ 500 LoC (`architecture.md` budget)

#### DoD
- [ ] T0.1 acceptance criteria all checked
- [ ] No fabricated cross-references (each path validated via `test -e`)

---

### T0.2 — Create `.claude/rules/dogfood-run-golden-rule.md`

#### Objective
Lock the unbreakable contract for `/dogfood-run` (mirroring `dogfood-golden-rule.md` § structure but for the executor, not the judge).

#### Evidence
Blueprint D5 mandates a golden rule file. `dogfood-golden-rule.md` is the closest sibling (same domain, different role). `code-quality-golden-rule.md` is closer in pipeline position but its WARN-only invariant differs from CQ's HARD gate (per D6 of this plan).

#### Files to edit
```
.claude/rules/dogfood-run-golden-rule.md — (NEW) lock WARN-only invariant + evidence file contract
```

#### Deep file dependency analysis
- Will be cited from: (i) `.claude/rules/cycle-dogfood-run.md` § Cross-references; (ii) `.claude/skills/dogfood-run/SKILL.md` § "Hard caps" reference.
- Locks: (i) WARN-only invariant (verdict never elevates to FAIL); (ii) evidence file 5 required fields per `dogfood-golden-rule.md:55-65`; (iii) scenario folder convention `packages/api/dogfood/scenarios/s*/`; (iv) provider posture (real OpenAI, key from `.env`); (v) port 0 + healthz-poll startup; (vi) regression baseline comparison method (last evidence file by mtime, same slice tag).

#### Deep Dives
- **Sections required** (per `dogfood-golden-rule.md` shape): § 1 Verdict tokens (LOCKED), § 2 Severity rubric (LOCKED), § 3 Hard caps (LOCKED), § 4 WARN-only invariant (NEW vs sibling), § 5 Evidence file contract (cite dogfood-golden-rule.md:55-65 as source), § 6 When this rule may change (LOCKED — ADR + CHANGELOG required), § 7 Failure modes.
- **Hard caps**: (i) evidence file missing required fields → `DOGFOOD_BLOCKED`; (ii) scenario folder pattern violated → `DOGFOOD_BLOCKED`; (iii) `OPENAI_API_KEY` absent at runtime → `DOGFOOD_BLOCKED` (NOT fail); (iv) Postgres unreachable → `DOGFOOD_BLOCKED`.
- **WARN-only invariant** (the LOCK that differentiates from CQ): `check_dogfood_run()` in run_validation.py MUST map any verdict ≠ `DOGFOOD_PASS` to status `WARN`, NEVER status `FAIL`. Changing this requires ADR.

#### Tasks
1. Read `dogfood-golden-rule.md` end-to-end + `code-quality-golden-rule.md` for sibling shape.
2. Write `.claude/rules/dogfood-run-golden-rule.md` with 7 sections.
3. Cross-link from `.claude/rules/cycle-dogfood-run.md` (update T0.1 file to add the reference).

#### TDD
```
RED:     test_golden_rule_has_warn_only_invariant() — grep for "WARN" + "never" + "FAIL" in the file; assert all three present
RED:     test_golden_rule_lists_4_verdict_tokens() — grep for DOGFOOD_PASS, DOGFOOD_PASS_WITH_CAVEATS, DOGFOOD_REGRESSION, DOGFOOD_BLOCKED
GREEN:   Implement dogfood-run-golden-rule.md
REFACTOR: Cite dogfood-golden-rule.md:55-65 for evidence contract (avoid duplication)
VERIFY:  bash test_golden_rule_shape.sh (small shell smoke — written alongside)
```

#### Acceptance Criteria
- [ ] `.claude/rules/dogfood-run-golden-rule.md` exists
- [ ] § 1-7 sections present (mirroring dogfood-golden-rule shape)
- [ ] § 4 WARN-only invariant explicitly states "MUST NOT map any verdict to FAIL"
- [ ] Cross-link from `.claude/rules/cycle-dogfood-run.md` added
- [ ] File ≤ 500 LoC

#### DoD
- [ ] T0.2 acceptance criteria checked
- [ ] Both T0.1 and T0.2 cross-reference each other (bidirectional integrity)

---

### T0.3 — Add row + addendum to `.claude/rules/cycle-rule-schema.md`

#### Objective
Register the new cycle's verdict vocabulary in the canonical matrix per the schema's locked rule (`cycle-rule-schema.md:65`).

#### Evidence
`cycle-rule-schema.md:44-54` is the canonical matrix; the schema explicitly mandates additions go through this table.

#### Files to edit
```
.claude/rules/cycle-rule-schema.md — (EDIT) add row after `cycle-judge-codex` row; add addendum paragraph after existing addenda
```

#### Deep file dependency analysis
- `cycle-rule-schema.md` is consumed by every cycle rule file. New row must follow exact column ordering (`Cycle | OK | OK with caveats | Not OK — recoverable | Not OK — structural`).
- Addendum paragraph is consumed by readers learning vocabulary differences. Must explain why `DOGFOOD_REGRESSION` and `DOGFOOD_BLOCKED` don't fit existing tokens.

#### Deep Dives
- **Exact insertion point**: after line 54 (`dogfood` row). Order is utility cycles together.
- **Exact row text** (from blueprint Subsection 4.3):
  ```
  | `cycle-dogfood-run` (utility, WARN-only) | `DOGFOOD_PASS` | `DOGFOOD_PASS_WITH_CAVEATS` | `DOGFOOD_REGRESSION` | `DOGFOOD_BLOCKED` |
  ```
- **Addendum** (insert after bullet for `dogfood` at line 62):
  > **dogfood-run** mirrors the structural shape of cycle-code-quality (PASS / WITH_CAVEATS / FAIL) but introduces `DOGFOOD_REGRESSION` as the "recoverable" lane because regression IS the central concept the cycle exists to detect — a sibling cycle without baseline comparison (e.g., code-quality) has no equivalent. `DOGFOOD_BLOCKED` occupies the "structural" lane reserved elsewhere for `INVALID`: the cycle blocks not because of a contract violation but because a pre-condition is absent (no `OPENAI_API_KEY`, Postgres unreachable, OpenAI 429 sustained beyond retry budget). Per the WARN-only invariant in `.claude/rules/dogfood-run-golden-rule.md § 4`, no verdict — not even `DOGFOOD_REGRESSION` — blocks downstream `/code-quality` or `/review`.

#### Tasks
1. Read `cycle-rule-schema.md:40-65` to confirm exact location.
2. Edit file: add row + addendum at exact positions.
3. Run `scripts/check_xrefs.py` (if exists) OR manual: `wc -l .claude/rules/cycle-rule-schema.md` before/after (delta = ~3 lines: 1 row + addendum paragraph).

#### TDD
```
RED:     test_schema_has_dogfood_run_row() — grep -c 'cycle-dogfood-run' .claude/rules/cycle-rule-schema.md should return >= 1 (row) + 1 (addendum) = 2
RED:     test_schema_has_4_dogfood_run_verdict_tokens() — grep for DOGFOOD_PASS, _WITH_CAVEATS, _REGRESSION, _BLOCKED in cycle-rule-schema.md; each found at least once
GREEN:   Edit the schema file
REFACTOR: None expected — locked file format
VERIFY:  grep -c 'cycle-dogfood-run' .claude/rules/cycle-rule-schema.md → 2
```

#### Acceptance Criteria
- [ ] Row added in canonical matrix (column ordering matches existing rows)
- [ ] Addendum paragraph added (explains why existing tokens don't fit)
- [ ] No existing row modified (additive only)
- [ ] `cycle-rule-schema.md` still parseable as markdown table

#### DoD
- [ ] T0.3 acceptance criteria checked
- [ ] T0.1 → T0.2 → T0.3 chain integrity maintained (each references the next/prior)

---

### T0.4 — Materialize ADR 0002 `cq-gate-in-validate`

#### Objective
Close the ghost-reference gap exposed in plan v1.1 EC-3 + blueprint ADR D5: ADR 0002 is referenced by `cycle-code-quality.md:20` and `cycle-implement.md:50` but the markdown file does not exist in `.claude/knowledge-base/adrs/`.

#### Evidence
- `find . -type f -iname "*cq-gate*"` returns zero `.md` files
- `.claude/knowledge-base/adrs/` directory is empty (created in this session)
- `run_validation.py:234-296` implements the ADR; only the document is missing
- `.claude/skills/implement/tests/test_cq_gate.py` references ADR 0002 in docstring

This is a HONESTY task (Unbreakable Rule 3) — documenting what already shipped.

#### Files to edit
```
.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md — (NEW) materialize the existing-but-undocumented decision
```

#### Deep file dependency analysis
- Will close back-references in `cycle-code-quality.md:20` and `cycle-implement.md:50` (no edits needed there; the ADR slug already matches).
- Mirror shape of existing ADRs (search for `.md` files in `.claude/knowledge-base/adrs/` to find existing pattern — currently empty, so use MADR 3.0 template).

#### Deep Dives
- **MADR 3.0 sections**: Title (with status), Context, Decision Drivers, Decision Outcome (positive + negative consequences), Pros/Cons of Options, More Information.
- **Decision retro-documented**: "Code-quality runs INSIDE run_validation.py at Step 5, not separately at Step 5.5. The Skill tool re-invocation at Step 5.5 is narrative-only."
- **Drivers**: (i) IMPLEMENTATION_COMPLETE must not be a soft promise — CQ must HARD gate; (ii) Step 5 already exists as the validation gate; reusing it avoids a second gate file; (iii) `cq_invoke.py` helper is the subprocess-isolation primitive.

#### Tasks
1. Read `run_validation.py:234-296` for the implemented behavior.
2. Read `.claude/skills/implement/tests/test_cq_gate.py` for the docstring reference.
3. Write the ADR in MADR 3.0 format documenting WHAT was decided + WHY + WHEN.
4. Verify `cycle-code-quality.md:20` reference now resolves (the file exists).

#### TDD
```
RED:     test_adr_0002_exists_at_expected_path() — assert .claude/knowledge-base/adrs/0002-cq-gate-in-validate.md exists
RED:     test_adr_0002_documents_warn_levels() — assert ADR text mentions FAIL_HARD/INVALID → FAIL + PASS_WITH_CAVEATS/FAIL_SOFT → WARN
GREEN:   Write the ADR file
REFACTOR: None expected
VERIFY:  test -f .claude/knowledge-base/adrs/0002-cq-gate-in-validate.md && grep -q "FAIL_HARD" .claude/knowledge-base/adrs/0002-cq-gate-in-validate.md
```

#### Acceptance Criteria
- [ ] `.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md` exists
- [ ] MADR 3.0 sections present
- [ ] Verdict-to-status mapping documented (PASS→PASS, PASS_WITH_CAVEATS/FAIL_SOFT→WARN, FAIL_HARD/INVALID→FAIL)
- [ ] References to `run_validation.py:234-296` and `test_cq_gate.py:1` included
- [ ] Status header: "Accepted (retro-documented {date})"

#### DoD
- [ ] T0.4 acceptance criteria checked
- [ ] Following ghost-reference gap: `find . -type f -name "0002*.md"` returns the new file

---

## Phase 1: Workspace deps + CHANGELOG

**Objective:** Bump Node engines (D2) + add `globby` devDep (D7) + CHANGELOG entry. Prereq for Phase 2/3 which use `node --env-file=.env` natively.

### T1.1 — Bump `packages/api/package.json` engines + add globby devDep

#### Objective
Enable `node --env-file=.env` natively (D2) and `globby` scenario discovery (D7).

#### Evidence
`packages/api/package.json:9` currently `"node": ">=20.0.0"`. Per D2, bump to `>=20.6.0` (Node 20.6 stable since May 2023, all current LTS 20.18+). Per D7, `globby ^14` enables `fs.glob`-equivalent on Node < 22.

#### Files to edit
```
packages/api/package.json — engines.node bump 20.0.0 → 20.6.0; add globby ^14 to devDependencies
```

#### Deep file dependency analysis
- `package.json:9` consumed by `pnpm install` engines check (warning, not failure, on mismatch).
- `globby ^14` added to devDependencies (only runner consumes it; runner runs via `tsx`, also devDep).
- No runtime impact for lib consumers — `@usetheo/rag-api` is private (`packages/api/package.json:7`).

#### Deep Dives
- **globby version pin**: `^14` (latest major as of 2026-06; ESM-only, aligned with `"type": "module"` at line 5).
- **No `dotenv` added** (per D2 — Node native).

#### Tasks
1. Edit `packages/api/package.json`: change `"node": ">=20.0.0"` to `"node": ">=20.6.0"`.
2. Add `"globby": "^14.0.0"` to `devDependencies` (alphabetic order: between `@types/node` and `tsx`).
3. Run `pnpm install` from repo root to update lockfile.
4. Verify `pnpm-lock.yaml` includes globby resolution.

#### TDD
```
RED:     test_engines_node_minimum_supports_env_file() — read packages/api/package.json, assert engines.node satisfies ">=20.6.0"
RED:     test_globby_in_dev_deps() — read package.json, assert devDependencies contains "globby"
GREEN:   Edit package.json
REFACTOR: None expected
VERIFY:  jq '.engines.node' packages/api/package.json → "\">=20.6.0\""  AND  jq '.devDependencies.globby' packages/api/package.json → /^\"\\^14/
```

#### Acceptance Criteria
- [ ] `engines.node` is `>=20.6.0`
- [ ] `devDependencies.globby` is `^14.0.0` (or compatible)
- [ ] `pnpm install` succeeds
- [ ] No new runtime dependencies introduced
- [ ] File ≤ 500 LoC

#### DoD
- [ ] T1.1 acceptance criteria checked
- [ ] `pnpm-lock.yaml` updated

---

### T1.2 — CHANGELOG entry under `[Unreleased] § Changed`

#### Objective
Per Unbreakable Rule 6, document the engines bump in CHANGELOG.

#### Evidence
`CHANGELOG.md` exists. `architecture.md` + `cycle-implement.md:Step 5` reference CHANGELOG hygiene as a final-validation gate.

#### Files to edit
```
CHANGELOG.md — add entry under [Unreleased] § Changed
```

#### Deep file dependency analysis
- `CHANGELOG.md` consumed by `/release` for semver derivation. § Changed → minor bump. Engines bump alone is a non-breaking change (warning only); category Changed is correct.
- The `[Unreleased] § Added` entry for `/dogfood-run` itself goes in T2.1 (when the skill ships).

#### Tasks
1. Open `CHANGELOG.md`.
2. Add entry under `[Unreleased] § Changed`: "Bumped `@usetheo/rag-api` minimum Node version from `>=20.0.0` to `>=20.6.0` to use Node-native `--env-file` flag (no new runtime dependency)."

#### TDD
```
RED:     test_changelog_has_engines_bump_entry() — grep CHANGELOG.md for "20.6.0" + "node" + "--env-file"; all three present in [Unreleased] section
GREEN:   Add the CHANGELOG entry
REFACTOR: None expected
VERIFY:  grep -A 5 '\[Unreleased\]' CHANGELOG.md | grep -E '20\.6\.0|env-file'
```

#### Acceptance Criteria
- [ ] Entry exists under `[Unreleased] § Changed`
- [ ] Cites Node 20.6.0 specifically
- [ ] References the user-visible reason (native `--env-file`)

#### DoD
- [ ] T1.2 acceptance criteria checked
- [ ] `[Unreleased]` section parseable per Keep a Changelog format

---

## Phase 2: Skill scaffold

**Objective:** Create the `/dogfood-run` skill artifacts (SKILL.md + df_invoke helper). Depends on Phase 0 (cycle/golden rule must exist to reference).

### T2.1 — Create `.claude/skills/dogfood-run/SKILL.md`

#### Objective
Define the skill entry point that wraps the runner + writes evidence files.

#### Evidence
Mirrors `.claude/skills/code-quality/SKILL.md` shape (closest sibling per blueprint cross-cutting comparison). The skill exists to be invoked by `run_validation.py:check_dogfood_run()` (T4.1) via `df_invoke.py` (T2.2).

#### Files to edit
```
.claude/skills/dogfood-run/SKILL.md — (NEW) skill definition with frontmatter + invocation contract
.claude/skills/dogfood-run/scripts/__init__.py — (NEW) empty package marker for df_invoke import
```

#### Deep file dependency analysis
- SKILL.md frontmatter consumed by Claude Code at session start to register the skill as user-invocable.
- Frontmatter must include: `name`, `description`, `user-invocable: true`, `allowed-tools`, `argument-hint`. Reference: `.claude/skills/code-quality/SKILL.md:1-7` for exact format.
- § Cycle contract references `.claude/rules/cycle-dogfood-run.md` (T0.1) and `.claude/rules/dogfood-run-golden-rule.md` (T0.2) — both must exist first.

#### Deep Dives
- **Frontmatter** (paste-ready):
  ```yaml
  ---
  name: dogfood-run
  description: Execute REAL end-to-end scenarios against @usetheo/rag-api via real HTTP + real Postgres + real OpenAI. Invoked by /implement post-IMPLEMENTATION_COMPLETE as WARN-but-continue gate. Writes evidence files compatible with the /dogfood judge. Scenarios live in packages/api/dogfood/scenarios/sN-{slug}/ — evolutive (one folder per slice).
  user-invocable: true
  allowed-tools: Read Glob Grep Bash Write Edit
  argument-hint: "[plan-slug] [--no-write-evidence]"
  ---
  ```
- **Workflow** (per cycle-rule-schema.md required-section "Chain"):
  1. Validate preconditions (`OPENAI_API_KEY` in env, Postgres reachable).
  2. Boot server via `pnpm --filter @usetheo/rag-api start` on port 0; capture port from server log.
  3. Glob `packages/api/dogfood/scenarios/s*/scenario.ts`; sort lexicographic.
  4. For each scenario: import default export; invoke with `{baseUrl, ctx}` ; collect result.
  5. Compare aggregate result to last evidence file (regression detection).
  6. Write evidence file at `knowledge-base/dogfood/evidence/{date}-{slice}/run.json` + companion `.md`.
  7. Emit verdict per `.claude/rules/dogfood-run-golden-rule.md § 2`.

#### Tasks
1. Read `.claude/skills/code-quality/SKILL.md` for sibling shape.
2. Write SKILL.md with frontmatter + all required sections.
3. Create empty `scripts/__init__.py` for Python package.

#### TDD
```
RED:     test_skill_frontmatter_user_invocable() — read SKILL.md; parse frontmatter; assert user-invocable: true
RED:     test_skill_cycle_contract_references_cycle_dogfood_run() — assert SKILL.md references cycle-dogfood-run.md (filename)
RED:     test_skill_workflow_has_7_steps() — count numbered steps in Workflow section >= 7
GREEN:   Write SKILL.md
REFACTOR: Trim to essentials; defer details to cycle rule + golden rule
VERIFY:  test -f .claude/skills/dogfood-run/SKILL.md && head -10 .claude/skills/dogfood-run/SKILL.md | grep -q 'user-invocable: true'
```

#### Acceptance Criteria
- [ ] `.claude/skills/dogfood-run/SKILL.md` exists
- [ ] Frontmatter has `name: dogfood-run`, `user-invocable: true`
- [ ] § Cycle contract references `.claude/rules/cycle-dogfood-run.md` + `.claude/rules/dogfood-run-golden-rule.md`
- [ ] Workflow has at least 7 numbered steps (precondition + boot + discover + run + compare + write + verdict)
- [ ] File ≤ 500 LoC

#### DoD
- [ ] T2.1 acceptance criteria checked
- [ ] Skill discoverable: `grep -r 'name: dogfood-run' .claude/skills/` returns the new file

---

### T2.2 — Create `.claude/skills/dogfood-run/scripts/df_invoke.py` + test

#### Objective
Subprocess-isolated invocation wrapper mirroring `cq_invoke.py` shape, called by `check_dogfood_run()` in T4.1.

#### Evidence
`.claude/skills/code-quality/scripts/cq_invoke.py:28-31` is the canonical shape; `run_validation.py:253-275` shows how it's consumed via `sys.path.insert + import`.

#### Files to edit
```
.claude/skills/dogfood-run/scripts/df_invoke.py — (NEW) invoke() returning verdict dict OR None
.claude/skills/dogfood-run/tests/test_df_invoke.py — (NEW) unit tests for invoke() with stubbed subprocess
```

#### Deep file dependency analysis
- `df_invoke.invoke(plan_slug, project_root)` consumed by `check_dogfood_run()` in T4.1.
- Returns: `{"verdict": str, "score_cap": int, "hard_caps_triggered": list, "scenarios_run": int, "regression_count": int}` OR `None` on script unavailable.
- Subprocess invocation: `pnpm --filter @usetheo/rag-api dogfood-run [--no-write-evidence]` (script added in T3.3).
- Must handle: (i) `OPENAI_API_KEY` missing → return verdict `DOGFOOD_BLOCKED`; (ii) subprocess non-zero exit → return verdict `DOGFOOD_BLOCKED` (NOT FAIL — per D6); (iii) JSON parse error → return None (graceful).

#### Deep Dives
- **Signature**: `def invoke(plan_slug: str, project_root: Path, *, write_evidence: bool = True) -> dict[str, Any] | None`.
- **Subprocess command**: `["pnpm", "--filter", "@usetheo/rag-api", "dogfood-run"]` + `["--no-write-evidence"]` if `write_evidence=False`.
- **Parse contract**: runner writes JSON to stdout's final line (markers `=== DOGFOOD-RUN VERDICT ===` + JSON + `=== END VERDICT ===` for robustness against log lines).
- **Timeout**: 600s (10 min) — accounts for OpenAI roundtrips on slower regions.

#### Tasks
1. Read `cq_invoke.py:1-50` for shape.
2. Write `df_invoke.py` with `invoke()` function.
3. Write `test_df_invoke.py` with 3 tests: (i) happy path (mock subprocess returning verdict JSON); (ii) blocked path (missing env var); (iii) None path (subprocess crash).

#### TDD
```
RED:     test_df_invoke_returns_pass_verdict_on_success() — mock subprocess.run returning stdout with verdict JSON; assert invoke() returns dict with verdict=DOGFOOD_PASS
RED:     test_df_invoke_returns_blocked_when_env_missing() — mock subprocess returning exit 1 + stderr "OPENAI_API_KEY"; assert invoke() returns verdict DOGFOOD_BLOCKED
RED:     test_df_invoke_returns_none_on_parse_error() — mock subprocess returning garbage stdout; assert invoke() returns None
GREEN:   Implement df_invoke.py
REFACTOR: Extract subprocess command construction
VERIFY:  pytest .claude/skills/dogfood-run/tests/test_df_invoke.py -v
```

#### Acceptance Criteria
- [ ] `df_invoke.py:invoke(slug, root, *, write_evidence=True)` exists
- [ ] 3 tests passing
- [ ] Mirrors `cq_invoke.py` interface shape
- [ ] Timeout 600s
- [ ] Returns `None` (not crash) on any unexpected condition
- [ ] File ≤ 500 LoC

#### DoD
- [ ] T2.2 acceptance criteria checked
- [ ] `pytest .claude/skills/dogfood-run/tests/` returns exit 0

---

## Phase 3: Runner + first scenario

**Objective:** Ship the executable runner (`packages/api/dogfood/runner.ts`) + first evolutive scenario (s001-collection-crud). Depends on Phase 1 (globby + engines) and Phase 2 (SKILL.md defined).

### T3.1 — Create `packages/api/dogfood/runner.ts`

#### Objective
Boot server on port 0, glob-discover scenarios, run each in order, write evidence, emit verdict JSON on stdout.

#### Evidence
- `packages/api/scripts/smoke.sh:11-63` shows the orchestration topology to inherit.
- `packages/api/src/server.ts:13-15` shows the port-capture callback.
- Plan D1 + D3 + D7 lock the technical approach.

#### Files to edit
```
packages/api/dogfood/runner.ts — (NEW) main entrypoint; reads env, boots server, runs scenarios
packages/api/dogfood/_helpers/evidence.ts — (NEW) writes evidence file with frontmatter per D4
packages/api/dogfood/_helpers/regression.ts — (NEW) compares current vs last evidence file by mtime
packages/api/dogfood/runner.test.ts — (NEW) integration test for runner with stub scenario
```

#### Deep file dependency analysis
- `runner.ts` imports `globby` (from devDeps per T1.1), `@hono/node-server`'s `serve`, `createApp` from `../src/server/app.js`, and the helpers.
- `evidence.ts` is independent — pure function `writeEvidence(dir, payload): Promise<void>`.
- `regression.ts` reads previous `run.json` files; if no prior exists, returns `{baseline: null, regressions: []}` (graceful — first run never reports regression).
- `runner.test.ts` exercises runner with ONE stub scenario that asserts true (no real HTTP needed; tests the orchestration only). Real-HTTP exercise happens in Final Phase Integration Validation.

#### Deep Dives
- **Runner structure** (~150 LoC budget):
  ```ts
  import { serve } from '@hono/node-server';
  import { globby } from 'globby';
  import { createApp } from '../src/server/app.js';
  import { writeEvidence } from './_helpers/evidence.js';
  import { detectRegressions } from './_helpers/regression.js';

  async function main() {
    // 1. Preconditions
    if (!process.env.OPENAI_API_KEY) {
      console.log('=== DOGFOOD-RUN VERDICT ===');
      console.log(JSON.stringify({ verdict: 'DOGFOOD_BLOCKED', reason: 'OPENAI_API_KEY absent' }));
      console.log('=== END VERDICT ===');
      process.exit(0); // WARN-only — never non-zero
    }
    // 2. Boot server on port 0
    const app = createApp();
    let actualPort = 0;
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0 }, ({ port }) => {
        actualPort = port;
        resolve(s);
      });
    });
    const baseUrl = `http://127.0.0.1:${actualPort}`;
    try {
      // 3. Discover scenarios
      const files = await globby('packages/api/dogfood/scenarios/s*/scenario.ts');
      files.sort();
      // 4. Run each
      const results = [];
      for (const f of files) {
        const mod = await import(`../../../${f}`);
        const result = await mod.default({ baseUrl, fetch });
        results.push(result);
      }
      // 5. Detect regressions
      const reg = await detectRegressions(results);
      // 6. Verdict
      const verdict = computeVerdict(results, reg);
      // 7. Write evidence
      await writeEvidence({ verdict, results, reg, slice: process.env.SLICE_SLUG ?? 'unscoped' });
      // 8. Emit verdict JSON
      console.log('=== DOGFOOD-RUN VERDICT ===');
      console.log(JSON.stringify({ verdict, score_cap: bandCap(verdict), hard_caps_triggered: [], scenarios_run: results.length, regression_count: reg.regressions.length }));
      console.log('=== END VERDICT ===');
    } finally {
      server.close();
    }
  }
  main().then(() => process.exit(0)); // WARN-only — always exit 0
  ```
- **Verdict computation**: `DOGFOOD_PASS` if all results.outcome === 'pass' AND zero regressions; `DOGFOOD_REGRESSION` if any regressed; `DOGFOOD_PASS_WITH_CAVEATS` if any results.outcome === 'partial'; `DOGFOOD_BLOCKED` per precondition checks.
- **Always exit 0** — WARN-only policy means the script never signals failure to the shell. Verdict is in stdout JSON.

#### Tasks
1. Write `_helpers/evidence.ts` (smallest first; pure function).
2. Write `_helpers/regression.ts` (depends on evidence file format).
3. Write `runner.ts` (main orchestrator).
4. Write `runner.test.ts` with stub scenario.
5. Run via `pnpm --filter @usetheo/rag-api test` to confirm runner.test.ts passes.

#### TDD
```
RED:     evidence.test.ts — test writeEvidence() creates file at expected path with frontmatter
RED:     regression.test.ts — test detectRegressions returns empty on first run (no baseline)
RED:     runner.test.ts — boot runner with single stub scenario, assert verdict JSON on stdout = DOGFOOD_PASS
GREEN:   Implement evidence.ts, regression.ts, runner.ts
REFACTOR: Extract verdict computation to its own helper
VERIFY:  pnpm --filter @usetheo/rag-api test  (runs both vitest configs that pick up these test files)
```

#### Acceptance Criteria
- [ ] `runner.ts` exists; ≤ 200 LoC
- [ ] `_helpers/evidence.ts` ≤ 100 LoC
- [ ] `_helpers/regression.ts` ≤ 100 LoC
- [ ] All test files green
- [ ] Runner ALWAYS exits 0 (verify: `node packages/api/dogfood/runner.ts; echo $?` → 0 even on stub failure)
- [ ] Verdict JSON emitted between markers `=== DOGFOOD-RUN VERDICT ===` / `=== END VERDICT ===`
- [ ] No new runtime deps imported (only `globby` from devDeps + `@hono/node-server` from existing deps)

#### DoD
- [ ] T3.1 acceptance criteria checked
- [ ] Pass: lint (`pnpm --filter @usetheo/rag-api lint`)
- [ ] Pass: typecheck (`pnpm --filter @usetheo/rag-api typecheck`)
- [ ] Pass: size — each new file ≤ 500 LoC

---

### T3.2 — Create scenario `s001-collection-crud`

#### Objective
First evolutive scenario exercising the only currently-shipped endpoint (`POST /v1/collections`), replacing the role currently played by `scripts/smoke.sh`.

#### Evidence
- `packages/api/scripts/smoke.sh:42-57` defines the existing smoke assertions (POST 201 + body contains `id:col_`).
- `packages/api/tests/contract/collections.contract.test.ts:5-65` defines the contract assertions (4 sub-cases).

#### Files to edit
```
packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts — (NEW) async default export
packages/api/dogfood/scenarios/s001-collection-crud/expected.md — (NEW) what-good-looks-like for human review
```

#### Deep file dependency analysis
- `scenario.ts` default export signature: `async ({baseUrl, fetch}): Promise<ScenarioResult>` where `ScenarioResult = {id: string, outcome: 'pass'|'partial'|'fail', sub_cases: number, passed: number, failed: number, duration_ms: number, errors: string[]}`.
- Uses real `fetch(baseUrl + '/v1/collections', {method: 'POST', ...})`.
- Reuses `@usetheo/rag/contract/collection` Zod schemas for response validation (zero duplication).
- The companion `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` file is informational only — never parsed.

#### Deep Dives
- **Sub-cases to exercise** (mirror smoke.sh + contract test):
  1. POST `{}` → 201 + body matches `Collection` schema + `id` starts with `col_`
  2. POST `{name: 'dogfood-s001'}` → 201 + name echoed
  3. Two consecutive POST → different ids
  4. POST with no body → 201 (Hono parses empty as `{}`)
- **Timing**: capture start/end via `performance.now()` for `duration_ms`.
- **OpenAI not exercised** in s001 (collections endpoint doesn't trigger ingest). Future s002+ will.

#### Tasks
1. Write `scenario.ts` with 4 sub-cases.
2. Write the companion `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` describing what success looks like for human reviewer.

#### TDD
```
RED:     N/A — scenario.ts IS the test; runner.test.ts (T3.1) already exercises the discovery + execution wiring with a stub. Real scenario validated in Final Phase Integration Validation.
VERIFY:  In Final Phase: pnpm --filter @usetheo/rag-api dogfood-run (with Postgres up + OPENAI_API_KEY) → verdict DOGFOOD_PASS + evidence file written + s001 sub_cases=4, passed=4
```

#### Acceptance Criteria
- [ ] `scenario.ts` exists with default async export
- [ ] 4 sub-cases mirror smoke.sh + collections.contract.test.ts assertions
- [ ] Uses real `fetch()` (no `app.request()`)
- [ ] Uses `@usetheo/rag/contract/collection` Zod schemas
- [ ] `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` describes what-good-looks-like
- [ ] Files ≤ 500 LoC

#### DoD
- [ ] T3.2 acceptance criteria checked
- [ ] Pass: lint, typecheck on scenario.ts

---

### T3.3 — Add `pnpm dogfood-run` script in `packages/api/package.json`

#### Objective
Single-command invocation: `pnpm --filter @usetheo/rag-api dogfood-run`.

#### Evidence
Existing scripts at `packages/api/package.json:11-17` show the format. `--filter` consumption by `df_invoke.py` (T2.2).

#### Files to edit
```
packages/api/package.json — add scripts.dogfood-run
```

#### Deep file dependency analysis
- Consumed by `df_invoke.py` (subprocess) and by humans (manual run).
- Must load `.env` automatically (per D2 — `node --env-file`).

#### Deep Dives
- **Exact script**: `"dogfood-run": "node --env-file=../../.env --import tsx ./dogfood/runner.ts"`.
  - `--env-file=../../.env` resolves from `packages/api/` → repo root `.env`.
  - `--import tsx` (Node 20.6+) registers tsx loader for TS execution.
- **No `--no-write-evidence` here** — that's a runner arg; pnpm passes `$@` forward.

#### Tasks
1. Edit `packages/api/package.json:11-17` to add `dogfood-run` script.

#### TDD
```
RED:     test_pnpm_script_dogfood_run_present() — read package.json; assert scripts['dogfood-run'] exists; assert contains '--env-file' + 'runner.ts'
GREEN:   Add the script
VERIFY:  jq '.scripts["dogfood-run"]' packages/api/package.json
```

#### Acceptance Criteria
- [ ] `scripts["dogfood-run"]` exists
- [ ] Loads `.env` via Node native flag (no dotenv)
- [ ] Resolves runner path correctly

#### DoD
- [ ] T3.3 acceptance criteria checked

---

## Phase 4: Validation gate integration

**Objective:** Wire dogfood-run into `run_validation.py` so it runs after halt-loop and before code-quality on EVERY `/implement`.

### T4.1 — Insert `check_dogfood_run()` in `run_validation.py` before `check_code_quality()`

#### Objective
Add the new check function + invocation in the validation chain.

#### Evidence
`run_validation.py:234-296` is the canonical pattern (`check_code_quality`). T2.2 ships `df_invoke.py` with the same interface.

#### Files to edit
```
.claude/skills/implement/scripts/run_validation.py — add check_dogfood_run() function + invoke it in main() BEFORE check_code_quality()
```

#### Deep file dependency analysis
- `run_validation.py:main()` calls each check in order; results aggregate to JSON.
- `check_dogfood_run()` must be BEFORE `check_code_quality()` so evidence is written even when CQ fails (per blueprint Subsection 4.2 rationale).
- WARN policy (D6): function returns status `WARN` for ALL non-PASS verdicts; never `FAIL`.

#### Deep Dives
- **Function signature** (mirror check_code_quality):
  ```python
  def check_dogfood_run(project_root: Path, plan_slug: str, *, skip: bool = False) -> dict[str, Any]:
      if skip:
          return {"name": "dogfood_run", "status": "SKIP", "reason": "--no-dogfood-run flag set"}
      df_invoke_dir = Path(__file__).resolve().parent.parent.parent / "dogfood-run" / "scripts"
      try:
          sys.path.insert(0, str(df_invoke_dir))
          import df_invoke
      except ImportError:
          return {"name": "dogfood_run", "status": "SKIP", "reason": "df_invoke helper not importable"}
      summary = df_invoke.invoke(plan_slug, project_root)
      if summary is None:
          return {"name": "dogfood_run", "status": "SKIP", "reason": "/dogfood-run script unavailable"}
      verdict = summary.get("verdict", "UNKNOWN")
      # D6 — WARN-only: NEVER return status FAIL regardless of verdict
      status = "PASS" if verdict == "DOGFOOD_PASS" else "WARN"
      return {
          "name": "dogfood_run",
          "status": status,
          "verdict": verdict,
          "scenarios_run": summary.get("scenarios_run", 0),
          "regression_count": summary.get("regression_count", 0),
          "hard_caps_triggered": summary.get("hard_caps_triggered", []),
      }
  ```
- **main() insertion point**: between `check_wiring()` and `check_code_quality()`. Aggregate any WARN into the same report.

#### Tasks
1. Add `check_dogfood_run()` function (~30 lines).
2. Insert call in `main()` before `check_code_quality()`.
3. Update aggregator JSON shape to include `dogfood_run` block.

#### TDD
```
RED:     test_check_dogfood_run_returns_skip_when_flag_set() — call with skip=True; assert status SKIP
RED:     test_check_dogfood_run_translates_pass_correctly() — stub df_invoke.invoke returning DOGFOOD_PASS; assert status PASS
RED:     test_check_dogfood_run_translates_regression_as_warn_not_fail() — stub returning DOGFOOD_REGRESSION; assert status == "WARN" (CRITICAL — D6 invariant)
RED:     test_check_dogfood_run_translates_blocked_as_warn() — stub returning DOGFOOD_BLOCKED; assert status == "WARN"
GREEN:   Implement check_dogfood_run
REFACTOR: Extract verdict→status mapping
VERIFY:  pytest .claude/skills/implement/tests/test_df_gate.py -v (T4.3 creates this)
```

#### Acceptance Criteria
- [ ] `check_dogfood_run()` exists
- [ ] WARN-only invariant enforced (no code path returns status `FAIL`)
- [ ] Inserted BEFORE `check_code_quality()` in `main()`
- [ ] Returns `SKIP` gracefully when skill or env unavailable
- [ ] File ≤ 500 LoC after edit

#### DoD
- [ ] T4.1 acceptance criteria checked
- [ ] All check_dogfood_run tests in T4.3 pass

---

### T4.2 — Add `--no-dogfood-run` CLI flag to `run_validation.py`

#### Objective
Provide an escape hatch mirror to `--no-code-quality`.

#### Files to edit
```
.claude/skills/implement/scripts/run_validation.py — argparse: add --no-dogfood-run
```

#### Deep Dives
- Mirror `run_validation.py:304-308` (`--no-code-quality`) exact ergonomics.
- Pass `skip=args.no_dogfood_run` to `check_dogfood_run()`.

#### Tasks
1. Add argparse `add_argument("--no-dogfood-run", action="store_true", ...)`.
2. Forward to function call.

#### TDD
```
RED:     test_no_dogfood_run_flag_skips_check() — invoke run_validation.py with --no-dogfood-run; assert dogfood_run check.status == SKIP
GREEN:   Add the flag
VERIFY:  python3 .claude/skills/implement/scripts/run_validation.py --help | grep -q 'no-dogfood-run'
```

#### Acceptance Criteria
- [ ] `--no-dogfood-run` flag present in `--help` output
- [ ] When set, dogfood_run check.status == "SKIP"
- [ ] Documented in module docstring

#### DoD
- [ ] T4.2 acceptance criteria checked

---

### T4.3 — Create `test_df_gate.py` mirror of `test_cq_gate.py`

#### Objective
Integration test for the gate behavior end-to-end.

#### Files to edit
```
.claude/skills/implement/tests/test_df_gate.py — (NEW) mirrors test_cq_gate.py shape with dogfood-run-specific assertions
```

#### Deep Dives
- Mirror `test_cq_gate.py:1-60` (already exists per blueprint Subsection 4.2 evidence).
- Key invariant tested: WARN-only (no code path returns FAIL even on DOGFOOD_REGRESSION).

#### Tasks
1. Read `test_cq_gate.py` for shape.
2. Write `test_df_gate.py` with 4 tests (mirror shape but adapted to dogfood-run verdicts).

#### TDD
```
RED:     4 tests as designed in T4.1's TDD block
GREEN:   N/A — tests written ARE the verification
VERIFY:  pytest .claude/skills/implement/tests/test_df_gate.py -v → 4 passed
```

#### Acceptance Criteria
- [ ] 4 tests covering: SKIP flag, PASS verdict, REGRESSION-as-WARN, BLOCKED-as-WARN
- [ ] All passing

#### DoD
- [ ] T4.3 acceptance criteria checked

---

## Phase 5: Dogfood manifest setup

**Objective:** Seed `knowledge-base/dogfood/manifest.md` so the existing `/dogfood` judge has an anchor to check against once evidence accumulates. Parallel-safe with Phase 3/4.

### T5.1 — Create `knowledge-base/dogfood/manifest.md`

#### Objective
Declare the anchor scenario per `dogfood-golden-rule.md § 1`.

#### Files to edit
```
.claude/knowledge-base/dogfood/manifest.md — (NEW) anchor declaration
```

#### Deep Dives
- **Anchor slug**: `rag-api-rest-e2e`
- **Description**: "Run `pnpm --filter @usetheo/rag-api dogfood-run` against real Postgres + real OpenAI. Initial scenario: s001-collection-crud. Evolutive: each new R4.1.x slice adds packages/api/dogfood/scenarios/sN-{slug}/."
- **Status**: `planned` initially (per `dogfood-golden-rule.md § 2`). Bumped to `wired` after T3.1+T3.2 ship. Bumped to `running` once the team uses it for ≥ 3 slices.

#### Tasks
1. Read `.claude/rules/dogfood-golden-rule.md § 1` and § 2 for shape.
2. Write the manifest file at `.claude/knowledge-base/dogfood/manifest.md` with anchor declaration.

#### TDD
```
RED:     test_manifest_has_anchor_slug() — grep manifest.md for "rag-api-rest-e2e"
RED:     test_manifest_has_status_field() — grep for "Status:" + (planned|wired|running)
GREEN:   Write manifest.md
VERIFY:  test -f .claude/knowledge-base/dogfood/manifest.md && grep -q "rag-api-rest-e2e" .claude/knowledge-base/dogfood/manifest.md
```

#### Acceptance Criteria
- [ ] Manifest exists
- [ ] Anchor slug declared
- [ ] Status starts `planned`

#### DoD
- [ ] T5.1 acceptance criteria checked

---

### T5.2 — Seed `knowledge-base/dogfood/evidence/.gitkeep`

#### Objective
Ensure directory exists in git history (otherwise first evidence write fails on cold clone).

#### Files to edit
```
.claude/knowledge-base/dogfood/evidence/.gitkeep — (NEW) empty file to track directory
```

#### Tasks
1. `touch .claude/knowledge-base/dogfood/evidence/.gitkeep`.

#### Acceptance Criteria
- [ ] File exists
- [ ] `git status` shows the file as new

#### DoD
- [ ] T5.2 acceptance criteria checked

---

## Coverage Matrix

| # | Blueprint Recommendation | Task(s) | Resolution |
|---|---|---|---|
| R1 | Create skill + helper + runner | T2.1, T2.2, T3.1 | Skill (T2.1), df_invoke helper (T2.2), runner.ts (T3.1) |
| R2 | check_dogfood_run() in run_validation.py | T4.1, T4.2, T4.3 | Function (T4.1), flag (T4.2), tests (T4.3) |
| R3 | Scenario s001-collection-crud | T3.2 | `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` + companion `packages/api/dogfood/scenarios/s001-collection-crud/expected.md` |
| R4 | Engines bump + globby + CHANGELOG | T1.1, T1.2 | package.json edit (T1.1), CHANGELOG (T1.2) |
| R5 | cycle-rule-schema.md row + addendum | T0.3 | Atomic edit |
| R6 | New cycle rule + golden rule under `.claude/rules/` | T0.1, T0.2 | Two new rule files |
| R7 | ADR 0002 materialization | T0.4 | New ADR file |
| R8 | OPENAI_API_KEY as GHA secret | — | DEFERRED to `r4-api-ci-workspaces` slice per blueprint |

**Coverage: 7/8 recommendations covered (87.5%); R8 explicitly deferred via cross-slice link.** R8 deferral is documented in blueprint Recommendation #8 ("MEDIUM, cross-slice; not blocking") and in `packages/api/ROADMAP.md` § Cross-cutting `r4-api-ci-workspaces`. This deferral is intentional and does NOT violate Coverage Matrix completeness — the recommendation is mapped to a SEPARATE slice that will materialize when CI workspaces ship.

## Accepted Risks

**OVERRIDE: user proceeded against low-confidence (25/100) recommendation** — design já alinhado em sessão de planning; blueprint SHIPPABLE 95.0/100 confirma viabilidade. The `assess_confidence.py` score was deterministic and reflected the absence of repo footprint for "dogfood-run" (new skill, no prior ADRs / completed plans / patterns skills). The Phase D discovery executed with `--force-override` confirmed the design is sound; this plan is the contractual realization.

Additional accepted risks specific to this plan:

1. **OpenAI cost per `/implement` cycle** — each `/implement` now triggers dogfood-run with real OpenAI calls. Initial scenario s001-collection-crud does NOT call OpenAI (collections endpoint doesn't ingest), so cost is $0 for v1. Future scenarios (s002 documents, s003 retrievals) WILL incur cost. Mitigation deferred until scenarios that exercise embedder/LLM ship — handled per blueprint Subsection 4.1 "openai_cost_usd" frontmatter field for ledger tracking.

2. **OPENAI_API_KEY in CI** — not blocking until R8 ships. Until then, CI runs with `--no-dogfood-run` per T4.2.

3. **Engines bump warns on Node 20.0-20.5 installs** — non-blocking warning per pnpm semantics. Documented in CHANGELOG (T1.2). No remediation needed beyond the entry.

4. **First-run baseline absence** — first ever dogfood-run has no prior evidence to compare against. `regression.ts` (T3.1) returns `{baseline: null, regressions: []}` — first run is always non-regressive by definition.

5. **Skill discovery requires session reload** — after the SKILL.md (T2.1) is committed, the user must `/reload-plugins` or restart the session for `/dogfood-run` to be invocable. Documented in T2.1 acceptance criteria.

## Global Definition of Done

- [ ] All 5 phases (P0-P5) completed
- [ ] All tests passing — `pnpm test` (lib + api) green AND `pytest .claude/skills/dogfood-run/tests/ .claude/skills/implement/tests/` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag-api typecheck` exit 0
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint` exit 0
- [ ] File-size budget respected — all changed files ≤ 500 LoC (per `architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]` (T1.2 for engines bump + new entry under § Added for `/dogfood-run` skill itself, added at end of Phase 4)
- [ ] Backward compatibility preserved — no existing public API of `@usetheo/rag` or `@usetheo/rag-api` modified; only additions
- [ ] **Plan-specific criteria:**
  - [ ] `pnpm --filter @usetheo/rag-api dogfood-run` (with Postgres up + `OPENAI_API_KEY` in `.env`) exits 0 AND emits `DOGFOOD_PASS` verdict
  - [ ] Evidence file written at `.claude/knowledge-base/dogfood/evidence/{date}-{slice}/run.json` with scenario s001 outcome=pass, sub_cases=4, passed=4
  - [ ] `python3 .claude/skills/implement/scripts/run_validation.py {slug}` shows `dogfood_run` check in JSON output with status PASS
  - [ ] `python3 .claude/skills/implement/scripts/run_validation.py {slug} --no-dogfood-run` shows `dogfood_run` check status SKIP
- [ ] **Runtime-metric proof** — `evidence/{date}-{slice}/run.json` exists with `scenarios[].passed >= 1` after integration validation (this IS the runtime metric proving wiring fires)
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND PR merged, move `.claude/knowledge-base/plans/dogfood-run-skill-plan.md` to `.claude/knowledge-base/plans/completed/dogfood-run-skill-plan.md`

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER P0-P5 complete. The plan is NOT done until this chain passes.

**Objective:** Validate the full chain: server boots, scenario runs against real Postgres + real OpenAI (or `DOGFOOD_BLOCKED` if env absent), evidence file written, check_dogfood_run() picks up the result in run_validation.py.

### Execution

```bash
# 1. Preconditions
docker compose up -d pgvector
psql "$THEORAG_PG_URI" -c "CREATE EXTENSION IF NOT EXISTS vector"
pnpm install
pnpm --filter @usetheo/rag run db:push

# 2. Lib + api test suites
pnpm test

# 3. Typecheck + lint
pnpm --filter @usetheo/rag-api typecheck
pnpm --filter @usetheo/rag-api lint

# 4. Python tests for new skill helpers
pytest .claude/skills/dogfood-run/tests/ .claude/skills/implement/tests/ -v

# 5. The actual dogfood-run end-to-end
pnpm --filter @usetheo/rag-api dogfood-run

# 6. Validate evidence file written
ls .claude/knowledge-base/dogfood/evidence/  # → at least one directory with run.json + .md

# 7. Validate run_validation.py picks up dogfood-run
python3 .claude/skills/implement/scripts/run_validation.py dogfood-run-skill --no-write-report
# Expected JSON output includes: "dogfood_run": {"status": "PASS", "verdict": "DOGFOOD_PASS", ...}
```

### Acceptance Criteria

- [ ] All test suites green (vitest lib + vitest api + pytest skills)
- [ ] Coverage ≥ 90% on changed files (vitest coverage report)
- [ ] Zero type errors
- [ ] Zero lint warnings
- [ ] Runtime-metric proof — `evidence/{date}-{slice}/run.json` exists with `outcome: pass` for s001-collection-crud
- [ ] `run_validation.py` JSON shows `dogfood_run.verdict: DOGFOOD_PASS`
- [ ] If `OPENAI_API_KEY` is absent at validation time, verdict is `DOGFOOD_BLOCKED` (NOT FAIL) and check status is `WARN`, run_validation.py overall still exits 0

### If Validation Fails

1. Identify failure: scenario assertion? server boot? evidence write? run_validation translation?
2. Fix plan-caused failures only (pre-existing test failures logged separately).
3. Re-run validation chain.
4. Pre-existing issues documented in PR description, NOT blocking.

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): `run_validation.py` aggregator does NOT count `WARN` status — subverts D6 WARN-only invariant silently
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.1
- **Family:** State / Boundary
- **Scenario:** Plan D6 mandates `check_dogfood_run()` returns status `"WARN"` for `DOGFOOD_REGRESSION`/`DOGFOOD_BLOCKED`/`DOGFOOD_PASS_WITH_CAVEATS`. Validated at `.claude/skills/implement/scripts/run_validation.py:322-324`: `fails = [c for c in checks if c.get("status") == "FAIL"]`. WARN is NEITHER `FAIL` NOR `PASS`. Summary at lines 332-337 only counts PASS/FAIL/SKIP/N/A. Consequence: status `WARN` is silently dropped from the summary count — the operator reading the JSON report sees `total: N` but `pass+fail+skip+n_a < N`. A `DOGFOOD_REGRESSION` is invisible in summary numbers.
- **Impact:** D6 WARN-only invariant becomes "WARN means hidden". Regressions don't fail the build (correct per design) BUT also don't appear in the count humans scan first. Defeats the entire purpose of dogfood-run being a visible signal.
- **Suggested fix:** In T4.1 Deep Dives, add a sub-step: "Update `run_validation.py:332-337` summary block to include `"warn": sum(1 for c in checks if c.get("status") == "WARN")`. Update markdown report at lines 348-352 to render WARN count too. This affects ALL existing WARN-returning checks (check_code_quality with PASS_WITH_CAVEATS/FAIL_SOFT), so the fix is a pre-existing-bug correction, not just dogfood-run scoped."

### EC-2 (auto-absorbed): globby path in T3.1 example is workspace-root relative, breaks when `pnpm --filter` sets cwd to `packages/api/`
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1
- **Family:** Boundary / Format
- **Scenario:** Plan T3.1 Deep Dives example code: `await globby('packages/api/dogfood/scenarios/s*/scenario.ts')`. When the runner is invoked via `pnpm --filter @usetheo/rag-api dogfood-run` (T3.3 script), pnpm sets cwd to the filtered package directory (`packages/api/`). Result: globby resolves `packages/api/packages/api/dogfood/scenarios/...` (relative to wrong root) → zero matches → `DOGFOOD_BLOCKED` with no scenarios, even when scenarios exist.
- **Impact:** Runner appears to run successfully but finds zero scenarios on every invocation. Tests in runner.test.ts may pass because they stub the import, masking the bug.
- **Suggested fix:** In T3.1 Deep Dives, change the example to: `await globby('dogfood/scenarios/s*/scenario.ts', { cwd: dirname(fileURLToPath(import.meta.url)) })` so the path is resolved relative to runner.ts itself (always `packages/api/dogfood/runner.ts`), regardless of invoker cwd. Add a runner.test.ts assertion that the discovery finds the seeded s001 scenario.

### EC-3 (auto-absorbed): regression.ts "compares against last evidence" — no criterion defined for "last"
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1 (specifically `_helpers/regression.ts`)
- **Family:** State
- **Scenario:** Plan T3.1 Deep Dives say `regression.ts` "compares current vs last evidence file by mtime" in the dependency analysis, but the Deep Dives code example does NOT specify the selection criterion. Three plausible interpretations: (a) mtime (filesystem timestamp — clock skew sensitive); (b) lexicographic on the directory name (`{date}-{slice}` prefix — date prefix gives natural sort but ties across same date); (c) by `slice` tag from frontmatter (compare same slice's prior run only). Plan picks none.
- **Impact:** Implementer guesses. If guess differs across operators, regression detection diverges. Worse: comparing s002-document-ingest against s001-collection-crud baseline produces nonsense "regression" because they're different scenarios.
- **Suggested fix:** In T3.1 Deep Dives, append: "regression.ts criterion: select the most recent evidence directory under `knowledge-base/dogfood/evidence/` whose `run.json` has frontmatter `slice_invoked_from` matching the current `SLICE_SLUG` env var. Sort by directory name descending (lexicographic; directory name format `{YYYY-MM-DD-HHMMSS}-{slice}` makes lexicographic = chronological). If no prior run for this slice exists, return `{baseline: null, regressions: []}` (first run is non-regressive by definition). Cross-scenario comparison is FORBIDDEN — same slice or no baseline."

### EC-4 (auto-absorbed): Vitest config `tests/contract/**/*.contract.test.ts` does NOT pick up `packages/api/dogfood/*.test.ts`
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1
- **Family:** Format / Boundary
- **Scenario:** Validated: `packages/api/vitest.contract.config.ts` (full content read) has `include: ['tests/contract/**/*.contract.test.ts']`. T3.1 creates `packages/api/dogfood/runner.test.ts`, `packages/api/dogfood/_helpers/evidence.test.ts`, `packages/api/dogfood/_helpers/regression.test.ts`. None of these match the include pattern. `pnpm --filter @usetheo/rag-api test` will NOT run them. The DoD checklist for T3.1 ("All test files green via `pnpm --filter @usetheo/rag-api test`") gives false-positive PASS because vitest's `passWithNoTests: true` makes the zero-runs case exit 0.
- **Impact:** TDD discipline silently broken. Tests written under T3.1 exist but never execute. CI green-lights code that has untested orchestration.
- **Suggested fix:** In T3.1 Files to edit, add a 5th file: `packages/api/vitest.dogfood.config.ts` (NEW) with `include: ['dogfood/**/*.test.ts']`. Update T3.3 to also add script `"test:dogfood": "vitest run --config vitest.dogfood.config.ts"`. Update T3.1 DoD VERIFY to run both configs: `pnpm --filter @usetheo/rag-api test && pnpm --filter @usetheo/rag-api test:dogfood`. Rationale: keeping the dogfood test suite in its own config aligns with the lib's pattern of 3 configs (contract/integration/e2e per `packages/rag/vitest.*.config.ts`).

### EC-5 (auto-absorbed): runner.ts in T3.1 does NOT accept argv; SKILL.md frontmatter promises `[--no-write-evidence]` flag; pnpm script does NOT forward args
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T3.1, T2.1, T3.3
- **Family:** Input / Boundary
- **Scenario:** T2.1 frontmatter argument-hint: `"[plan-slug] [--no-write-evidence]"`. T3.1 runner.ts Deep Dives example ignores `process.argv` entirely. T3.3 pnpm script: `node --env-file=../../.env --import tsx ./dogfood/runner.ts` (no `$@` or `--` forwarding). Result: the documented `--no-write-evidence` flag does NOTHING. df_invoke.py (T2.2) signature accepts `write_evidence: bool` but has no path to actually propagate it to the runner.
- **Impact:** Contract violation — SKILL.md publishes a flag that silently no-ops. Operator who passes `--no-write-evidence` to suppress disk writes in CI gets disk writes anyway. Three artifacts (SKILL.md, runner.ts, pnpm script) are mutually inconsistent.
- **Suggested fix:** Pick ONE mechanism in T3.1 Deep Dives + propagate to T2.1 frontmatter + T3.3 script. Recommend: runner.ts reads `process.env.DOGFOOD_WRITE_EVIDENCE` (default `"1"`; runner skips write if `"0"`). Then T3.3 script becomes invariant; df_invoke.py sets the env var via `subprocess.run(env={...})`; SKILL.md frontmatter docs the env var, not a CLI flag. Single decision, propagates cleanly. (Alternative: pass `--no-write-evidence` via `pnpm run dogfood-run -- --no-write-evidence` and runner reads `process.argv` — also fine, but adds CLI parsing complexity.)

