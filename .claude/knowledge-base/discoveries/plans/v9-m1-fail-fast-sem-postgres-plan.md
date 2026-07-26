# Discovery Plan: Fail-fast without Postgres + readiness that does not lie

> **Version 1.1** — revised 2026-07-26 after `/discover-edge-cases`; MUST-FIX items EC-1 (Q2 reframed: degraded-mode opt-in *or* zero-config datastore), EC-2 (Q1 answer split into library-idiom vs server-idiom sub-tables), EC-3 (Q4 carries a measured dependency row for this repo) absorbed, and the four SHOULD-TEST checkpoints (EC-4…EC-7) added to § Halt-loop Checkpoints. Review: `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-edge-cases-2026-07-26.md`.
>
> looprag boots without `LOOPKNOWLEDGE_PG_URI`, silently swaps eight repositories for in-memory `Map`s, reports **ready**, accepts writes, returns 2xx and loses everything on restart. ROADMAP-v9 M1 has already DECIDED to fail fast; this discovery answers **HOW mature systems express that refusal** and **where the sharp edges are** — the shape of the boot-time config guard, the shape of the explicit opt-in that preserves a legitimate degraded mode, what a degraded-but-alive process reports on a readiness probe, and how the refusal is made observable. Reference projects in scope: `openai-node`, `stripe-node`, `nango`, `r2r`, `anythingllm`, `pg-boss`, `composio`, `superglue`. Expected output: a blueprint that lets `/to-plan` pick a concrete guard location, an opt-in mechanism, a readiness contract and an observability signature — each backed by peer evidence.

**Slug:** `v9-m1-fail-fast-sem-postgres`
**Milestone:** `M1` (ROADMAP-v9.md)
**Owner:** paulohenriquevn
**Created:** 2026-07-26
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

Two independent lanes of the 2026-07-25 system-design audit
(`.claude/knowledge-base/audits/2026-07-25-system-design.md`) flagged the same defect — `state_findings`
EST-1 (data-flow lane) and `system_design_findings` SIS-2 (trade-off lane). Convergence from two
independent lanes is stronger evidence than either alone. A draft ADR already exists as an INPUT to this
discovery (not as a settled decision):
`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`.

Measured evidence in this repo (each verified by reading the file at the cited line during this plan's
authoring, at `git rev-parse HEAD` = `f6dadce0`):

| Evidence | Path | What it shows |
|---|---|---|
| Silent fallback origin | `packages/api/src/server.ts:57-64` | `resolvePool` warns via injected `warn` and returns `undefined` when `LOOPKNOWLEDGE_PG_URI` is unset/empty |
| Eightfold repository swap | `packages/api/src/server/app.ts:278-332` | Eight `resolve*Repository` helpers each return `createInMemory*Repository()` when `options.pool === undefined` |
| Readiness lies | `packages/api/src/server/handlers/healthz.ts:65-68` | `dbProbe === undefined` → `200 {status:'ready', checks:{db:'skipped'}}` |
| Probe is derived from the pool | `packages/api/src/server/app.ts:468-474` | `dbProbe` defaults to `undefined` when `options.pool` is absent, so the in-memory path can never be un-ready |
| The CORRECT pattern, ten files away | `packages/api/src/server/queue/queue.ts:134-147` | The SAME missing variable makes `resolveQueue` return `undefined` and the ingest handlers fail-fast with an explicit `503 queue_unavailable` |
| Worker already refuses | `packages/api/src/worker.ts:797` | The worker entrypoint exits 1 without a DB — the HTTP entrypoint is the outlier |
| Dogfood already refuses | `packages/api/dogfood/runner.ts:169-190` | Unconditional `DOGFOOD_BLOCKED` / `dogfood_run_postgres_uri_missing`, with a comment stating the intent: a missing DB must be a loud BLOCKED, never a silent in-memory pass |

Project rules this discovery is bound by:

- `.claude/rules/error-handling.md` § 2 — errors MUST be explicit and typed; magic values (including a
  bare `undefined` that a caller silently reinterprets) are forbidden as failure signals. This is the
  rule the current code violates.
- `.claude/rules/testing.md` § 4.1 — the negative-case lens: a negative-case test asserts the *specific
  typed error and message*, not merely "it throws". M1's DoD restates this.
- `.claude/rules/parsimony-ladder.md` — rung 4 (reuse an already-installed dependency) governs whether
  env-schema validation should use `zod` (already a declared dependency of `packages/api`) rather than a
  new library or a hand-rolled check.
- `.claude/rules/architecture.md` § 1 — the composition root is where wiring of concretes happens; this
  constrains WHERE the guard may legitimately live.
- `.claude/rules/cycle-discover.md` — the cycle contract this plan is phase 1 of.

**A sweep performed before this plan was written already answered the milestone's declared top risk #1**
(`ROADMAP-v9.md:162` — "some local dev or test flow may depend on the silent no-Postgres boot"). The
sweep result is recorded in `## Prior sweep — what depends on the no-Postgres boot today` below, because
it materially constrains the design space and therefore the questions worth asking.

## Prior sweep — what depends on the no-Postgres boot today

This is INPUT, not a research question — it was measured against the working tree before planning.

| Dependent | Boots without PG? | Would a fail-fast break it? |
|---|---|---|
| `packages/api/src/server.ts:57-64` (the mode itself) | yes | n/a — the target |
| `packages/api/src/server.test.ts` (unit tests pinning `resolvePool` → `undefined` + warn) | yes | **yes** — 2 tests, trivial to update |
| `packages/api/scripts/smoke.sh` (`pnpm --filter looprag-api smoke`) | yes | **yes** — boots `pnpm start` with no DB and asserts `POST /v1/collections` → 201. Invoked by NO CI workflow and NO git hook |
| `packages/api/src/server/app.test.ts` + `packages/api/tests/contract/**` + `packages/sdk/tests/contract/openapi-sdk.contract.test.ts` | yes — 211 of 221 `createApp(` call sites pass no `pool`; 144 inject zero repositories; **0** inject all eight | **only if the guard is placed inside `createApp`** |
| `.github/workflows/ci.yml` job `packages` (`pnpm -r test`) | yes — runs the full contract suite with **no** postgres service by design | **only if the guard is placed inside `createApp`** |
| `packages/api/tests/integration/**` | no — `describe.skipIf` on `LOOPKNOWLEDGE_PG_URI` (`tests/integration/_helpers/env.ts`) | no |
| `packages/api/dogfood/runner.ts` | no — already unconditional fail-fast | no |
| `packages/api/eval/**`, `packages/core/eval/**` | never call `createApp` | no |
| `docker-compose.yaml` api + worker services | no — `LOOPKNOWLEDGE_PG_URI` always injected | no |
| `.github/workflows/integration.yml` | no — provisions `services: postgres` and exports the URI | no |
| `scripts/deploy-dev.sh` | no — real host, real `.env`; gate polls liveness AND readiness | no |
| `README.md` Quickstart, `.env.example` | no — both require Postgres first | no |

**Consequence for the design space:** the guard's blast radius is entirely determined by WHERE it is
placed. At the `server.ts` boot boundary it costs 2 unit tests plus one orphaned smoke script. Inside
`createApp` it turns the entire contract suite red on a CI runner that deliberately has no Postgres. The
in-memory path is dead weight **as a server boot mode** and load-bearing **as a test-double default** —
these are two different things and the blueprint MUST keep them separate. Questions below are scoped
accordingly.

## Objective

Produce a blueprint that lets `/to-plan` decide, with peer evidence rather than taste: (a) where the
missing-config guard lives and when it fires, (b) what typed error it raises and what the operator sees,
(c) what the explicit opt-in looks like and how peers stop it being enabled by accident, (d) what a
degraded-but-alive process reports on liveness vs readiness and whether readiness should probe the queue
too, and (e) how the refusal is made observable in a container platform that discards stderr.

Measurable success criteria:

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`, or honestly BLOCKED with a reason
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] At least one concrete decision proposal per research question, each traceable to a peer citation
- [ ] A stated recommendation on the readiness question (ready / not-ready / third state) with the peer evidence for and against
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/openai-node/` | `src/client.ts`, `src/core/`, `src/error.ts` | Gold standard for "typed error naming the missing env var" at client construction (TypeScript, same language as looprag) |
| `.claude/knowledge-base/references/stripe-node/` | `src/stripe.core.ts`, `src/` | Second independent TS SDK doing the same required-credential check — corroborates or dissents from openai-node |
| `.claude/knowledge-base/references/nango/` | `packages/`, `docker-compose.yaml`, `Dockerfile` | Node/TS **server** with Postgres — closest analog to looprag's shape; env validation at boot + health endpoints |
| `.claude/knowledge-base/references/r2r/` | `py/core/`, `docker/`, `deployment/` | RAG **server** with a database; Python/pydantic config validation + FastAPI health; the closest peer by product category |
| `.claude/knowledge-base/references/anythingllm/` | `server/`, `docker/` | Node server that ships a deliberately DB-optional story — the strongest candidate for a peer that legitimately supports a degraded mode |
| `.claude/knowledge-base/references/pg-boss/` | `src/`, `docs/`, `docker-compose.yaml` | The library looprag already uses for its queue; establishes what "missing connection string" means at the library layer |
| `.claude/knowledge-base/references/composio/` | `ts/`, `Dockerfile` | Additional TS-server datapoint for env validation |
| `.claude/knowledge-base/references/superglue/` | `packages/`, `docker/`, `docker-compose.yml` | Additional TS-server datapoint for env validation + health wiring |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/graphrag/`, `lightrag/`, `hipporag/`, `llama-index/`, `langgraph/`, `cocoindex/` | Retrieval/agent libraries, not long-running HTTP servers with a required datastore — no boot-refusal or readiness surface to learn from |
| `.claude/knowledge-base/references/bullmq/`, `inngest-js/`, `mcp-typescript-sdk/`, `anthropic-sdk/` | Consulted only opportunistically if a question is otherwise BLOCKED; not budgeted |
| `.claude/knowledge-base/references/*/CHANGELOG.md`, `docs/` marketing pages, `examples/` | Narrative, not the enforced contract. Exception: `docs/` IS in scope for `r2r` and `pg-boss` where deployment/probe guidance lives |
| `.claude/knowledge-base/references/*/node_modules/`, `dist/`, `build/`, `.venv/` | Build artifacts and vendored trees |
| Anything under `packages/` or `.github/` of THIS repo | Discovery produces a document. Modifying implementation is `cycle-implement`'s job, explicitly forbidden for this phase |
| Any project not cloned under `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** `nango` 1.25h, `r2r` 1.25h, `anythingllm` 1h, `openai-node` 0.75h, `stripe-node` 0.5h,
`pg-boss` 0.5h, `composio` 0.375h, `superglue` 0.375h. Total 6h.

**Rationale:** budget follows structural similarity to looprag. `nango` (Node + TS + Postgres +
Docker + health endpoints) and `r2r` (RAG server + database + deployment manifests) are the two closest
analogs and get the deepest dives. `anythingllm` gets a full hour because it is the peer most likely to
have a *deliberate* degraded/no-DB mode — the escape-hatch question (Q2) has no other strong candidate.
`openai-node`/`stripe-node` are narrow, high-yield reads (one constructor each) so they need little
time despite being the gold standard for Q1's error shape. `composio`/`superglue` are corroborating
datapoints only.

**Alternatives considered:** (a) equal split across all eight — rejected, it would starve the two closest
analogs to fund SDK reads that need 30 minutes each; (b) single deep dive on `nango` alone — rejected,
the fabricated-consensus risk is real when a recommendation rests on one peer, and `.claude/rules/`
cycle-discover explicitly requires ≥ 2 independent references; (c) no budget — rejected, the halt-loop
needs a stop condition.

**Stop condition — per question (mandatory):** when a question's Fase A returns empty matches after 3
consecutive retries with different query variants (pattern → kind-based → alternate path → broader
scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue. Do
NOT pad with unrelated hotspots from a different question's scope.

**Stop condition — per project (mandatory):** when a project's budget is exhausted with questions still
pending, mark them BLOCKED with reason "budget exhausted" and continue with the next project. If every
remaining project is in that state and every question is either `done` or honestly `blocked`, emit
`<promise>BLUEPRINT_BLOCKED</promise>` (NOT `BLUEPRINT_COMPLETE`) with the honest report.

**Anti-pattern:** NEVER fabricate a Fase B answer to close a question whose Fase A was exhausted. Honest
BLOCKED with a reason is required (Unbreakable Rule 3).

**Consequences:** the blueprint may ship with blocked questions surfaced explicitly; those become the
seed for a follow-up discovery rather than silent gaps.

### D2 — Investigation depth: two-phase (ast-grep map → Read)

**Decision:** every code-shape question runs Fase A (`ast-grep` or `Grep` producing a hotspot map) then
Fase B (`Read` at each hotspot, end-to-end for the enclosing function/class). Text-shape questions
(READMEs, `docker-compose*.yml`, `Dockerfile`, `.env.example`, k8s manifests) SKIP Fase A and go
straight to a full `Read`.

**Rationale:** the questions here turn on **intent**, not just presence. "Does peer X throw on missing
config" is answered by grep; "does peer X throw at boot or at first use, and did they leave a comment
saying why" is only answered by reading the surrounding code and its comments. Grep-only would produce a
blueprint that lists occurrences and recommends nothing.

**Alternatives considered:** (a) grep-only — rejected per above; (b) read every in-scope file end-to-end
— rejected, `nango/packages/` alone has 20+ workspaces and this would blow the budget in one project.

**Consequences:** every blueprint claim carries a line-exact citation, because Fase B always ends at a
concrete line. Cost: fewer files touched per hour.

### D3 — WebFetch is a fallback, not a primary source

**Decision:** the local clones under `.claude/knowledge-base/references/` are the primary evidence.
WebFetch is used only when a local clone cannot answer a question, and only against domains present in
`.claude/rules/discover-web-allowlist.txt` (currently `github.com`, `raw.githubusercontent.com`,
`platform.openai.com`, `docs.cohere.com`, `docs.pinecone.io`, `www.inngest.com`, `docs.bullmq.io`,
`osv.dev`).

**Rationale:** local clones are pinned, reproducible and citation-checkable by
`check_reference_citations.py`. Web content is neither.

**Known limitation, declared honestly:** `kubernetes.io` is **commented out** in the allowlist, so the
normative Kubernetes probe contract (what a pod should report when it is up but cannot persist) is NOT
fetchable under the current rules. Question Q3 is therefore scoped to what PEERS do — their code, their
manifests, their deployment docs — and the blueprint MUST NOT state the k8s specification as fact
without a fetchable citation. If the k8s contract turns out to be decision-critical, the blueprint
records it as an open question recommending an allowlist amendment, rather than fabricating it.

**Consequences:** Q3's answer will be empirical (what peers do) rather than normative (what the spec
says). That is a real limitation of this discovery and is surfaced in the blueprint.

### D4 — Separate the two lives of the in-memory path

**Decision:** every question distinguishes the in-memory repositories used as a **server boot mode**
(what M1 is killing) from the same repositories used as a **test-double default** injected through
`createApp`'s DI seam (what M1 must preserve).

**Rationale:** the pre-plan sweep found 211 of 221 `createApp(` call sites pass no pool and 0 inject all
eight repositories. Conflating the two would produce a blueprint whose recommendation turns the CI
contract suite red. This distinction is the single highest-value constraint the blueprint carries into
`/to-plan`.

**Alternatives considered:** treating the in-memory path as one thing and recommending its deletion —
rejected by measurement, not by preference.

**Consequences:** the blueprint's recommendations are placement-aware; a recommendation that does not
say WHERE the guard goes is incomplete.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | Where does the check for a REQUIRED config value live (dedicated config module / schema validator / composition root / lazily at first use), WHEN does it fire (process start vs first use), and WHAT does it raise — bare `Error`, named error class, or `process.exit(code)`? | techniques | `openai-node`, `stripe-node`, `nango`, `r2r`, `composio`, `superglue` | `Grep -n "apiKey" .claude/knowledge-base/references/openai-node/src/client.ts` and `.../stripe-node/src/stripe.core.ts`; `Grep -rn "process.exit(1)\|throw new Error" --include=env.ts --include=config.ts` over `nango/packages/`, `composio/ts/`, `superglue/packages/`; `Grep -rn "BaseSettings\|pydantic\|Field(...)" r2r/py/core/base/providers/` | Read each constructor / config module end-to-end including comments; capture the exact error class and the verbatim message string | **TWO clearly-labelled sub-tables (per EC-2): (a) library idiom** — `openai-node`, `stripe-node`; **(b) server idiom** — `nango`, `r2r`, `composio`, `superglue`. Columns: peer → guard location → eager\|lazy → error type → **verbatim message text** → `...:line`. The PLACEMENT recommendation MUST be drawn from sub-table (b) only; sub-table (a) informs the *message shape* alone. Explicit note on whether the message NAMES the variable and states the remedy |
| Q2 | Does the field permit a degraded / non-persistent mode behind an explicit OPT-IN (flag name, default, guards such as `NODE_ENV != production`, alarming variable name, startup banner) — **or does it eliminate the degraded mode entirely by making the datastore zero-config** (embedded SQLite, bundled compose)? Absence of a degraded-mode flag across peers is a first-class finding, not a blocked question (EC-1). | techniques | `anythingllm`, `nango`, `r2r`, `superglue`, `pg-boss` | `Grep -rn "in-memory\|inmemory\|ephemeral\|MEMORY_\|ALLOW_\|UNSAFE\|INSECURE\|DANGEROUS\|SKIP_" ` over `anythingllm/server/`, `nango/packages/`, `r2r/py/core/`, `superglue/packages/`; `Read` each project's `.env.example` / `docker/.env`; **and** inspect the zero-config path — `anythingllm/server/prisma/` (Prisma + SQLite default), `pg-boss/docker-compose.yaml`, `r2r/docker/`, `r2r/deployment/` | Read each hit in context; classify as (i) explicit degraded-mode opt-in, (ii) zero-config embedded datastore, or (iii) datastore strictly mandatory. Determine whether any flag is a documented supported mode or a hidden dev toggle, and what guards it | Table: peer → strategy (i/ii/iii) → flag name if any → default → guard conditions → documented for users? Plus a verdict on which strategy the field actually prefers, and what that implies for looprag's `LOOPKNOWLEDGE_EPHEMERAL`-style opt-in |
| Q3 | Do peers separate **liveness** from **readiness**; does readiness probe MULTIPLE dependencies; is it all-or-nothing or does it distinguish required-from-optional; and what does a process that is UP but cannot persist report — ready, not-ready, or a third `degraded` state? | techniques | `r2r`, `nango`, `anythingllm`, `superglue`, `composio`, `pg-boss` | `Grep -rn "healthz\|/health\|readyz\|readiness\|liveness\|health_check\|HEALTHCHECK" ` over each in-scope project **and** their `Dockerfile` / `docker-compose*.yml` / `deployment/` / `docker/` trees | Read each handler end-to-end plus the probe wiring in the manifest; capture response shape, status codes, per-dependency detail, timeouts | Table: peer → liveness endpoint → readiness endpoint → dependencies probed → all-or-nothing? → degraded representation → timeout. Plus an explicit recommendation for looprag's three states with the dissenting evidence named |
| Q4 | Which config/env-validation DEPENDENCY do these peers declare (`zod`, `envalid`, `joi`, `@t3-oss/env`, `pydantic-settings`, `dotenv`), at what version, and is an equivalent already declared in looprag's `packages/api/package.json` (parsimony ladder rung 4)? | deps | `nango`, `composio`, `superglue`, `anythingllm`, `r2r` | Text-shape — SKIP Fase A. `Grep -n "zod\|envalid\|joi\|pydantic\|dotenv\|@t3-oss" ` in each project's `package.json` / `pyproject.toml`; then `Grep -n` the same names in this repo's `packages/api/package.json` | Read the dependency block and the file that imports it, to confirm it is used for ENV validation and not only for request-body validation | Version table peer → library → version → used for env or only for payloads. **MUST include a measured row for THIS repo (per EC-3), not an inherited assumption:** verified at plan time — `packages/api/package.json` declares `zod ^3.25.0` under `dependencies`, and declares no `envalid` / `joi` / `dotenv` / `@t3-oss/env-core`. Re-verify at execute time. Plus an explicit parsimony-ladder rung-4 verdict: does looprag already have what it needs? |
| Q5 | What is each peer's local-development story WITHOUT its database — is a DB-less boot an advertised workflow anywhere in the field, or does everyone require the datastore and ship a compose file to make that painless? | tools | `nango`, `r2r`, `anythingllm`, `pg-boss`, `superglue` | Text-shape — SKIP Fase A. Glob + Read `docker-compose*.yml`/`.yaml`, `Dockerfile*`, `README.md`, `CONTRIBUTING.md`, `docker/`, `deployment/` in each project | Read each fully; extract the documented "get it running locally" steps and note whether a datastore is mandatory | Step list per peer + a yes/no on "DB-less boot is an advertised workflow", which directly tests looprag's rc.9 "dev-without-DB story" justification |
| Q6 | How is a boot refusal made OBSERVABLE — structured JSON log line, plain stderr, non-zero exit code, a metric/counter, a startup banner? What exactly would an operator see in a container platform that discards stderr? | tools | `nango`, `r2r`, `composio`, `superglue`, `anythingllm` | `Grep -rn "logger.fatal\|logger.error\|process.exit\|sys.exit\|structlog\|pino\|winston" ` near the config-guard hotspots identified in Q1 | Read each site; determine which logger is used, whether the record is structured, and whether the process exit code differs per failure class | Table: peer → signal(s) emitted → structured? → exit code → operator-visible surface. Plus a recommended failure signature for looprag |
| Q7 | How do peers TEST the negative case "refuses to start / refuses to operate without required config" — at unit or integration level, and do the assertions pin the SPECIFIC typed error and message, or merely that something throws? | tests | `openai-node`, `stripe-node`, `nango`, `r2r`, `pg-boss` | `Grep -rn "toThrow\|assertRaises\|pytest.raises\|rejects.toThrow" ` in each project's test tree, filtered to files whose names or bodies mention config/env/apiKey/connection | Read each matching test end-to-end; record the assertion granularity (error class? message substring? exact string?) | Table: peer → test file:line → level (unit/integration) → assertion granularity. Direct input to M1's DoD bullet 4, which requires asserting the typed message and not merely "throws" (`.claude/rules/testing.md` § 4.1) |
| Q8 | How do peers test the HEALTH/READINESS endpoint under a DEGRADED dependency — is there a test that asserts 503 (or a degraded body) when the database or queue is down, and how do they simulate the outage (stopped container, injected failing probe, mocked client)? | tests | `r2r`, `nango`, `anythingllm`, `superglue` | `Grep -rn "healthz\|/health\|readyz\|readiness" ` restricted to `**/test*/**`, `**/*test*`, `**/*spec*` paths within each in-scope project | Read each matching test plus its fixture/setup; capture the outage-simulation technique | Table: peer → test file:line → outage simulated how → asserted status/body. Feeds M1's integration-test obligation (app must be booted in all three configurations) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q7, Q8 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5, Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

Question budget: 8 total (within 5-10). Per corner: techniques 3 (at cap), tools 2, tests 2,
dependencies 1 (at floor). No corner is empty, so no deferral ADR is required.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `.claude/knowledge-base/references/{project}/{path}` declared in that question's Fase A exists on disk | Mark Qx BLOCKED with reason "path not found"; continue to the next question |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot, OR 3 query-variant retries were attempted | After 3 empty retries mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | The blueprint section for Qx carries ≥ 1 line-exact `.claude/knowledge-base/references/` citation | Re-iterate Qx (1 retry max), then BLOCKED |
| Two-source rule | Every RECOMMENDATION in the blueprint rests on ≥ 2 independent reference projects, or explicitly declares itself single-sourced | Downgrade the recommendation to "single-sourced observation" — never present it as consensus |
| Placement discipline (D4) | Every recommendation states WHERE the change goes (`server.ts` boot boundary vs `createApp` vs a new config module) | Re-iterate; a placement-free recommendation is incomplete |
| Per-project time budget | Project budget not exhausted | On exhaustion mark that project's remaining questions BLOCKED with reason "budget exhausted"; advance |
| Before promising complete | All four coverage corners have populated blueprint sections AND ≥ 1 ADR exists | Refuse the promise; continue iterating |
| Read-only boundary | No file under `packages/` or `.github/` was modified during execution | Abort and surface — discovery produces a document only |
| Negative findings are answers (EC-4) | Before marking Q8 BLOCKED, confirm ≥ 3 query variants ran against all four in-scope projects | If all are genuinely empty, record Q8 as **answered with a negative finding** ("no in-scope peer tests readiness under a simulated dependency outage") — never as BLOCKED. Measured absence is evidence |
| `nango` sampling floor (EC-5) | Fase B read ≥ 3 distinct `nango/packages/*/lib/env.ts` plus `nango/packages/shared/lib/env.ts` | One sample cannot establish whether env validation is centralised or per-workspace; keep reading or mark the claim single-sourced |
| Q3 is two questions (EC-6) | Q3's blueprint section answers (a) liveness-vs-readiness separation and (b) multi-dependency composition **separately**, each with its own source count | Split the section; DoD bullet 3 (probe the queue too) rests on (b) alone and must not inherit (a)'s confidence |
| Readiness vs this repo's deploy gate (EC-7) | Before finalising the Q3 recommendation, `scripts/deploy-dev.sh` was read and the recommendation states whether it changes that gate's behaviour | Re-iterate — `ROADMAP-v9.md` top risk #2 must be confronted in the blueprint, not deferred to `/to-plan` |

## Acceptance Criteria

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with a stated reason
- [ ] Every citation in the blueprint resolves via `Path.exists()` against `.claude/knowledge-base/references/`
- [ ] All four coverage corners populated with non-placeholder content
- [ ] ≥ 1 ADR section in the blueprint
- [ ] Cross-cutting comparison table covering every in-scope reference project
- [ ] An explicit recommendation on the readiness question (ready / not-ready / third state) naming the dissenting peer evidence
- [ ] An explicit recommendation on guard PLACEMENT that accounts for the 211-of-221 pool-less `createApp` call sites
- [ ] The k8s-allowlist limitation from ADR D3 is surfaced, not papered over
- [ ] Nothing under `packages/` or `.github/` modified

## Global Definition of Done

- `/discover-plan-confidence v9-m1-fail-fast-sem-postgres` ≥ `SHIPPABLE_WITH_CAVEATS`, per
  `.claude/rules/discover-plan-golden-rule.md` (no empty research questions, no fabricated reference
  citation, ≤ 15 questions, no declared-but-empty coverage corner).
- `/discover-confidence v9-m1-fail-fast-sem-postgres` ≥ `SHIPPABLE_WITH_CAVEATS`, per
  `.claude/rules/discover-blueprint-golden-rule.md` § 1 (all four coverage corners populated; every
  `knowledge-base/references/` citation resolves).
- Blueprint persisted at
  `.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md`.
