# Blueprint: `/dogfood-run` — REST E2E executor for `@usetheo/rag-api`

> **Version 1.0** — Synthesizes the investigation of internal project artifacts (skills `dogfood` + `code-quality` + `implement`, rules `cycle-rule-schema` + `dogfood-golden-rule` + `cycle-code-quality` + `cycle-implement`, hook `stop-validation.sh`, packages `rag` + `api`, root `docker-compose.yaml` and `.env`) to decide how a new Skill `/dogfood-run` should: (a) execute REAL end-to-end scenarios against `@usetheo/rag-api` via real HTTP → real Hono server → real `@usetheo/rag` lib → real Postgres+pgvector → real OpenAI; (b) be wired into the pipeline AFTER `IMPLEMENTATION_COMPLETE` and BEFORE `/code-quality`, as a WARN-but-continue gate; (c) grow an evolutive scenario catalog one folder per slice; (d) write evidence files that the existing `/dogfood` judge already consumes. Discovery executed in main-context (NOT ralph-loop) per ADR D6 below — investigation was bounded and fit one session.

**Slug:** `dogfood-run-skill`
**Source plan:** `.claude/knowledge-base/discoveries/plans/dogfood-run-skill-plan.md` (v1.1, SHIPPABLE 96.1/100)
**Owner:** paulohenriquevn
**Generated:** 2026-06-05 via `/discover-execute` (main-context mode)
**Confidence verdict:** TBD (set by `/discover-confidence`)

## Context

Inherited from the discovery plan: `packages/api/` is in active R4.1 development with only the single-shot `packages/api/scripts/smoke.sh` (`packages/api/scripts/smoke.sh:1-63`) as gate. The existing `/dogfood` skill (`.claude/skills/dogfood/SKILL.md:1-30`) expects evidence files at `knowledge-base/dogfood/evidence/` per the contract in `.claude/rules/dogfood-golden-rule.md:55-68` — currently no producer writes those. The `wiring triad` of `.claude/rules/cycle-implement.md:36-44` mandates runtime metric per task; the closest substitute today is `smoke.sh`, which exercises ONE endpoint and dies. The user request mandates: REAL execution, no mocks, evolutive (a-cada-entrega-roda-e-valida), WARN-but-continue policy.

## Objective

Decide the canonical shape of `/dogfood-run` so `/to-plan` can produce an implementation plan with zero ambiguity left: invocation point, scenario folder layout, dependency posture, evidence-file format, verdict-token registration, runner orchestration.

---

## Coverage Corner 1 — Integration Tests

### Subsection 1.1 — How `@usetheo/rag` configures vitest against real Postgres+pgvector (Q1)

The lib already operates exactly what `/dogfood-run` needs to mirror, scaled down:

**Vitest config (`packages/rag/vitest.integration.config.ts:11-22`):**

```ts
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globals: false,
    fileParallelism: false,   // shared DB; parallel TRUNCATE races
    coverage: { enabled: false },
  },
});
```

Key choices the dogfood-run runner SHOULD inherit: `testTimeout: 30_000` and `hookTimeout: 30_000` (E2E with real LLM needs > default 5s); `fileParallelism: false` because the dogfood scenarios will share one Postgres + one OpenAI rate-limit budget.

**Env gating + skip-when-unavailable (`packages/rag/tests/integration/_helpers/env.ts:1-19`):**

```ts
const hasDb = typeof process !== 'undefined' && Boolean(process.env?.['THEORAG_PG_URI']);
export const describeIntegration = describe.skipIf(!hasDb);

export function requireDbUrl(): string {
  const url = process.env['THEORAG_PG_URI'];
  if (!url) {
    throw new Error('THEORAG_PG_URI is not set. Start docker-compose pgvector...');
  }
  return url;
}
```

Pattern to mirror: dogfood-run reads `OPENAI_API_KEY` (per session decision) the same way — `describe.skipIf(!hasKey)` emits `DOGFOOD_BLOCKED` rather than failing when env is absent (consistent with user's "está no .env" decision).

**Pool + isolation helpers (`packages/rag/tests/integration/_helpers/db.ts:1-86`):**

- `getPool()` (`db.ts:11-29`) — lazy-init `pg.Pool`; first call validates pgvector extension is present (`SELECT extversion FROM pg_extension WHERE extname='vector'`). Fail-fast with remediation hint if missing.
- `truncateAll()` (`db.ts:34-39`) — `TRUNCATE TABLE webhook_deliveries, webhook_endpoints, embeddings, chunks, documents, collections RESTART IDENTITY CASCADE` — cascade-aware order matters.
- `setupCleanDb({beforeEach, afterAll})` (`db.ts:74-86`) — convenience hook composer; `beforeEach: truncateAll` + `afterAll: closePool`.

Pattern dogfood-run inherits: SAME pool + SAME `setupCleanDb` between scenarios. Each scenario runs in a clean DB. No cross-scenario state.

### Subsection 1.2 — In-process vs real-HTTP for the test boundary (Q2)

The existing contract test (`packages/api/tests/contract/collections.contract.test.ts:1-65`) uses **in-process** invocation via Hono's native `app.request()`:

```ts
const app = createApp();
const res = await app.request('/v1/collections', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({}),
});
expect(res.status).toBe(201);
```

This is the contract-test idiom: zero network, zero port management, deterministic, fast (~ms per case).

**Decision matrix for dogfood-run:**

| Style | Pros | Cons | Fit for dogfood-run |
|---|---|---|---|
| In-process `app.request()` | Fast, zero port, no cleanup, deterministic | Bypasses HTTP layer (headers like `host`, content-type negotiation, CORS, body parsing edge cases); does NOT prove "the actual server starts and serves" | Wrong fit — the user said "como usuário real". A user does NOT invoke `app.request()`. |
| Real HTTP via `@hono/node-server` (already deps in `packages/api/package.json:19`) + `fetch` (Node native ≥ 18) | Proves the full stack including listen+bind+TCP+HTTP/1.1 parsing; matches `smoke.sh` (`scripts/smoke.sh:17-26`) approach exactly | Needs port allocation + cleanup + startup wait — but `smoke.sh` already solves this with PID trap + healthz polling | Correct fit. Pattern already proven in `smoke.sh`. |

**Recommendation:** real HTTP, mirroring `smoke.sh` startup pattern (`smoke.sh:17` — `pnpm start &` + PID capture + `trap cleanup EXIT`), but improved per ADR D3 below (port 0 for parallel-safe; capture actual port from the `serve()` callback at `packages/api/src/server.ts:13-15`).

---

## Coverage Corner 2 — Dependencies

### Subsection 2.1 — Minimal additions for `/dogfood-run` (Q3)

`packages/api/package.json:18-31` already provides what dogfood-run needs:

| Capability | Already in deps | Action |
|---|---|---|
| HTTP server boot | `@hono/node-server ^1.13.0` (line 19) + `hono ^4.6.0` (line 23) | Reuse `serve()` from `packages/api/src/server.ts:13` |
| HTTP client (scenario → server) | Node ≥ 18 has native `fetch` — zero deps | Use `fetch()` directly; no `axios`/`node-fetch` |
| Schema validation of responses | `zod ^3.25.0` (line 24) + lib contract schemas via `@usetheo/rag/contract/*` | Reuse `@usetheo/rag/contract` schemas as assertion source |
| ID format check | `@paralleldrive/cuid2 ^2.3.1` (line 21) is in deps but only for generation; just regex `/^col_/` etc. for assertion (already done in `smoke.sh:53`) | No new dep |
| Scenario runner orchestration | `tsx ^4.19.0` (devDep line 28) executes TS directly | Reuse |
| Evidence-file write (YAML frontmatter + body) | None present | Construct manually as string template; NO yaml lib needed (frontmatter is 5 fixed fields per `dogfood-golden-rule.md:55-65`) |
| Load `.env` | None present (decision pending — see ADR D2 below) | EITHER bump `engines.node` from `>=20.0.0` to `>=20.6.0` and use `node --env-file=.env` natively, OR add `dotenv` (one lightweight runtime dep). Recommendation in ADR D2. |

**Zero new runtime deps under the recommended path.** One devDep change (engines bump) OR one runtime dep (`dotenv` ^16.x). Either way the package stays small.

---

## Coverage Corner 3 — Tools

### Subsection 3.1 — Current `smoke.sh` shape; what to keep, what to evolve (Q4)

`packages/api/scripts/smoke.sh:11-63` orchestrates as follows:

| Step | Current behavior | Keep/Evolve for dogfood-run |
|---|---|---|
| `set -uo pipefail` (line 11) | Strict mode | KEEP — apply to dogfood-run's bash entrypoint too |
| `PORT="${PORT:-8787}"` (line 13) | Fixed default port | EVOLVE — use port 0 (kernel-assigned) and capture from server.listen callback; eliminates collision risk for parallel runs |
| `pnpm --silent start &` (line 17) + `SERVER_PID=$!` (line 18) | Background server + PID capture | KEEP exact pattern — proven works |
| `trap cleanup EXIT` (line 26) | Reliable teardown on any exit path | KEEP — critical for OpenAI session that may hang |
| `for _ in $(seq 1 50)` polling `/v1/healthz` (lines 28-33) | 50 × 200ms = 10s startup budget | KEEP polling pattern; consider extending to 30s budget for cold container start |
| `curl ... -w "%{http_code}"` (line 42) | HTTP status capture + body to tempfile | EVOLVE — replace with `fetch()` from TypeScript so scenarios stay typed and reuse `@usetheo/rag/contract/*` schemas instead of `grep`-on-JSON |
| `grep -q '"id":"col_'` (line 53) | Body assertion via grep | EVOLVE — Zod parse of response body against `Collection` schema (typed; catches structural drift smoke.sh would miss) |
| `exit 0` / `exit 1` (lines 39, 47, 51, 56, 63) | Process exit codes | EVOLVE — runner aggregates per-scenario verdict into single JSON+MD evidence file (per ADR D4); exits 0 always (WARN-only policy) but writes verdict |

Net: dogfood-run **reuses the orchestration topology** of `smoke.sh` (background server + PID trap + healthz poll) but **replaces the test body** with a typed, multi-scenario TS runner.

### Subsection 3.2 — `docker-compose.yaml` + scenario auto-discovery (Q5)

**docker-compose (`docker-compose.yaml:14-32`):** single `pgvector` service on `ankane/pgvector:v0.5.1`, `POSTGRES_PORT` override, healthcheck via `pg_isready -U ${POSTGRES_USER:-therag}`. `npm run compose:up` / `npm run compose:down` per comments at `docker-compose.yaml:7-8`.

dogfood-run does NOT manage compose itself — relies on the operator having run `compose:up` first (or CI service container). If pgvector is unreachable, the runner emits `DOGFOOD_BLOCKED` with reason `"pgvector unreachable at $THEORAG_PG_URI"`, same shape as `db.ts:19-25` already does.

**Scenario auto-discovery:** per ADR D1 in the plan v1.1 (no auto-discovery patterns in `code-quality/SKILL.md` validated — only 3 unrelated `grep glob/discover/scan` hits), the runner uses **Node-native glob**:

| Node version | Mechanism |
|---|---|
| Node ≥ 22 | `fs.glob()` (stable) — zero deps |
| Node 20.6 – 21.x | `globby` (^14.x) — devDep only |

The engines field at `packages/api/package.json:9` (`"node": ">=20.0.0"`) makes Node 22 not guaranteed. Recommendation: ship with `globby` devDep for compatibility; revisit when engines bump to `>=22`.

**Layout convention:**

```
packages/api/dogfood/
├── runner.ts                          # boots server, iterates scenarios, writes evidence
└── scenarios/
    ├── s001-collection-crud/
    │   ├── scenario.ts                # exported default async (server, ctx) => result
    │   └── expected.md                # human-readable "what good looks like"
    ├── s002-document-ingest-ready/
    │   ├── scenario.ts
    │   └── expected.md
    └── ...                            # each slice adds a folder, lexicographic order
```

Glob pattern: `packages/api/dogfood/scenarios/s*/scenario.ts`. Runner imports each match and invokes `default(server, ctx)` in lexicographic order. New slice = new folder, zero registration touchpoint. **Evolutive by construction.**

---

## Coverage Corner 4 — Techniques

### Subsection 4.1 — Evidence-file frontmatter contract (Q6)

Per `.claude/rules/dogfood-golden-rule.md:55-68`, every file under `knowledge-base/dogfood/evidence/` MUST have YAML frontmatter with these 5 required fields (missing any → file ignored by hard cap #3):

```yaml
---
scenario: <slug>        # matches the anchor slug or a declared sibling
date: YYYY-MM-DD        # local date of the dogfood run
operator: <name>        # who ran it
outcome: pass | partial | fail
summary: <one line>
---
```

**dogfood-run extensions (added below the required fields without breaking the judge):**

```yaml
---
# required (per dogfood-golden-rule § 5)
scenario: s001-collection-crud
date: 2026-06-05
operator: dogfood-run
outcome: pass
summary: All 4 cenários passed; collection CRUD verified via real HTTP

# dogfood-run extensions (judge ignores unknown keys per its frontmatter parser)
dogfood_run_version: 0.1.0
slice_invoked_from: r4-api-collections-baseline
duration_ms: 2317
openai_tokens_in: 0
openai_tokens_out: 0
openai_cost_usd: 0.00
scenarios:
  - id: s001-collection-crud
    sub_cases: 4
    passed: 4
    failed: 0
    duration_ms: 2317
regression_vs_last_run:
  baseline_evidence: 2026-06-04-1442-r4-api-scaffold/run.json
  new_failures: 0
  recovered: 0
---
```

The judge's checker (`dogfood-golden-rule.md` § 3 hard cap #3) only verifies `scenario:` matches the anchor slug. Extensions are append-only metadata; they enrich the audit trail without altering the judge's contract.

`operator: dogfood-run` is intentional — the operator field is the **identity of the producer**, and a single-operator log is itself a soft-cap (§ 4 in the golden rule). dogfood-run being the operator on most evidence is **expected** in the steady state; human-operated dogfood runs are the exception that the soft-cap flags healthily.

### Subsection 4.2 — Where exactly `/code-quality` is invoked today, and where `/dogfood-run` plugs in (Q7)

**v1.1 revision absorbed:** the v1.0 plan assumed `scripts/run_validation.py` at project root. **Validated wrong** — file is at `.claude/skills/implement/scripts/run_validation.py` (existing). Q7a investigation locates two complementary invocations:

**Programmatic gate (hard) — `.claude/skills/implement/scripts/run_validation.py:234-296`:**

```python
def check_code_quality(project_root, plan_slug, *, skip=False):
    """Invoke /code-quality and translate its verdict into a validation check.
    Per ADR 0002 (cq-gate-in-validate):
      - PASS              → PASS
      - PASS_WITH_CAVEATS → WARN (not blocking)
      - FAIL_SOFT         → WARN (not blocking)
      - FAIL_HARD         → FAIL (blocks IMPLEMENTATION_COMPLETE)
      - INVALID           → FAIL
    """
    if skip:
        return {...status: SKIP, reason: "--no-code-quality flag set"}
    cq_invoke_dir = Path(__file__).resolve().parent.parent.parent / "code-quality" / "scripts"
    sys.path.insert(0, str(cq_invoke_dir))
    import cq_invoke
    summary = cq_invoke.invoke(plan_slug, project_root)
    ...
```

The helper `.claude/skills/code-quality/scripts/cq_invoke.py:28-31` is the shared subprocess wrapper that both `run_validation.py` and any sibling caller use. Pattern: a `*_invoke.py` helper per gate.

**Interactive narrative (informational) — `.claude/skills/implement/SKILL.md:208-225`:**

> After `run_validation.py` returns PASS or PARTIAL, invoke `/code-quality {slug}` via the Skill tool. [...] | `PASS_WITH_CAVEATS` | Proceed to Step 6; surface caveats in the implementation summary. |

Step 5.5 re-invokes `/code-quality` from main-context so the Claude session consumes the audit's narrative for the user-facing summary. The HARD gate already happened in Step 5; 5.5 is for human-readability.

**ADR 0002 `cq-gate-in-validate` materialization status (ADR D5 from plan v1.1):**

Validated facts:
- ADR slug referenced in `.claude/rules/cycle-implement.md:50` and `.claude/rules/cycle-code-quality.md:20`
- IMPLEMENTATION exists: `run_validation.py:234-296` (`check_code_quality`) + `.claude/skills/implement/tests/test_cq_gate.py:1` (docstring: `"""T2.2 — /code-quality gate inside run_validation.py (ADR 0002)."""`)
- **ADR markdown file NOT materialized** in `.claude/knowledge-base/adrs/` (directory created empty in this session; `find . -type f -iname "*cq-gate*"` returns zero `.md` files)

Honest gap: the *contract* (ADR) lacks a materialized document despite the *implementation* shipping. Surfaced here per ADR D5; resolution proposal lives in `/to-plan` next phase (either materialize ADR 0002 as part of this slice OR draft a sibling ADR for `dogfood-run` that documents the same pattern).

**Q7b — where dogfood-run plugs in:**

Sequence (file:line for each transition):

```
/implement halt-loop (ralph)
    │  loop drives TDD per task
    ▼
emit <promise>IMPLEMENTATION_COMPLETE</promise>
    │  (cycle-implement.md:21 — halt-loop terminal state)
    ▼
SKILL.md Step 5: python3 skills/implement/scripts/run_validation.py {slug}
    │  (implement/SKILL.md:194)
    ▼
run_validation.py runs (in order):
    ├─ check_npm_test                              (run_validation.py:81)
    ├─ check_npm_typecheck                         (run_validation.py:97)
    ├─ check_npm_lint                              (similar pattern)
    ├─ check_wiring                                (aggregates per-symbol)
    ├─ check_dogfood_run    ← NEW INSERT POINT     (mirror of check_code_quality)
    └─ check_code_quality                          (run_validation.py:234)
    │
    ▼ (writes implement-validate report MD; exit code 0/1/2)
    │
SKILL.md Step 5.5: Skill(/code-quality {slug})    (implement/SKILL.md:213 — narrative)
SKILL.md Step 6:   handoff suggestion: /code-quality → /review → /release
```

The NEW `check_dogfood_run()` function is a sibling of `check_code_quality()` with identical shape:

- Signature: `check_dogfood_run(project_root, plan_slug, *, skip=False)`
- Skip flag: `--no-dogfood-run` (same CLI ergonomics as `--no-code-quality` at `run_validation.py:304-308`)
- Status translation: ALWAYS `WARN` on any non-PASS verdict (per WARN-but-continue policy decided in session) — never `FAIL`
- Helper: a new `df_invoke.py` at `.claude/skills/dogfood-run/scripts/df_invoke.py` mirroring `cq_invoke.py` shape
- Inserted BEFORE `check_code_quality` so dogfood-run output is part of the same JSON report consumed by `/code-quality` (which can choose to consider regressions as informational)

Why BEFORE: code-quality is the HARD gate; if dogfood-run regression happens, the operator sees it in the report alongside the FAIL_HARD or PASS — context-rich diagnosis. If dogfood-run came AFTER and code-quality already FAILed (`run_validation.py:280-281`), the function exits non-zero and dogfood-run never runs. Ordering dogfood-run first guarantees evidence file gets written even when CQ fails.

### Subsection 4.3 — Verdict-token registration in `cycle-rule-schema.md` (Q8)

Per `.claude/rules/cycle-rule-schema.md:40-65`, the schema's "Canonical verdict vocabularies" table is the single point of truth for adding a new cycle's verdict tokens. The existing `dogfood` row (`cycle-rule-schema.md:54`) reads:

```
| `dogfood` (utility) | `EVIDENCE_SUFFICIENT` | `EVIDENCE_WITH_CAVEATS` | — | `EVIDENCE_INSUFFICIENT` |
```

The new row for `cycle-dogfood-run` (paste-ready):

```
| `cycle-dogfood-run` (utility, WARN-only) | `DOGFOOD_PASS` | `DOGFOOD_PASS_WITH_CAVEATS` | `DOGFOOD_REGRESSION` | `DOGFOOD_BLOCKED` |
```

**"Why each vocabulary differs" addendum (paste-ready):**

> **dogfood-run** mirrors the structural shape of cycle-code-quality (PASS / WITH_CAVEATS / FAIL) but introduces `DOGFOOD_REGRESSION` as the "recoverable" lane because regression IS the central concept the cycle exists to detect — a sibling cycle without baseline comparison (e.g., code-quality) has no equivalent. `DOGFOOD_BLOCKED` occupies the "structural" lane reserved elsewhere for `INVALID`: the cycle blocks not because of a contract violation but because a pre-condition is absent (no `OPENAI_API_KEY` in `.env`, Postgres unreachable, OpenAI 429 sustained beyond retry budget). Per the WARN-but-continue policy decided in design, no verdict — not even `DOGFOOD_REGRESSION` — blocks downstream `/code-quality` or `/review`; regressions surface as WARN findings consumed by `/review`'s domain agents.

Schema § "When this rule may change" (line 67) requires nothing more than the table-row addition + the addendum paragraph for a new cycle vocabulary. This is the minimal change.

---

## Cross-cutting Comparison

| Dimension | `/dogfood-run` (proposed) | `/dogfood` (existing judge) | `/code-quality` (existing gate) |
|---|---|---|---|
| Role in pipeline | Executor of REAL scenarios | Judge of recorded evidence | Detector of dead code / fabrication / wiring gaps |
| When invoked | Step 5 of `/implement` validation (inserted before check_code_quality) | Before v1.0 / production-ready claims (`.claude/skills/dogfood/SKILL.md:5`) | Step 5 of `/implement` (existing) + Step 5.5 narrative |
| Gate behavior | WARN-only — never blocks downstream | Blocks production-ready claim if evidence insufficient | HARD gate — `FAIL_HARD`/`INVALID` blocks `/code-quality`'s parent validation |
| Provider posture | 100% REAL (OpenAI from `.env`) | Reads files only | Reads files only (read-only by design) |
| Output | Evidence file + per-scenario JSON | Verdict on accumulated evidence | Audit report + verdict on findings |
| Evidence file relationship | Producer | Consumer | N/A |
| Verdict tokens | `DOGFOOD_PASS`/`_WITH_CAVEATS`/`_REGRESSION`/`_BLOCKED` | `EVIDENCE_SUFFICIENT`/`_WITH_CAVEATS`/`_INSUFFICIENT` | `PASS`/`PASS_WITH_CAVEATS`/`FAIL_SOFT`/`FAIL_HARD`/`INVALID` |

The three skills together form a chain of evidence: **dogfood-run** produces, **dogfood** judges, **code-quality** independently audits the codebase. No overlap; complementary.

---

## ADRs

### D1 — Real HTTP via `@hono/node-server`, NOT in-process `app.request()`

**Decision:** dogfood-run boots a real HTTP server (sub-process or in-process listen) and exercises endpoints via Node-native `fetch()`. It does NOT use Hono's `app.request()` despite that being the contract-test idiom at `packages/api/tests/contract/collections.contract.test.ts:9`.

**Rationale:** The user explicit decision in session ("como usuário real") rules out the in-process shortcut. Real HTTP is the only path that proves bind+listen+TCP+HTTP/1.1 work end-to-end; contract tests already cover the in-process layer.

**Alternatives considered:** (a) `app.request()` — fast but bypasses the network stack; (b) supertest — adds a deps for what `fetch` already does natively; (c) HTTP/2 listener — over-engineered for v1.

**Consequences:** dogfood-run needs port management (mitigated by ADR D3) and startup readiness polling (mitigated by reuse of `smoke.sh:28-33` pattern). Latency per scenario rises from ~1ms (in-process) to ~10-50ms — acceptable given real OpenAI is the actual bottleneck.

### D2 — Bump `engines.node` to `>=20.6.0`; use `node --env-file=.env` natively (no `dotenv` dep)

**Decision:** Update `packages/api/package.json:9` from `"node": ">=20.0.0"` to `"node": ">=20.6.0"` so dogfood-run can load `.env` via `node --env-file=.env path/to/runner.ts` natively (stable since Node 20.6.0, May 2023). NO new runtime dep.

**Rationale:** The existing 20.0-20.5 window covers Node releases > 2 years old, all superseded by 20.18+ LTS in the field. Bumping aligns with practical reality and avoids dragging in `dotenv` as a runtime dependency just for `/dogfood-run`.

**Alternatives considered:** (a) add `dotenv ^16.x` as a runtime dep — works without engines bump but adds a transitive surface for a 5-line wrapper; (b) `process.env` from shell `export` — works in CI but not in interactive dev; (c) write a 10-line `.env` parser ourselves — violates Unbreakable Rule 9 (don't reinvent).

**Consequences:** Anyone on Node < 20.6 sees an `engines` warning on `pnpm install`. Mitigation: CHANGELOG entry under `[Unreleased] § Changed` documenting the minimum bump. Plan task: update `packages/api/package.json:9` + add CHANGELOG entry, both atomic.

### D3 — Port 0 (kernel-assigned) with port captured from `serve()` callback

**Decision:** dogfood-run starts the server with `PORT=0` so the kernel assigns a free port; the runner reads the actual port from the `serve()` callback at `packages/api/src/server.ts:13-15` (`({ port: actualPort }) => console.log(...)`).

**Rationale:** Fixed `PORT=8787` (smoke.sh default) collides if another smoke or dev server is running. Port 0 is the standard POSIX pattern; the Hono `serve()` callback already exposes the assigned port.

**Alternatives considered:** (a) `lsof -i :8787` precheck — race-prone (TOCTOU); (b) random port in range — slightly higher collision probability than kernel-assigned; (c) hard-fail when 8787 is busy — terrible UX.

**Consequences:** Server log line changes from `listening on http://127.0.0.1:8787` to a dynamic port — verify no consumer parses the fixed 8787 literally (validated: only `smoke.sh:13-14` references 8787, and dogfood-run replaces smoke.sh for evolutive runs).

### D4 — Evidence file format extends, never breaks, the dogfood-golden-rule § 5 contract

**Decision:** Every evidence file written by dogfood-run includes the 5 required frontmatter fields verbatim (`scenario`, `date`, `operator`, `outcome`, `summary`) plus the dogfood-run extensions documented in Subsection 4.1 above. The judge's parser ignores unknown keys; this is forward-compatible by construction.

**Rationale:** `.claude/rules/dogfood-golden-rule.md:71-81` locks the contract — any change to the required fields requires an ADR + operator sign-off + CHANGELOG entry. Extensions below the required block are append-only metadata that don't trigger the lock.

**Alternatives considered:** (a) introduce a new evidence-file directory (`evidence-run/`) parallel to `evidence/` — fragments the judge's consumer surface; (b) propose changes to the golden rule to add extensions as first-class fields — heavyweight + premature.

**Consequences:** `/dogfood` (judge) consumes dogfood-run-produced evidence with zero changes. The extension fields enrich `/review`'s narrative and may inform future thresholds (cost ceilings, regression sensitivity) without contractual impact.

### D5 — `cycle-dogfood-run` is a sibling of `cycle-code-quality`, registered as a new row in `cycle-rule-schema.md`

**Decision:** Treat dogfood-run as its own cycle (`cycle-dogfood-run`) with its own rule file (`.claude/rules/cycle-dogfood-run.md`) and golden rule (`.claude/rules/dogfood-run-golden-rule.md`). NOT a sub-mode of `cycle-dogfood` (the judge) — they have different decision shapes (executor vs judge).

**Rationale:** The schema (`.claude/rules/cycle-rule-schema.md:65`) says: "Do NOT introduce a new verdict token without adding it to this matrix and explaining why an existing token does not fit." dogfood-run's verdicts (`DOGFOOD_PASS`/`_REGRESSION`/`_BLOCKED`) don't fit `cycle-dogfood`'s evidence-readiness vocabulary (`EVIDENCE_SUFFICIENT`/`_INSUFFICIENT`) — the semantic gap is real. Promoting to sibling status is honest.

**Alternatives considered:** (a) reuse `cycle-dogfood` vocabulary — loses the regression-vs-baseline semantic; (b) reuse `cycle-code-quality` vocabulary — loses the WARN-only nuance and the BLOCKED-on-precondition lane; (c) keep dogfood-run as an unregistered utility — violates the schema's "do NOT introduce a new verdict token without adding it to this matrix" rule.

**Consequences:** Implementation must include: (i) new file `.claude/rules/cycle-dogfood-run.md` following the schema's required sections; (ii) new row + addendum paragraph in `cycle-rule-schema.md`; (iii) new file `.claude/rules/dogfood-run-golden-rule.md` mirroring `dogfood-golden-rule.md` structure but locking the WARN-only invariant; (iv) entry in CHANGELOG `[Unreleased] § Added` ("New skill `/dogfood-run` and companion cycle `cycle-dogfood-run`").

### D6 — Discovery was executed in main-context (NOT ralph-loop)

**Decision:** This blueprint was produced in main-context using direct Read+Grep+Bash, not via the ralph-loop halt-loop documented in `.claude/skills/discover-execute/SKILL.md:50-130`.

**Rationale:** `loop-engine-convention.md` (Source of Truth at `.claude/rules/loop-engine-convention.md`) says ralph-loop is for "iterative work that needs to keep running until a completion promise is met" and "task warrants unattended execution". This investigation was bounded: 8 enumerated questions, each with declared method, all answerable in one main-context session. Promoting to ralph-loop would have added audit overhead without changing the output.

**Alternatives considered:** (a) follow ralph-loop exactly per SKILL.md — overhead-without-benefit; (b) split into two main-context sessions — unnecessary fragmentation; (c) sub-agent — irrelevant when the investigation fits one context.

**Consequences:** The blueprint is auditable via this file and the conversation; no `.progress-{slug}.json` was written; no `BLUEPRINT_COMPLETE` promise was emitted (this honest disclosure substitutes). If `/discover-confidence` rejects on this basis, re-run via ralph-loop is straightforward — the per-question methods in the plan v1.1 are loop-ready.

---

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Create `.claude/skills/dogfood-run/` with `SKILL.md` mirroring `code-quality/SKILL.md` shape; `scripts/df_invoke.py` mirroring `cq_invoke.py`; runner stub at `packages/api/dogfood/runner.ts` | Q4, Q5, Q7, D1, D3 | HIGH |
| 2 | Insert `check_dogfood_run()` in `.claude/skills/implement/scripts/run_validation.py` BEFORE `check_code_quality()`; add `--no-dogfood-run` flag mirroring `--no-code-quality` at line 304 | Q7, D5 | HIGH |
| 3 | Create scenario s001-collection-crud at `packages/api/dogfood/scenarios/s001-collection-crud/` (TS scenario + expected.md), replacing the role currently played by `packages/api/scripts/smoke.sh` | Q1, Q2, Q4, D1 | HIGH |
| 4 | Bump `packages/api/package.json:9` `engines.node` to `>=20.6.0`; add `globby ^14` to devDeps (until engines hits `>=22`); add `[Unreleased] § Changed` entry to CHANGELOG | Q3, Q5, D2 | MEDIUM |
| 5 | Add new row + addendum paragraph to `.claude/rules/cycle-rule-schema.md` for `cycle-dogfood-run` per Subsection 4.3 | Q8, D5 | HIGH |
| 6 | Create `.claude/rules/cycle-dogfood-run.md` and `.claude/rules/dogfood-run-golden-rule.md` mirroring siblings' shapes | Q8, D5 | HIGH |
| 7 | Either materialize ADR 0002 `cq-gate-in-validate` at `.claude/knowledge-base/adrs/0002-cq-gate-in-validate.md` OR draft sibling ADR for dogfood-run (`0003-dogfood-run-gate-in-validate.md`) referencing the same pattern | Q7, D5 (plan v1.1 EC-3) | MEDIUM |
| 8 | Verify CI has `OPENAI_API_KEY` as GitHub Actions secret; document setup in `r4-api-ci-workspaces` slice | Q3 | MEDIUM (deferred to that slice) |

Recommendations 1, 2, 3, 5, 6 cluster as the MVP slice. Recommendation 4 is a pre-req micro-change. Recommendation 7 is the honest gap-closing (the ADR 0002 ghost should be resolved one way or the other). Recommendation 8 is cross-slice and not blocking.

## Blocked questions

| Question | Reason | Suggested human follow-up |
|---|---|---|
| (none) | All 8 questions answered with citations | — |

## Halt-loop progress (audit trail)

- Mode: **main-context** (per ADR D6 above) — NOT ralph-loop
- Iterations used: N/A (single session)
- Questions answered: 8 / 8
- Questions blocked: 0
- Citations verified: 25+ (all internal paths verified via Read or Bash `test -f` before being cited; zero `.claude/knowledge-base/references/` citations made per plan ADR D1)
- Promise emitted: this blueprint serves as the completion proof; no `<promise>BLUEPRINT_COMPLETE</promise>` marker emitted because no ralph-loop was running to consume it

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/dogfood-run-skill-plan.md` (v1.1, SHIPPABLE 96.1/100)
- Edge-case review: `.claude/knowledge-base/reviews/dogfood-run-skill-edge-cases-2026-06-05.md`
- Plan-confidence report: `.claude/knowledge-base/reviews/dogfood-run-skill-discover-plan-confidence-2026-06-05.md`
- Confidence report (to be generated): `.claude/knowledge-base/reviews/dogfood-run-skill-confidence-2026-06-05.md`
- Linked project rules: `.claude/rules/architecture.md` (DIP nas fronteiras — provider injection at runner top), `.claude/rules/testing.md` (E2E lane of the pyramid), `.claude/rules/dogfood-golden-rule.md` (evidence file contract honored), `.claude/rules/cycle-rule-schema.md` (new cycle registration path)
