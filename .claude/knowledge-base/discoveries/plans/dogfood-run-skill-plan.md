# Discovery Plan: `/dogfood-run` skill — REST E2E executor for `@usetheo/rag-api`

> **Version 1.1** — Plan the investigation needed to produce the technical blueprint of `/dogfood-run`: a Skill that executes REAL end-to-end scenarios against `@usetheo/rag-api` (HTTP real → Hono server real → `@usetheo/rag` lib real → Postgres+pgvector real → OpenAI real), wired post-`IMPLEMENTATION_COMPLETE` of `/implement` as a WARN-but-continue gate, with an evolutive scenario catalog that grows one folder per slice. Discovery sources are internal project artifacts only — see ADR D1.

**Slug:** `dogfood-run-skill`
**Owner:** paulohenriquevn
**Created:** 2026-06-05
**Time budget:** 60min total (per-question 5-10min; see ADR D2)

## Revision history

- **v1.1 (2026-06-05)** — Absorbed 3 MUST FIX from `.claude/knowledge-base/reviews/dogfood-run-skill-edge-cases-2026-06-05.md`: rewrote Q5 (EC-1 — removed false premise of auto-discovery patterns em code-quality SKILL.md), reformulated Q7 as 7a+7b (EC-2 — `scripts/run_validation.py` does not exist, must discover canonical invocation point first), added ADR D5 explicit handling for ADR 0002 ghost reference (EC-3). Added halt-loop checkpoint for text-shape questions (EC-4 SHOULD TEST). EC-5/EC-6/EC-7 remain documented in the review.
- **v1.0 (2026-06-05)** — Initial plan with 8 questions across 4 corners; 4 ADRs (D1-D4).

## Context

Triggered by the user request "Precisasamos de uma skill dogfood para fazer o teste REAL sem mocks como um usuario real deve utilizar e testar a nossa api. ELA DEVE SER EVOLUTIVA ENTAO A CADA ENTREGA ELA RODA E VALIDA". This skill is a NEW addition to the `plan` cycle ecosystem, distinct from the existing `/dogfood` (which is a judge of evidence files, not an executor).

Evidence motivating it NOW:

- `packages/api/` is in active development (R4.1 per `CLAUDE.md` § Roadmap → Fase 4); slices accumulating with only single-shot smoke (`packages/api/scripts/smoke.sh`) — no evolutive regression suite.
- `.claude/skills/dogfood/SKILL.md` (the judge) already EXPECTS evidence files at `knowledge-base/dogfood/evidence/` with specific frontmatter (per `.claude/rules/dogfood-golden-rule.md` § 5) — currently no producer of those files exists.
- The `wiring triad` mandated by `.claude/rules/cycle-implement.md` requires "runtime metric" per task; the closest substitute today is the smoke script, which is single-call only.
- 4 design decisions already locked in the planning session above this discovery (name `/dogfood-run`, scope REST-only via HTTP real, providers 100% OpenAI real via `.env`, gatilho post-`IMPLEMENTATION_COMPLETE` WARN-but-continue).

Project rules consulted: `.claude/rules/cycle-discover.md`, `.claude/rules/cycle-rule-schema.md`, `.claude/rules/cycle-code-quality.md` (arquetipo direto), `.claude/rules/dogfood-golden-rule.md` (formato evidence files), `.claude/rules/testing.md` (pirâmide → onde E2E real cabe), `.claude/rules/architecture.md` (DIP nas fronteiras — provider injection).

## Objective

Produce a blueprint that decides: **(a)** how `/dogfood-run` invokes the Hono server (sub-process `tsx src/server.ts` vs in-process `@hono/node-server` with managed port); **(b)** what dependencies are introduced (minimal — preferentially zero new runtime deps beyond what `packages/api/package.json` already has); **(c)** the canonical scenario folder layout (`packages/api/dogfood/scenarios/sN-{slug}/`) plus the runner orchestrator; **(d)** the evidence-file YAML frontmatter that is bidirectionally compatible with `/dogfood` judge consumption; **(e)** the exact integration point in `.claude/hooks/stop-validation.sh` or `scripts/run_validation.py` (whichever is canonical) for the WARN-but-continue gate; **(f)** the verdict-token registration in `.claude/rules/cycle-rule-schema.md` § Canonical verdict vocabularies.

Measurable success criteria for the blueprint:

- [ ] All 8 research questions answered with citations to real internal project files (file:line precision)
- [ ] Cross-cutting comparison: `/dogfood-run` vs existing `/dogfood` vs `/code-quality` (positioning + non-overlap matrix)
- [ ] Recommendations section provides one concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/dogfood-run-skill-blueprint.md`

## In-Scope / Out-of-Scope

### In-Scope (internal project subdirectories)

| Source | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/skills/` | `dogfood/`, `code-quality/`, `implement/`, `review/` | Modelos diretos: dogfood = judge consumer; code-quality = arquetipo de gate skill post-IMPLEMENTATION_COMPLETE; implement = quem dispara; review = consumidor downstream do verdict |
| `.claude/rules/` | `dogfood-golden-rule.md`, `cycle-code-quality.md`, `cycle-implement.md`, `cycle-review.md`, `cycle-rule-schema.md`, `code-quality-golden-rule.md`, `testing.md`, `architecture.md` | Source-of-truth para formato evidence + verdict tokens + cycle wiring |
| `.claude/hooks/` | `stop-validation.sh` | Integração runtime do gate (já comitada para excluir `.claude/`) |
| `scripts/` (project root) | `run_validation.py`, `attest-plan.sh` (if exist) | Onde `/implement` invoca code-quality — modelo para invocação dogfood-run |
| `packages/api/` | `package.json`, `vitest.contract.config.ts`, `src/server.ts`, `src/server/`, `scripts/smoke.sh`, `tests/contract/collections.contract.test.ts` | Código existente + smoke atual + estrutura de tests + entrypoint do servidor |
| `packages/rag/` | `vitest.integration.config.ts`, `tests/integration/_helpers/` | Modelo de teste vitest integration contra Postgres real |
| Repo root | `docker-compose.yaml`, `CLAUDE.md`, `CHANGELOG.md`, `.gitignore` | Postgres real disponível + roadmap + changelog discipline + `.env` gitignored ✓ |

### Out-of-Scope (explicit)

| Source | Why excluded |
|---|---|
| `.claude/knowledge-base/references/` | Empty / not present in the repo. No external reference projects cloned locally — see ADR D1. |
| `../theo-memory` (sibling) | NOT present in filesystem (`test -d ../theo-memory` → no), despite being referenced in `CLAUDE.md` as "stack mãe". Out of reach for this discovery. |
| Web sources (any URL) | `.claude/rules/discover-web-allowlist.txt` is empty (only comments). WebFetch is therefore disabled by policy. |
| `node_modules/`, `dist/`, `build/`, `__pycache__/`, `.venv/` | Build artifacts (per project hygiene). |
| `.env` file contents | Gitignored secret store. We confirmed it exists and is gitignored — contents are never read by this discovery. |
| `packages/rag/src/` deep internals | Not relevant to API-surface dogfood-run; the lib is consumed via REST only. |
| `packages/api/src/server/store/` internal in-memory impl details | Will be replaced by Postgres in R4.1.2 anyway; dogfood-run is REST-surface only. |

## ADRs

Decisions about HOW to investigate. Each cross-referenceable from Research Questions.

### D1 — Investigation source strategy (no external references)

**Decision:** All investigation is conducted against **internal project artifacts** under `.claude/`, `packages/`, `scripts/`, and the repo root. ZERO citations to `.claude/knowledge-base/references/{...}` will appear in this plan or in the resulting blueprint.

**Rationale:** Three independent evidence points: (1) `ls .claude/knowledge-base/references/` returns nothing — directory is absent. (2) The sibling project `../theo-memory` (cited in `CLAUDE.md` as "stack mãe") is NOT present in the local filesystem (`test -d ../theo-memory` returned `no`). (3) `.claude/rules/discover-web-allowlist.txt` has zero active entries — WebFetch is disabled by policy. The project nonetheless has internal artifacts directly analogous to what the blueprint must decide: `.claude/skills/code-quality/SKILL.md` is the arquetipo of a "gate skill invoked post-IMPLEMENTATION_COMPLETE" (same position in the cycle chain); `.claude/skills/dogfood/SKILL.md` is the downstream judge that will consume our evidence files; `.claude/rules/dogfood-golden-rule.md` § 5 already defines the evidence file YAML frontmatter contract. Internal coverage is sufficient for all 4 corners.

**Alternatives considered:** (a) clone `../theo-memory` as a local reference — adds latency and is out of scope for a skill design that targets THIS repo's API; (b) populate `discover-web-allowlist.txt` to enable WebFetch — separate policy decision, not appropriate to mix into this cycle; (c) ADR-defer one or more coverage corners — unnecessary because internal coverage suffices, and ADR-deferral would weaken the resulting blueprint.

**Consequences:** Blueprint will cite internal files by `file:line`. The `discover-blueprint-golden-rule.md` § 1 hard cap on `fabricated_citation` is structurally avoided (no `knowledge-base/references/{...}` paths cited → no resolution failures possible). The `/discover-improve` loop will have less material to enrich the blueprint with (no external libraries to compare against) — this is a known limitation, not a defect.

### D2 — Time budget + stop conditions

**Decision:** 60 minutes total. Per-question soft budget 5-10 minutes. Halt-loop in `/discover-execute` MAY conclude earlier if Coverage Matrix is fully populated and Acceptance Criteria are met.

**Rationale:** Investigation is in internal files only (no external projects to clone or parse). Files involved are small markdown + shell + TypeScript. Most patterns are already partially known from the prior planning conversation in this session (which is itself NOT a citable source — see Anti-pattern #4).

**Stop condition — per question (mandatory):** If Fase A (or, for text-shape questions, the equivalent initial Grep) returns empty matches after 3 retries with different query variants (e.g., pattern → broader pattern → alternate path), mark the question BLOCKED with reason `"Fase A exhausted — no hotspots found"` and continue to the next.

**Stop condition — per project (mandatory, adapted):** Only one "project" exists (the current repo). Apply the 60-minute total budget as the project-level guard. When total budget exhausted, remaining questions BLOCKED with reason `"budget exhausted"`.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3 — Honestidade Extrema). Honest BLOCKED with reason is mandatory.

**Consequences:** The blueprint may surface 1-2 BLOCKED questions if internal artifacts turn out to be thinner than expected in any corner; this is expected and acceptable.

### D3 — Fase A skip for text-shape questions

**Decision:** Questions whose targets are markdown, shell, config, JSON, or YAML (SKILL.md files, rules files, package.json, vitest.config, docker-compose.yaml, hook scripts) SKIP Fase A (ast-grep) and use Grep + Read directly. Only questions whose targets are TypeScript source code (Q3 for `packages/api/src/server.ts` + Q2 for `packages/api/tests/contract/collections.contract.test.ts`) use ast-grep Fase A.

**Rationale:** `ast-grep` operates on language ASTs. Markdown / shell / YAML are not parseable as ASTs by ast-grep in this project's setup. Grep regex + direct Read is more efficient and equally precise for these formats.

**Consequences:** Only Q3 and Q2 carry a meaningful ast-grep step. Q1, Q4, Q5, Q6, Q7, Q8 are pure Read+Grep. This is explicit per question in the table below.

### D4 — How "evolutive" is operationalized

**Decision:** The investigation explicitly maps how the scenario catalog (`packages/api/dogfood/scenarios/sN-{slug}/`) will grow per slice, and how the runner discovers new scenarios without manual registration. This is investigated as part of Q5 (tools) rather than as a separate question, to respect the question budget.

**Rationale:** "Evolutive" is the user's primary requirement; if the design doesn't make adding sN trivial, the skill fails its raison d'être. But operationally it's a tools/conventions question, not a separate corner.

**Consequences:** Q5's "expected answer shape" includes the auto-discovery convention.

### D5 — ADR 0002 `cq-gate-in-validate` is a ghost reference (v1.1, absorbed from EC-3)

**Decision:** The blueprint produced by `/discover-execute` MUST NOT cite "ADR 0002 — `cq-gate-in-validate`" as if it were an authoritative source. The validated reality is: the ADR slug is referenced in `.claude/rules/cycle-code-quality.md` and `.claude/rules/cycle-implement.md` but **no file exists** matching `.claude/knowledge-base/adrs/0002-*.md` or any pattern with `cq-gate-in-validate` (validated via `find . -type f -iname "*cq-gate*"` returning zero ADR files; `.claude/knowledge-base/adrs/` directory was just created empty in this session).

**Rationale:** Citing the ADR as authoritative would propagate fabrication. Plan-confidence M3 v0.1 verifies intra-plan ADR references via `Path.exists()` and would flag the citation — but more importantly, it would give downstream readers false confidence that a locked decision exists when it doesn't. Honestidade Extrema (Unbreakable Rule 3) requires surfacing the gap, not papering over it.

**Alternatives considered:** (a) materialize the ADR file before `/discover-execute` — out of scope for THIS discovery (would be a separate slice "materialize-pending-adrs"); (b) silently fix the rule files to remove the reference — destructive and surface-cure only; (c) blueprint surfaces the gap and proposes resolution as part of `/dogfood-run`'s own cycle-plan — chosen, lowest blast-radius.

**Consequences:** Q7 will produce a blueprint section that includes the line: "ADR 0002 cq-gate-in-validate is referenced by `cycle-code-quality.md:{line}` and `cycle-implement.md:{line}` but is not materialized at `.claude/knowledge-base/adrs/`. The `/dogfood-run` cycle-plan SHOULD include a task to either (a) materialize the missing ADR or (b) supersede it with a new ADR drafted alongside this skill." This gap is then properly addressed by `/to-plan` in the next phase, not silently absorbed.

## Research Questions

| # | Question | Corner | Source path(s) | Fase A (ast-grep map) | Fase B (deep — Read) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does `@usetheo/rag` configure vitest to run integration tests against a real Postgres+pgvector container, including helpers that wait for the DB to be ready? | tests | `packages/rag/vitest.integration.config.ts`, `packages/rag/tests/integration/_helpers/`, `docker-compose.yaml` | SKIP (D3 — text-shape: TS config + helper files small enough for direct Read) | Read each file end-to-end; capture: env var convention (`THEORAG_PG_URI`), pool init pattern, wait-for-pg helper signature, teardown convention | Bullet list: env-var → pool helper → wait-for-pg helper → test isolation pattern, with `packages/rag/...:line` per row |
| Q2 | How is `packages/api/tests/contract/collections.contract.test.ts` structured — does it invoke the Hono app in-process (`app.request()`) or via real HTTP, and which pattern is preferable for dogfood-run? | tests | `packages/api/tests/contract/collections.contract.test.ts`, `packages/api/vitest.contract.config.ts`, `packages/api/src/server.ts` | `ast-grep run --pattern 'app.request($$$)' --lang typescript packages/api/` AND `ast-grep run --pattern 'fetch($$$)' --lang typescript packages/api/` to enumerate both styles | Read the test file end-to-end; compare with what dogfood-run REQUIRES (real HTTP listener on a port, since the user said "como usuário real"). Capture: does Hono expose `app.request()` for in-process, what's `@hono/node-server` boot signature for real HTTP | Decision matrix: in-process vs real-HTTP — pros, cons, citation, recommendation |
| Q3 | What dependencies does `packages/api` already have that we can reuse, and what minimal additions (if any) does dogfood-run need for: (a) loading `.env`, (b) writing YAML frontmatter, (c) HTTP client? | deps | `packages/api/package.json`, `packages/rag/package.json`, `packages/api/src/server.ts` | `ast-grep run --pattern 'import $$$ from "@hono/node-server"' --lang typescript packages/api/` to confirm server-boot lib already present | Read `package.json` fully (deps + devDeps + scripts); identify reuse vs additions; cross-check Node 20.6+ native `--env-file` flag vs `dotenv` | Table: capability → already-have OR add-new OR use-native-Node, with version + rationale |
| Q4 | How does `packages/api/scripts/smoke.sh` currently orchestrate (server boot, request, teardown, exit code propagation)? What patterns to KEEP, what to EVOLVE? | tools | `packages/api/scripts/smoke.sh`, `packages/api/package.json` (scripts.smoke) | SKIP (D3 — text-shape: shell script) | Read the script end-to-end; map each operation to the dogfood-run equivalent; identify gaps (no evidence file write, no multi-scenario, no cleanup-on-failure) | Side-by-side: smoke.sh operation → dogfood-run replacement → migration note |
| Q5 | How does `docker-compose.yaml` define pgvector + start sequence, and what is the recommended Node-native pattern for auto-discovering scenarios in `packages/api/dogfood/scenarios/s*/` without a manual manifest? | tools | `docker-compose.yaml`, `packages/rag/tests/integration/_helpers/` (modelo de helper TS para wait-for-pg), Node.js docs on `node:fs/promises.glob` (stable Node 22+) AND fallback `globby` package | SKIP (D3 — text-shape: YAML + TS helper) | Read compose file end-to-end; read the helper to capture wait-for-pg signature; document the glob pattern choice: prefer native `fs.glob` when Node ≥22 (CHECK engines), fall back to `globby` otherwise. v1.1: removed the false premise that code-quality SKILL.md contains auto-discovery patterns (validated: `grep glob/discover/scan` in that file returns only 3 unrelated hits) | Document: compose-up sequence + scenario-discovery convention (glob `packages/api/dogfood/scenarios/s*/scenario.ts`, lexicographic ordering on `sNNN` prefix) + which Node-native vs npm option is chosen based on the project's engines field |
| Q6 | What's the exact YAML frontmatter contract that `/dogfood` (judge) reads from evidence files (per `.claude/rules/dogfood-golden-rule.md` § 5), and what additional structured fields should dogfood-run write to be useful (latency, cost, status, regression-vs-last-run)? | techniques | `.claude/rules/dogfood-golden-rule.md`, `.claude/skills/dogfood/SKILL.md` | SKIP (D3 — text-shape: markdown) | Read § 5 of the golden rule + the SKILL.md to identify required vs optional fields; design extensions that don't break the judge | Frontmatter schema (YAML) with `required:` and `dogfood-run-extensions:` sections, with line citations to the golden rule |
| Q7 | (a) Where canonically does the post-`IMPLEMENTATION_COMPLETE` invocation of `/code-quality` actually happen in this repo today? (b) Given that answer, where should `/dogfood-run` be invoked so it runs AFTER halt-loop and BEFORE/alongside `/code-quality` as WARN-only sibling? v1.1: replaces v1.0's Q7 which assumed `scripts/run_validation.py` exists (validated: file does NOT exist; only `scripts/dogfood-*.sh` legacy cadence shells are present — no a-priori path is cravado). | techniques | (Q7a candidates) `.claude/skills/implement/SKILL.md`, `.claude/hooks/stop-validation.sh`, `.claude/rules/cycle-implement.md`, `.claude/rules/cycle-code-quality.md`, `scripts/` (directory listing — verify any `*validation*` / `*validate*`); (Q7b inputs) output of Q7a + `.claude/rules/cycle-implement.md` § Hard gates post-halt-loop + `.claude/rules/cycle-code-quality.md` § Pre-conditions | SKIP (D3 — text-shape: markdown + shell) | **Step a:** Read each candidate end-to-end; grep for invocations of `/code-quality`, `code-quality`, `cq_invoke`; identify the canonical line where the gate fires. Surface honestly if integration is "documented but not yet wired in code". **Step b:** Once Q7a locates the canonical point, propose dogfood-run invocation that runs BEFORE code-quality (WARN-only never blocks downstream). If Q7a finds no canonical wiring, propose materializing it as part of this slice. | (a) Table: candidate path → invocation found Y/N → file:line → confidence + 1-sentence verdict "canonical invocation lives at {path:line}" OR "no canonical invocation exists yet". (b) Sequence diagram (text): halt-loop → IMPLEMENTATION_COMPLETE → [canonical gate from Q7a] → [dogfood-run WARN-only HERE] → /code-quality (HARD gate) → handoff, with file:line per transition. |
| Q8 | How does `.claude/rules/cycle-rule-schema.md` document new verdict-token vocabularies, and what's the minimal change to register `DOGFOOD_PASS` / `DOGFOOD_PASS_WITH_CAVEATS` / `DOGFOOD_REGRESSION` / `DOGFOOD_BLOCKED`? | techniques | `.claude/rules/cycle-rule-schema.md` (§ Canonical verdict vocabularies) | SKIP (D3 — text-shape: markdown) | Read the § Canonical verdict vocabularies table fully; identify the exact row format; draft the new row for `cycle-dogfood-run` mirroring the cycle-code-quality row | Concrete diff snippet (markdown table row) ready to paste into cycle-rule-schema.md, plus a 1-paragraph "Why each vocabulary differs" addendum explaining why dogfood-run NEEDS DOGFOOD_REGRESSION (concept absent from sibling cycles) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered (2/3 max) |
| Dependencies | Q3 | Covered (1/3, satisfies min 1) |
| Tools | Q4, Q5 | Covered (2/3 max) |
| Techniques | Q6, Q7, Q8 | Covered (3/3 max) |

**Coverage: 4/4 corners covered (100%)**

Question budget: 8 total questions (within 5-10 range). Per-corner respected: min 1, max 3. ✓

## Halt-loop Checkpoints

For `/discover-execute`:

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every cited internal path (`.claude/...`, `packages/...`, `scripts/...`, `docker-compose.yaml`) exists per `Path.exists()` | Mark Qx BLOCKED with reason "internal path not found", continue |
| Per-question Fase A budget | For Q2 and Q3 (the only Fase A questions per D3): Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| Per-question Read sanity (v1.1 — EC-5) | For Q1, Q4, Q5, Q6, Q7, Q8 (the 6 text-shape questions that skip Fase A per D3): after the first Read pass, capture ≥ 1 `file:line` citation usable in the blueprint | If first Read returns no usable citation, re-Read with adjusted offset/limit (1 retry max) before marking Qx BLOCKED |
| After answering Qx | Blueprint section under Qx has at least one citation with `file:line` precision | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total citations across the blueprint ≥ 8 (≥ 1 per question on average) | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | 60-min total budget not exhausted | When exhausted, mark remaining Qx BLOCKED with reason "budget exhausted"; advance to blueprint synthesis with whatever is done |
| Before promising complete | All 4 coverage corners have populated sections in the blueprint AND at least 1 ADR drafted | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners (tests, deps, tools, techniques) have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real internal path (verifiable via `Path.exists()`)
- [ ] At least 1 ADR section in the blueprint synthesizes decisions taken (recommended: 3-5 ADRs covering: invocation point, scenario discovery, evidence file format, verdict registration, dependency minimalism)
- [ ] Time budget respected (60min total)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/dogfood-run-skill-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations (structurally impossible per ADR D1 — no `knowledge-base/references/` paths cited)
- [ ] Coverage Matrix 100% covered (4/4 corners, 8/8 questions mapped)
- [ ] ADRs in the blueprint reference at least one project rule: `.claude/rules/architecture.md` (DIP), `.claude/rules/testing.md` (E2E pyramid placement), `.claude/rules/cycle-rule-schema.md` (verdict tokens), or `.claude/rules/dogfood-golden-rule.md` (evidence files)

## Anti-patterns to avoid in `/discover-execute`

1. **Citing this planning conversation as a source.** This discovery plan exists exactly because conversation context isn't a citable artifact for downstream consumers. Cite files.
2. **Skipping a corner because "we already discussed it".** The blueprint exists for readers who weren't in the planning conversation.
3. **Inventing OpenAI / `dotenv` / `testcontainers` behavior from memory.** If a dependency behavior matters to a decision, cite the package's README in `node_modules/<pkg>/README.md` or the official docs (and add to web allowlist if needed) — never reason from memory.
4. **Claiming "ADR 0002 says X" without locating the ADR file.** If the ADR file doesn't exist on disk, the citation is fabricated regardless of how confidently the prose asserts it. Q7 explicitly checks for it; if missing, the answer surfaces that gap honestly.
