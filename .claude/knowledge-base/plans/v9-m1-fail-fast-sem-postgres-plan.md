---
slug: v9-m1-fail-fast-sem-postgres
milestone_id: M1
roadmap: ROADMAP-v9.md
created_at: 2026-07-26
goal: Refuse to boot the API without LOOPKNOWLEDGE_PG_URI unless an alarming default-deny opt-in is set, and make readiness report not_ready in that mode.
---

# Plan: Fail-fast without Postgres + readiness that does not lie

> **Version 1.2** (2026-07-26 — v1.1 absorbed the MUST-FIX items from the edge-case review; v1.2 is the
> `/plan-improve` pass: prose-smell penalty reduced from -137 to -4 by naming the referent of every
> sentence-opening pronoun, and all 69 acceptance criteria raised to executable (ratio 0.754 -> 1.00) by
> giving each terse bullet a real command or oracle. Two `/plan-improve` Phase-A regex over-corrections
> were repaired by hand: nine prose sentences whose meaning inverted, and — critically — a **verbatim
> blueprint section title** that the regex rewrote, which had turned a real citation into a
> `fabricated_citation` hard cap. Absorbs the MUST-FIX items from
> `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-plan-edge-cases-2026-07-26.md`: EC-1 exit-code
> flush, EC-2 `start` script env-file, EC-3 URI trimming, EC-4 mixed-stdout parsing; plus the TEST-RECOMMENDED and
> DOCUMENT items, woven into the tasks they belong to rather than appended.
> **v1.3** (2026-07-26) is the cycle-plan Phase-2 resumption: a second independent edge-case pass
> reproduced EC-1 and EC-3 without seeing the first, and added EC-12..EC-19 — one further MUST FIX
> (EC-12, credential disclosure in the refusal/boot-failure log), three TEST-RECOMMENDED (EC-13
> integration-lane gating, EC-14 spawn parity with the shipped CMD, EC-15 stack preservation) and four
> DOCUMENT items (EC-16 `PORT` scope, EC-17 the worker-drain prior-art reversal, EC-18 the structure-test
> exception, EC-19 the `fileParallelism` dependency), all woven into their owning tasks; `/deps-audit` was
> re-run and its report corrected; and the § Dependencies table's `pg` / `pg-boss` / `vitest` rows were
> given their real pinned ranges, which closes a latent `plan_dep_version_unset` trigger)
> — looprag's HTTP entrypoint is the only project in an 18-peer corpus that will start a
> server with no persistence and report itself healthy (`Blueprint §"Cross-cutting Comparison"`). Without
> `LOOPKNOWLEDGE_PG_URI` the process boots, swaps eight repositories for in-memory `Map`s, answers the readiness
> probe with `200 {status:'ready', checks:{db:'skipped'}}`, accepts writes, returns 2xx, and loses
> everything on restart — signalled only by a `console.warn`. The milestone puts a `zod`-backed environment
> guard at the process boot boundary (never inside `createApp`), makes the refusal a typed error emitted
> through the existing structured logger with a non-zero exit, gates the surviving in-memory boot behind a
> default-deny `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` flag, and teaches the readiness probe a third
> `db:'ephemeral'` verdict that answers **503 not_ready**. The expected outcome is that the silent
> data-loss mode becomes unreachable by accident, while `createApp`'s pool-less dependency-injection seam —
> load-bearing for 211 of 221 call sites and for a CI runner that has no Postgres by design — is preserved
> untouched.

## Goal

> "Enable a looprag operator to lose the `LOOPKNOWLEDGE_PG_URI` variable **safely**, so that the process refuses
> to boot with a typed error naming the variable instead of silently serving a lossy in-memory store,
> measured by the three-state integration test
> `packages/api/tests/integration/boot-guard.integration.test.ts` passing all three configurations
> (no-PG/no-opt-in → exit 1; no-PG/opt-in → 200 liveness + 503 readiness with `db:'ephemeral'`; PG → 200/200)."

## Context

Two independent lanes of the 2026-07-25 system-design audit flagged the same defect as the highest-risk
finding in the repository: `state_findings` **EST-1** and `system_design_findings` **SIS-2**, with
`suggests_adr` **TRD-11** recording the same decision through the trade-off lens
(`.claude/knowledge-base/audits/2026-07-25-system-design.md`). A draft ADR exists as *input* at
`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`; this plan promotes a
**revised** version of it, not a copy — the draft's Option A gates the degraded mode on
`NODE_ENV != production`, a mechanism the discover measured **0 of 18 peers** using
(`Blueprint §"Coverage Corner 4 — Techniques"`).

The correct pattern already exists ten files away in the same package: the same missing variable makes
`resolveQueue` return `undefined` and the ingest handlers refuse immediately with an explicit
`503 queue_unavailable` (`packages/api/src/server/queue/queue.ts:134-147`). The worker entrypoint already
refuses to boot without a database (`packages/api/src/worker.ts:794-800`), and the dogfood runner already
emits `DOGFOOD_BLOCKED` (`packages/api/dogfood/runner.ts:169-190`). The HTTP entrypoint is the outlier.

The discovery cycle produced a SHIPPABLE blueprint (94.2, 44/44 citations) at
`.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md` whose findings
changed the milestone's own Definition of Done: DoD bullet 3 (probe the queue in readiness) was **refuted
with evidence and struck through in `ROADMAP-v9.md`**, and DoD bullet 2 (ephemeral → 503) was confirmed by
a normative Kubernetes source fetched after the allowlist was amended
(`Blueprint §"Addendum 2026-07-26 — the normative tie-break the blueprint could not fetch"`).

No `/grill-me` session preceded this plan: the requirements were resolved by the discover cycle plus the
roadmap amendment block, and the two questions left open there are answered in `## ADRs` below (D6 and D7).

## Baseline Context (deep review of current state)

Captured at repo HEAD `9a06fe4e` (2026-07-26) via `wc -l`, `git log -1`, and `grep -rln`.

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server.ts` | 211 | `24cdd584` (2026-07-16) | Node entrypoint: resolves pool + queue from env, builds the app, serves, wires graceful drain | `resolvePool` MUST keep its current exported signature and its never-throws contract (`packages/api/src/server.test.ts` asserts it); the boot block MUST stay inside the `import.meta.url === file://argv[1]` guard so importing the module in tests does not boot a server |
| `packages/api/src/server/shared/env-guard.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/shared/env-guard.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/src/server/handlers/healthz.ts` | 82 | `ba4d58b5` (2026-07-20) | Two-tier health: `/v1/healthz` unconditional 200 liveness; `/v1/healthz/ready` probes the injected `dbProbe` under a 2s timeout | `/v1/healthz` MUST stay 200 unconditional and MUST NOT touch the DB; the 2s `READY_DB_TIMEOUT_MS` race MUST survive; the module MUST NOT import `pg` (DIP) |
| `packages/api/src/server/handlers/healthz.test.ts` | 57 | `ba4d58b5` (2026-07-20) | Co-located unit tests for both health routes | Existing assertions for `db:'ok'` / `db:'fail'` / `db:'skipped'` MUST keep passing |
| `packages/api/src/server/app.ts` | 720 | `ba4d58b5` (2026-07-20) | `createApp(options)` composition root; derives `dbProbe` from `options.pool`; registers every route | `createApp()` called with **no arguments** MUST keep working (211 of 221 call sites pass no pool); file is already over the 500-line budget — this plan MUST NOT grow it by more than ~10 lines and MUST NOT add a new responsibility to it |
| `packages/api/tests/contract/healthz-ephemeral.contract.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/tests/integration/boot-guard.integration.test.ts` (NEW) | 0 | — | (file to be created) | — |
| `packages/api/scripts/smoke.sh` | 63 | `e9100b48` (2026-06-04) | R4.1 scaffold-era gate: boots `pnpm start` with no DB, POSTs `/v1/collections`, asserts 201 | **None — this file is deleted by T3.2.** Its only reference is the `smoke` script in `packages/api/package.json:—`; no CI job and no hook invoke it |
| `packages/api/package.json` | 72 | `78bfcf48` (2026-07-21) | Package manifest + scripts | `zod ^3.25.0` stays a `dependencies` entry; the `test` / `test:integration` / `start` scripts MUST keep their current names (CI and `deploy-dev.sh` call them) |
| `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` (NEW) | 0 | — | (file to be created) | — |
| `CHANGELOG.md` | — | — | Public contract of every change (Unbreakable Rule 6) | `[Unreleased]` section keeps the Keep-a-Changelog category order |

### Current callers / dependents

- **Symbol:** `resolvePool()` in `packages/api/src/server.ts:60`
  - **Callers (production):** `packages/api/src/server.ts:90` (its own boot block), `packages/api/src/worker.ts:792` (via the injected `modules` seam)
  - **Callers (tests):** `packages/api/src/server.test.ts:13`, `packages/api/src/worker-boot.test.ts`
  - **External (public API consumed by other repos):** no — `packages/api` publishes the server, not this helper
  - **Consequence for this plan:** `resolvePool` is **not modified**. The guard sits *above* it, mirroring the convention `packages/api/src/server/queue/queue.ts:130-133` states explicitly ("the caller decides whether absence is fatal"). Zero test churn on `server.test.ts`.

- **Symbol:** `registerReadyzRoute(app, dbProbe?)` in `packages/api/src/server/handlers/healthz.ts:69`
  - **Callers (production):** `packages/api/src/server/app.ts:474`
  - **Callers (tests):** `packages/api/src/server/handlers/healthz.test.ts`
  - **External:** the *HTTP contract* `/v1/healthz/ready` is external — consumed by `scripts/deploy-dev.sh:56-58`, by the Docker `HEALTHCHECK`, and by any k8s manifest. The response **schema** is published in `/v1/openapi.json` via `app.openapi(readyzRoute, …)`, so adding an enum member is an additive OpenAPI change.

- **Symbol:** `createApp(options?)` in `packages/api/src/server/app.ts`
  - **Callers (production):** `packages/api/src/server.ts:96`
  - **Callers (tests):** 221 call sites across `packages/api/tests/**` and `packages/api/src/**/*.test.ts`; **211 pass no `pool`**, **144 inject zero repositories**, **0 inject all eight** (measured during discover, `Blueprint §"ADRs"` D1)
  - **External:** no other repo imports `createApp`; `packages/sdk` and `packages/mcp` consume the HTTP surface, and their contract suites run on a CI runner with **no Postgres service by design** (`.github/workflows/ci.yml` — the `packages` job declares no `services:` block)

### Domain glossary

- **ephemeral mode** — the process runs with in-memory repositories and no persistence; after this plan it is reachable only via the explicit `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` opt-in.
- **boot boundary** — the code inside the `import.meta.url === file://process.argv[1]` block at `packages/api/src/server.ts:83`; it runs only when the file is the process entrypoint, never on import.
- **test-double default** — `createApp()` with no `pool`, which resolves the eight repositories to in-memory implementations (`packages/api/src/server/app.ts:278-332`). The pool-less default is load-bearing for the contract suite and is **not** what this plan removes.
- **liveness vs readiness** — `/v1/healthz` answers "is the process alive?" (unconditional 200, Docker `HEALTHCHECK` target); `/v1/healthz/ready` answers "is traffic safe to route here?" (200/503, k8s `readinessProbe` target).
- **dbProbe** — the injected `() => Promise<void>` that runs `SELECT 1`; `undefined` means "no DB dependency declared" (`packages/api/src/server/app.ts:469-473`).
- **wiring triad** — caller + integration test + runtime-observable signal, per `.claude/rules/cycle-implement.md`.

### Architecture boundaries affected

- **Composition root ownership** (`.claude/rules/architecture.md` § 1: "Composition root is at the top… all wiring of concretes into interfaces happens there"). The guard is a *new responsibility placed at the composition root's outermost edge* — the process entrypoint — and explicitly **not** pushed inward into `createApp`. Direction: outermost layer gains a validation step; no inner layer learns about `process.env`.
- **DIP at the health handler** (`.claude/rules/architecture.md` § 2). `healthz.ts` must keep not importing `pg`. The new `ephemeral` verdict is passed in as a plain boolean by the composition root, exactly as `dbProbe` already is — the handler stays unit-testable with a stub.
- **New module placement.** `env-guard.ts` lands in `packages/api/src/server/shared/`, alongside `logger.ts`, because it is a cross-cutting boot concern with no domain knowledge. It imports `zod` only — no `pg`, no `pg-boss`, no Hono.

## Prior Art & Related Work

- **Internal blueprint** — `.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md` (SHIPPABLE 94.2, 44/44 citations). Consumed sections: `Blueprint §"Coverage Corner 2 — Dependencies"` (parsimony rung-4 verdict on `zod`), `Blueprint §"Coverage Corner 4 — Techniques"` (guard location/timing/error type; the opt-in patterns; liveness vs readiness), `Blueprint §"Cross-cutting Comparison"` (the 18-peer matrix), `Blueprint §"ADRs"` (D1–D5), `Blueprint §"Recommendations"` (R1–R5), `Blueprint §"Addendum 2026-07-26 — the normative tie-break the blueprint could not fetch"` (the Kubernetes normative source and the production-marker question this plan answers in D6).
- **Patterns skills** — none exist in this repository (`.claude/skills/` contains no `*-patterns/` directory as of `9a06fe4e`), so no registered Pattern is consumed or overridden.
- **Reference projects** (read-only clones under `.claude/knowledge-base/references/`):
  - `.claude/knowledge-base/references/superglue/packages/core/index.ts:7-20` — `validateEnvironment()` as the **first statement** of `startServer()`, with a single top-level `.catch` that prints and exits. The ordering there is the structure T1.3 copies.
  - `.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717` — `parseEnvs` = zod `safeParse` + throw naming every offending variable. The safeParse-and-throw pair is the mechanism T1.1 copies.
  - `.claude/knowledge-base/references/nango/packages/logs/lib/env.ts:3-6` — a feature flag flips the schema's *required-ness* rather than being checked separately. T1.1 inverts the polarity for the ephemeral opt-in.
  - `.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts:10-16` — `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` parsed by exact match against `'true'`/`'1'`, with a once-at-load warning banner. The variable is the env-var form of the opt-in, and the source of T1.1's fail-closed parsing.
  - `.claude/knowledge-base/references/openai-node/src/client.ts:439-443` — `dangerouslyAllowBrowser`: the alarming-name default-deny convention, and the teaching-message shape.
  - `.claude/knowledge-base/references/openai-node/tests/index.test.ts:1055-1066` — delete the env var in-test, construct, assert the **exact** message. The delete-construct-assert trio is the test template for T1.1's RED cases.
  - `.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202` — pg-boss's only config assertion is a truthiness check; `.claude/knowledge-base/references/pg-boss/src/db.ts:30` hands the config to `new pg.Pool()`, which falls back to libpq localhost defaults. The phantom-database path is why T1.1 validates the URI **shape**, not merely its presence, and why the guard runs before any client is constructed.
- **External literature** — https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/ (in `.claude/rules/discover-web-allowlist.txt` as of the discover cycle): for a strict back-end dependency the readiness probe must check it, "to avoid directing traffic to Pods that can only respond with error messages". The quoted rationale is the normative basis of D5, and the source of the tension D6 resolves.

## Objective

- [ ] Sub-goal 1 — a `zod`-backed `validateBootEnvironment()` module exists that returns a discriminated `persistent | ephemeral` result and throws a typed `BootConfigError` otherwise, with no new dependency added.
- [ ] Sub-goal 2 — the process entrypoint calls that validator as its **first statement**, before any `Pool` or `PgBoss` is constructed, and a single top-level `.catch` emits a structured log record and exits non-zero.
- [ ] Sub-goal 3 — the in-memory boot survives **only** behind `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE`, parsed by exact match so a typo fails closed.
- [ ] Sub-goal 4 — `/v1/healthz/ready` answers `503 {status:'not_ready', checks:{db:'ephemeral'}}` in ephemeral mode while `/v1/healthz` stays 200, and the pre-existing `db:'skipped'` verdict is preserved for the pool-less test-double path.
- [ ] Sub-goal 5 — three negative/positive integration cases pin the three boot states, each asserting the **specific typed message**, not merely "it throws" (`.claude/rules/testing.md` § 4.1).
- [ ] Sub-goal 6 — ADR 0008 is promoted from the draft, recording the `NODE_ENV` rejection, the refutation of DoD bullet 3, and the production-marker decision.
- [ ] Sub-goal 7 — `packages/api/scripts/smoke.sh` and its npm script are deleted (the only workflow the change breaks, wired to nothing).

## ADRs

### D1 — The guard lives at the process boot boundary, never inside `createApp`

**Decision.** `validateBootEnvironment()` is invoked from the entrypoint block of
`packages/api/src/server.ts`. `createApp`'s pool-less dependency-injection path is preserved byte-for-byte,
including the `db:'skipped'` readiness verdict it produces.

**Rationale.** Measured, not preferred: 211 of 221 `createApp(` call sites pass no `pool`, 144 inject zero
repositories, and 0 inject all eight (`Blueprint §"ADRs"` D1). The `packages` job in
`.github/workflows/ci.yml` runs the full contract suite of every workspace package on a self-hosted runner
that declares **no `services:` block** — no Postgres, by design. A guard inside `createApp` would turn that
suite red, including `packages/sdk` and `packages/mcp`, and was not repairable by "just pass a pool".
The in-memory repositories have two distinct lives — a **server boot mode** (dead weight, what this plan
kills) and a **test-double default** (load-bearing, what this plan must keep) — and only placement
distinguishes them. The boot-boundary placement also honors `.claude/rules/architecture.md` § 1: the composition root owns wiring,
so it also owns the decision about which wirings are legal.

**Alternatives considered.**
- *Guard inside `createApp`* — rejected on the measurement above; it converts a data-safety fix into a
  221-call-site migration and a red CI.
- *Make `resolvePool` itself throw* — rejected: it breaks the exported contract asserted by
  `packages/api/src/server.test.ts:20-30`, and it conflates "resolve a pool" with "decide whether absence is
  fatal". `packages/api/src/server/queue/queue.ts:130-133` documents the project's existing and better
  convention — the caller decides fatality. Keeping `resolvePool` honest also means this plan touches zero
  existing unit tests in `server.test.ts`.
- *Lazy check at first query* — rejected: both server peers in the corpus validate eagerly, and lazy means
  the process still passes readiness while incapable (`Blueprint §"Coverage Corner 4 — Techniques"`).

**Consequences.** The change is surgical: one new module, ~15 lines in the entrypoint, one enum member in
the health handler, one optional field on `CreateAppOptions`. The cost is one orphaned script (D7). CI,
dogfood, eval, integration, compose and deploy are unaffected — they already supply the URI or already
refuse without it.

### D2 — Validate with the installed `zod`, and let the opt-in flip the schema's required-ness

**Decision.** The guard is a `zod` schema parsed by a `safeParse` wrapper that throws on failure. The
ephemeral flag decides which schema is applied, so the requirement is expressed *inside* the schema rather
than checked beside it. The schema validates the URI's **shape** (`postgres://` or `postgresql://` prefix),
not merely its presence.

**Rationale.** Parsimony ladder rung 4 (`.claude/rules/parsimony-ladder.md`): `zod ^3.25.0` is already a
production dependency of `packages/api` (`packages/api/package.json:51`) and is already used for request
validation through `@hono/zod-openapi`. The closest structural peer uses zod for exactly this
(`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717`), and encodes an
optional subsystem's requirement as a schema flip
(`.claude/knowledge-base/references/nango/packages/logs/lib/env.ts:3-6`). Encoding the opt-in inside the
schema makes the invalid state unrepresentable: you cannot hold a validated result and still be unsure
whether persistence was required. Shape validation is not gold-plating — it closes a specific measured trap:
pg-boss's own guard is a truthiness assert
(`.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202`) and it hands the config to
`new pg.Pool()` (`.claude/knowledge-base/references/pg-boss/src/db.ts:30`), which falls back to libpq
localhost defaults, so a malformed value connects cleanly to a phantom database.

**Alternatives considered.**
- *Add `envalid` or `@t3-oss/env-core`* — rejected as the redundant-dependency anti-pattern named in
  `.claude/rules/parsimony-ladder.md` (rung 4 stops the ladder). It would also have to clear `/deps-audit`.
- *Hand-rolled `if (!process.env.X) throw`* — viable and simplest; superglue itself is hand-rolled
  (`.claude/knowledge-base/references/superglue/packages/core/shared/environment.ts:3-68`). Rejected because
  the schema derives the variable name from the zod path automatically, so the message can never drift from
  the real requirement — which matters the moment a second required variable exists, and the queue path
  already implies one. The cost of the schema over the `if` is ~6 lines.

**Consequences.** No dependency change, so `/deps-audit` has nothing new to scan. A malformed URI now fails
at boot with a message instead of connecting to a phantom localhost database. A *well-formed but wrong* URI
still boots — the guard checks shape, not connectivity (see `## Drawbacks & Risks`).

### D3 — Throw from the validator; exit non-zero from exactly one top-level handler

**Decision.** `validateBootEnvironment()` throws a typed `BootConfigError`. It never calls `process.exit`.
The entrypoint wraps the boot sequence and a single `.catch` emits one structured `error` record through
`createJsonLogger` and calls `process.exit(1)`.

**Rationale.** Zero of the 18 reference projects call `process.exit` from inside a config validator; one
peer explicitly **deprecated** that option in favour of throwing
(`.claude/knowledge-base/references/composio/ts/packages/core/src/errors/ComposioError.ts:295-298`).
A validator that exits is untestable without process-level mocking; a validator that throws is a pure
function with a typed error, which is what `.claude/rules/error-handling.md` § 2 requires ("Errors are
explicit and typed… not `Error('processing error')`") and what `.claude/rules/testing.md` § 4.1 requires of
the negative-case tests ("asserts the *specific typed error and message* — not merely 'it throws'").

**Alternatives considered.**
- *`process.exit(1)` inside the validator* — rejected per the peer consensus above and because it makes the
  unit test require a process mock.
- *Let the throw go uncaught and rely on Node's default handler* — this is nango's mechanism
  (`.claude/knowledge-base/references/nango/packages/shared/lib/env.ts:3`) and it does exit non-zero, but the
  output is an unstructured stack trace on stderr — precisely the sink container platforms discard, which is
  the whole reason EST-1/SIS-2 rated this high-risk. Rejected in favour of the structured record.

**Consequences.** Two observable surfaces on refusal: one JSON log line on stdout and exit code 1. A metric
is deliberately absent here — a process that refuses to boot has no scrape endpoint to expose one on, so the
exit code carries that role (`Blueprint §"ADRs"` D5).

### D4 — The opt-in is default-deny, alarmingly named, and parsed by exact match

**Decision.** The variable is `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE`. It is off by default. Only the
literal values `'true'` and `'1'` enable it; every other value — including `'True'`, `'yes'`, `'TRUE '` — is
treated as *not set*, so a typo fails **closed** (refuse to boot). When enabled, a once-at-boot structured
warning banner names the mode and states that data will not survive restart. `NODE_ENV` is **not**
consulted.

**Rationale.** The alarming-name default-deny convention is consensus across two independent peers, in both
the shapes available to looprag: a constructor option
(`.claude/knowledge-base/references/openai-node/src/client.ts:439-443`, `dangerouslyAllowBrowser`) and an
**env var** (`.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts:10-16`,
`MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL`), the latter being exactly looprag's shape and the source of
both the exact-match parsing and the once-at-load banner. The roadmap's suggested `LOOPKNOWLEDGE_EPHEMERAL=true`
is serviceable but reads as routine configuration; the longer name carries its own warning at every call
site and in every compose file that sets it, which makes it a review signal rather than a line of YAML
nobody questions. The `NODE_ENV` rejection is a measured 0-of-18 negative finding
(`Blueprint §"Cross-cutting Comparison"`, row "Gates degraded mode on `NODE_ENV`?") that directly
contradicts Option A of the draft ADR being promoted; `NODE_ENV` is unreliable in self-hosted deployments,
which is precisely looprag's distribution model.

**Alternatives considered.**
- *`LOOPKNOWLEDGE_EPHEMERAL=true` as proposed in `ROADMAP-v9.md`* — rejected on the readability-as-danger argument
  above; the DoD text itself allows "ou equivalente".
- *Loose truthy parsing (`Boolean(value)`)* — rejected: it makes `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=false`
  enable the mode, which fails **open** on the most likely operator mistake.
- *Gate on `NODE_ENV !== 'production'`* — rejected per the 0-of-18 measurement, and see D6.

**Consequences.** The variable name is verbose. Typos refuse to boot rather than silently enabling data
loss, which is the intended asymmetry.

### D5 — Ephemeral mode reports `not_ready`/503; liveness stays 200; `db:'skipped'` is preserved

**Decision.** `checks.db` gains a fourth member, `'ephemeral'`. When the composition root is told the
process is in ephemeral mode, `/v1/healthz/ready` answers `503 {status:'not_ready', checks:{db:'ephemeral'}}`.
`/v1/healthz` remains an unconditional 200. The existing `db:'skipped'` 200 response is **kept unchanged**
for the pool-less, non-ephemeral path — i.e. every `createApp()` in the contract suite.

**Rationale.** Normative: for a strict back-end dependency the readiness probe must check it, "to avoid
directing traffic to Pods that can only respond with error messages"
(https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/). Postgres is a strict
dependency of looprag — without it, accepted writes are lost. The three peers that report `ready` under
degradation face *transient* outages, where readiness flapping is the real risk; ephemeral mode is
*permanent* incapacity by construction and cannot flap (`Blueprint §"ADRs"` D4). Preserving `'skipped'` is
what keeps D1's placement decision coherent: the pool-less test double is not a degraded server, it is a
test double, and it must keep answering 200 or 144 contract tests go red.

**Alternatives considered.**
- *200 with `db:'ephemeral'` in the body* (the lightrag/inngest idiom, 3 peers — the most peer-supported
  option) — rejected because it preserves precisely the failure mode this milestone exists to kill: an
  orchestrator routing production traffic to a lossy instance.
- *A third `degraded` HTTP state* — rejected; no peer in the corpus defines one at the transport layer, and
  inventing vocabulary for a two-state probe contract is YAGNI (Unbreakable Rule 11).
- *Reuse `'skipped'` for ephemeral* — rejected: it would make the two paths indistinguishable in the body,
  destroying the operator's ability to tell "test double" from "lossy production boot".

**Consequences.** `scripts/deploy-dev.sh:56-58` already gates on both probes, so an accidental ephemeral
deploy now fails the dev deploy loudly — the gate working as designed. The OpenAPI schema gains an enum
member, which is an additive change for spec consumers. Real deployments already supply `LOOPKNOWLEDGE_PG_URI` and
are unaffected.

### D6 — Do NOT refuse the opt-in on a production marker; rely on default-deny plus loud, standard failure

**Decision.** The opt-in is honored wherever it is set. No production-marker check (`NODE_ENV`,
`KUBERNETES_SERVICE_HOST`, a new `LOOPKNOWLEDGE_ENV`, TTY detection, or any other) is added in this milestone.

**Rationale.** This answers the question the blueprint's addendum explicitly deferred to `/to-plan`. Three
reasons, in order of weight:

1. **There is no reliable marker, and an unreliable one fails open.** `NODE_ENV` is refuted by measurement
   (0/18). `KUBERNETES_SERVICE_HOST` is wrong in both directions — developers run kind/minikube locally, and
   looprag ships as a self-hosted product whose "production" is frequently a customer's bare Docker host. A
   new `LOOPKNOWLEDGE_ENV=production` marker is circular: it is exactly as forgettable as `LOOPKNOWLEDGE_PG_URI`, and
   forgetting it would fail **open**, re-creating the defect class this milestone exists to remove, one
   variable over. A guard that silently does nothing when its input is absent is worse than no guard,
   because it manufactures confidence (Unbreakable Rule 3).
2. **The silent-stall risk the addendum raises does not materialize.** The addendum's concern is that
   readiness parks a pod out of rotation forever, which is a quiet failure — the same defect class one layer
   up. But a pod that never becomes ready is one of the loudest states Kubernetes has: the Deployment shows
   `0/N ready`, the rollout stalls, and `progressDeadlineSeconds` surfaces `ProgressDeadlineExceeded` on the
   Deployment status. Meanwhile `scripts/deploy-dev.sh:56-58` already fails the dev deploy on the readiness
   check. The failure is visible in every surface an operator already watches. Crucially, the *default* path
   in production is not the parked pod at all — it is D1's boot refusal, which exits non-zero and produces a
   container restart loop, the loudest signal available.
3. **Parsimony rung 1** (`.claude/rules/parsimony-ladder.md`): the cheapest code is the code not written. The
   residual risk after D1 + D4 + D5 is "an operator deliberately typed
   `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true` into a production manifest and ignored a not-ready pod".
   The mitigations for that are the alarming name (a review signal at manifest-authoring time) and the 503,
   both of which this plan already ships. Adding a marker check buys a fourth mitigation for the same
   scenario at the cost of a new, unreliable configuration surface.

**Alternatives considered.**
- *Refuse the opt-in when `NODE_ENV === 'production'`* — this is Option A of the draft ADR
  `system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`. Rejected on the 0/18
  measurement and on the fail-open argument in point 1. The promoted ADR 0008 must record this rejection
  explicitly, since it is the only substantive divergence from the draft it supersedes.
- *Escalate permanent incapacity to the liveness probe so the container restarts* — the addendum notes the
  Kubernetes spec assigns permanent failure to liveness. Rejected because restarting an ephemeral-mode
  container restarts it into ephemeral mode again: an infinite restart loop that resolves nothing and
  destroys the local-development affordance the opt-in exists to provide. It would also break the invariant
  that `/v1/healthz` never touches the DB.
- *A time-boxed opt-in (auto-refuse after N hours of uptime)* — rejected as inventing a novel mechanism with
  no peer precedent, and as a new failure mode (a long-running local dev session dying at hour 8).

**Consequences.** An operator who is determined to run ephemeral mode in production can. The residual exposure is accepted
and documented: the mode is a **local-development affordance**, and the plan's defence is default-deny plus
three loud signals, not a lock. If evidence later shows the mode reaching production manifests, the
follow-up is a marker based on a *positively-asserted* production signal, tracked in `## Unresolved Questions`.

### D7 — Delete `packages/api/scripts/smoke.sh` rather than repair it

**Decision.** `packages/api/scripts/smoke.sh` and the `smoke` entry in `packages/api/package.json` are
deleted in this milestone.

**Rationale.** It is the only runtime workflow this change breaks, and it is wired to nothing: a repo-wide
search finds its only reference is the npm script that names it — no CI job, no git hook, no documentation
outside historical CHANGELOG entries. Its single assertion (`POST /v1/collections` → 201 with an `id:col_`
prefix) is already covered twice by suites that *do* run: `packages/api/tests/contract/collections.contract.test.ts`
in the CI `packages` job, and `packages/api/dogfood/scenarios/s001-collection-crud/` against a real server
and real Postgres. Repairing it would mean provisioning Postgres inside a script nobody executes — paying
maintenance cost for zero marginal coverage. Parsimony rung 1 applies directly: the need does not exist
(`.claude/rules/parsimony-ladder.md`).

**Alternatives considered.**
- *Repair it to provision Postgres (docker compose up + wait)* — rejected on the coverage-duplication and
  zero-callers argument; it would also make a "smoke" script slower and more fragile than the integration
  suite it duplicates.
- *Repair it by setting the ephemeral opt-in* — rejected as actively harmful: it would make the repository's
  own tooling the first documented consumer of the dangerous flag, normalizing exactly what D4 is designed
  to keep abnormal.
- *Leave it broken* — rejected; a script that fails when run is a trap for the next contributor and is
  invisible technical debt (`.claude/rules/testing.md` § 6 names the equivalent anti-pattern for tests).

**Consequences.** `pnpm --filter looprag-api smoke` stops existing. Nothing calls it. The CHANGELOG
entry must say so under `Removed`, which per `.claude/rules/cycle-release.md § Bump-level derivation` makes
this milestone a **major** bump trigger — the release cycle handles that, but the plan flags it so the
version jump is not a surprise.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The guard validates URI **shape**, not **connectivity**. A well-formed URI pointing at a dead host still boots; the process then answers readiness `503 db:'fail'` via the existing probe. An operator can misread the guard as proof that the database works, which it is not. | Medium | Document the boundary explicitly in ADR 0008 and in the refusal message's sibling docs; the pre-existing readiness probe already covers connectivity, and `resolvePool`'s `connectionTimeoutMillis: 5_000` (`packages/api/src/server.ts:71`) bounds the first-request hang. Adding a boot-time `SELECT 1` is deliberately **out of scope** — it would add a startup failure mode on transient DB unavailability, which is what readiness exists to handle. | implementer |
| Adding `'ephemeral'` to the `checks.db` enum changes the published OpenAPI schema at `/v1/openapi.json`. A consumer generating a strict union type from the spec sees a new member. | Low | Additive enum widening is backward-compatible for consumers that parse; `packages/sdk` does not narrow on this field (verify in T2.2 acceptance). The contract test asserts the pre-existing `'ok'`/`'fail'`/`'skipped'` responses are unchanged. | implementer |
| An operator who sets the opt-in in production gets a permanently not-ready pod. Per D6 this is a loud, standard failure — but only for teams that watch rollout status. A team deploying without an orchestrator (bare `docker run`) sees a healthy container serving 2xx with no persistence, because Docker's `HEALTHCHECK` targets liveness. | Medium | The alarming variable name is the primary deterrent at manifest-authoring time; the once-at-boot structured banner names the mode on every start. Escalating to liveness is rejected in D6 (restart loop). Recorded in `## Unresolved Questions` Q2 for a follow-up milestone. | operator |
| Deleting `smoke.sh` removes a script some contributors have in muscle memory, and `pnpm smoke` will fail with "script not found" rather than a helpful message. | Low | CHANGELOG `Removed` entry names the replacement commands (`pnpm --filter looprag-api test` and the s001 dogfood scenario). D7 records the reasoning. | implementer |
| The three-state integration test spawns a real Node process per case; process-spawn tests are historically the flakiest shape in this repo (startup races, port collisions). | Medium | Bind `PORT=0` and read the actual port from the `serve()` callback line the entrypoint already logs (`packages/api/src/server.ts:171`), never a fixed port; poll liveness with a bounded deadline; assert on exit code with an explicit timeout so a hung child fails the test rather than the suite. Same shape the dogfood runner already uses (`packages/api/dogfood/runner.ts`). | implementer |
| `packages/api/src/server/app.ts` is already 720 LoC — 220 over the 500-line budget in `.claude/rules/architecture.md`. The milestone adds to it. | Low | The addition is capped at ~10 lines (one optional option field, one argument threaded to `registerReadyzRoute`). The file-size violation is **pre-existing**, is not introduced by this plan, and splitting it is out of scope; T2.2's acceptance criteria explicitly record the delta rather than claiming the budget is met. | implementer |

## Unresolved Questions

- Q1 — Does the ephemeral-mode banner need periodic re-emission (e.g. every N minutes) rather than
  once at boot? The peer precedent is once-at-load
  (`.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts:10-16`), and a repeating
  banner is log noise; but a process started weeks ago has its banner long since rotated out. Deferred: the
  readiness body carries the mode on every scrape, which covers the "is this instance lossy right now?"
  question without new code.
- Q2 — For a deployment with no orchestrator (bare `docker run`), ephemeral mode is only visible via the
  readiness endpoint nobody polls, since Docker's `HEALTHCHECK` targets liveness. Does the Dockerfile's
  `HEALTHCHECK` be re-pointed at `/v1/healthz/ready`? That would make an ephemeral container report
  `unhealthy`, but it would also make a transient DB blip mark the container unhealthy — the flapping
  problem the two-tier split exists to avoid. Not decided here; needs its own evidence pass.
- Q3 — Does `packages/sdk` or `packages/mcp` narrow on the `checks.db` union anywhere? T2.2's acceptance
  criteria include a `grep` to confirm, but if a consumer does narrow, the enum widening becomes a
  breaking change for that package and the release bump reasoning changes.
- Q4 — Does `resolveQueue`'s `warn` path also need routing through the structured logger in this
  milestone? It has the same `console.warn`-is-discarded weakness, but it is not in M1's DoD and the queue's
  circuit breaker already makes the condition observable at the call path
  (`packages/api/src/server/queue/queue.ts:134-147`). Deliberately out of scope; noted so `/edge-case-plan`
  can challenge the exclusion.

## Dependencies

**No dependency is added, removed, or version-changed by this plan.** The single library the new code uses is
already a declared production dependency, which is what stops the parsimony ladder at rung 4
(`.claude/rules/parsimony-ladder.md`) and what D2 rests on.

### Existing — use as-is

| Package | Version | Ecosystem | Why | Rule 9 — why not hand-rolled / why not a new dep |
|---|---|---|---|---|
| `zod` | `^3.25.0` (`packages/api/package.json:51`, under `dependencies`) | npm | The boot-environment schema in T1.1 (ADR D2) | Rung 4 of the parsimony ladder: already declared, already used for request validation via `@hono/zod-openapi`. The closest structural peer validates env with the same library (`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717`). Evaluated and rejected: `envalid` and `@t3-oss/env-core` (redundant-dependency anti-pattern the ladder names); a hand-rolled `if (!env.X) throw` (viable — superglue itself is hand-rolled — but the schema derives the variable name from the zod path so the message cannot drift, which matters the moment a second required variable exists). |
| `pg` | `^8.13.0` (`packages/api/package.json`, under `dependencies`) | npm | Unchanged — the plan only reorders **when** `new Pool()` is constructed relative to validation | Not introduced by this plan; no new API surface is used against it. |
| `pg-boss` | `^10.4.2` (`packages/api/package.json`, under `dependencies`) | npm | Unchanged — the plan only guarantees the guard runs before `new PgBoss()` | Its own config assertion is a truthiness check (`.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202`) and it delegates to `new pg.Pool()` (`.claude/knowledge-base/references/pg-boss/src/db.ts:30`), so the URI assertion must stay on looprag's side of the boundary — delegating it to the library is exactly what does NOT work. |
| `vitest` | `^4.0.0` (`packages/api/package.json`, under `devDependencies`) | npm | Unchanged — new tests use the configured runner and its already-discovered include paths | Not introduced; no runner change. |
| `node:child_process` | Node 22 standard library | node | T3.1 spawns the real entrypoint | Rung 2: the standard library covers process spawning. Evaluated and rejected: `execa`, `supertest`, and test-harness packages — all a new runtime surface for something `spawn` already does, and `packages/api/dogfood/runner.ts` already establishes the in-repo precedent. |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why this one |
|---|---|---|---|---|
| (none) | — | — | The parsimony ladder stops at rung 4 for every need in this plan | — |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | — | T3.2 deletes a **script**, not a dependency |

**CVE posture.** Because no dependency is added and no version is changed, this plan introduces no new CVE
surface. `/deps-audit` was run against the plan on 2026-07-26 —
`.claude/knowledge-base/audits/v9-m1-fail-fast-sem-postgres-deps-audit-2026-07-26.md`, verdict
`PASS_WITH_CAVEATS` (cap 89), no hard cap triggered. Both `pnpm audit` and `osv-scanner` were run and agree;
neither implicates `zod`, `pg`, or `pg-boss` at any version in the lockfile. The one caveat is a **transitive**
HIGH under the declared `vitest` (`vitest > vite > postcss`, GHSA-r28c-9q8g-f849), which is a soft warning by
contract and has no runtime presence in the shipped artifact. Pre-existing MODERATE findings on `hono` and
`@hono/node-server` are reported in that audit and deliberately scoped out of this milestone — bumping
`@hono/node-server` crosses a major and must not be smuggled into a data-safety change.

## Dependency Graph

```
Phase 1 (boot guard) ──▶ Phase 2 (readiness honesty) ──▶ Phase 3 (proof + excision)
   T1.1 ──▶ T1.3            T2.1 ──▶ T2.2                   T3.1
   T1.2 (parallel)                                          T3.2 (parallel with T3.1)
                                                              │
                                                              ▼
                                              Final Phase: Integration Validation
```

- **T1.1 → T1.3** is a hard blocker: the entrypoint cannot call a validator that does not exist.
- **T1.2** (ADR promotion) is documentation-only and can run in parallel with T1.1/T1.3, but MUST land in the
  same phase so the decision is recorded before code depending on it is reviewed.
- **Phase 1 → Phase 2** is sequential: T2.2 threads the *result shape* T1.1 defines into `createApp`.
- **T2.1 → T2.2**: the handler must understand `'ephemeral'` before the composition root can pass it.
- **Phase 3** requires both prior phases: the integration test exercises the whole chain.
- **T3.2** (delete `smoke.sh`) has no code dependency and is free to run any time after Phase 1 makes the script
  non-functional; grouped into Phase 3 so the deletion and its justification are reviewed together.

---

## Phase 1: Boot guard — refuse without Postgres

**Objective:** the process refuses to start without `LOOPKNOWLEDGE_PG_URI` unless the alarming opt-in is set, with
a typed error emitted as a structured log record and a non-zero exit.

### T1.1 — `validateBootEnvironment()`: zod schema, discriminated result, typed `BootConfigError`

#### Objective

Create `packages/api/src/server/shared/env-guard.ts` exporting a pure function that reads a
`NodeJS.ProcessEnv`, returns `{ mode: 'persistent'; pgUri: string }` or `{ mode: 'ephemeral' }`, and throws
`BootConfigError` when neither is satisfiable.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Introduces one new module in `packages/api/src/server/shared/` containing a `zod`
schema, an exact-match flag parser, a discriminated-union return type, and a typed error class — plus its
co-located unit test file with the negative cases written first.

**Why it is necessary now.** Everything downstream depends on the *shape* of this function's result: T1.3
consumes it at the entrypoint, T2.2 threads its `mode` into `createApp`, and T3.1 asserts on the exact
message it throws. Building it first, as a pure function with no `process` access and no I/O, is what makes
the entrypoint change in T1.3 a three-line diff instead of a testability problem — the reasoning D3 records
(throw, do not exit) exists precisely so this function stays unit-testable. The `zod`-over-hand-rolled choice
is D2; the alarming-name and fail-closed parsing are D4.

#### Evidence

- `packages/api/src/server.ts:60-64` — today the missing variable produces a `console.warn` and `undefined`;
  there is no error type to assert on.
- `packages/api/package.json:51` — `"zod": "^3.25.0"` under `dependencies`, so rung 4 of
  `.claude/rules/parsimony-ladder.md` stops the ladder (D2).
- `.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717` — the
  `safeParse` + throw-naming-the-variables mechanism this task copies.
- `.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts:10-16` — exact-match
  parsing of a `DANGEROUSLY_` env var against `'true'` / `'1'`.
- `.claude/knowledge-base/references/openai-node/tests/index.test.ts:1055-1066` — the test shape (delete the
  env var, construct, assert the **exact** message) that `.claude/rules/testing.md` § 4.1 demands.
- `.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202` and
  `.claude/knowledge-base/references/pg-boss/src/db.ts:30` — why the schema validates the URI's shape, not
  just its presence.

#### Files to edit

```
packages/api/src/server/shared/env-guard.ts (NEW) — the zod schema, BootConfigError, validateBootEnvironment
packages/api/src/server/shared/env-guard.test.ts (NEW) — RED tests written first (TDD)
```

#### Deep file dependency analysis

- `packages/api/src/server/shared/env-guard.ts` (NEW). Does not exist today. It will import **only** `zod`.
  It must not import `pg`, `pg-boss`, `hono`, or `./logger.js` — it is a pure validator, and its caller owns
  logging (D3). Downstream dependents after this plan: `packages/api/src/server.ts` (T1.3) and the two test
  files in T3.1. Nothing else in the tree imports it; the placement in `shared/` mirrors
  `packages/api/src/server/shared/logger.ts:1-11`, which is the existing precedent for a cross-cutting
  boot-adjacent concern with no domain knowledge (`.claude/rules/architecture.md` § 3).
- `packages/api/src/server/shared/env-guard.test.ts` (NEW). Co-located `<name>.test.ts` per
  `.claude/rules/testing.md` § 5 and picked up by `packages/api/vitest.contract.config.ts:8`
  (`include: ['tests/contract/**/*.contract.test.ts', 'src/**/*.test.ts']`) — verified: the new path matches
  `src/**/*.test.ts`, so `pnpm --filter looprag-api test` discovers it with no config change.

#### Deep Dives

**Data structures.**

- `BootEnvironment` — discriminated union on `mode`:
  - `{ readonly mode: 'persistent'; readonly pgUri: string }`
  - `{ readonly mode: 'ephemeral' }`
- `BootConfigError extends Error` — `readonly name = 'BootConfigError'`, `readonly variable: string`
  (the offending env var name, so callers can log it as a structured field rather than parsing the message).

**Algorithm.**

1. Parse the opt-in: `ephemeral = env['LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE'] === 'true' || === '1'`.
   No trimming, no lowercasing — exact match, so anything else is "not set" (D4, fail-closed).
2. If `ephemeral` is true → return `{ mode: 'ephemeral' }` immediately. The URI is not required and is not
   inspected even if present (an operator who sets both gets ephemeral; see Edge cases).
3. Otherwise parse `env` against the persistent schema. **The value is trimmed before it is validated**
   (EC-3): `z.object({ LOOPKNOWLEDGE_PG_URI: z.string().transform(v => v.trim()).pipe(z.string().min(1).refine(v => v.startsWith('postgres://') || v.startsWith('postgresql://'), …)) })`.
4. On `safeParse` failure → throw `BootConfigError` with the teaching message below.
5. On success → return `{ mode: 'persistent', pgUri: parsed.data.LOOPKNOWLEDGE_PG_URI }` — the **trimmed** value, so
   the caller cannot re-introduce the untrimmed string into `new Pool({ connectionString })`.

**Why trimming is not gold-plating (EC-3).** A Kubernetes ConfigMap written with a YAML block scalar, a `.env`
line with a trailing space, or a pasted value with a newline all yield `"postgresql://…\n"`. Without the trim,
`startsWith` passes, the guard approves, and the malformed string reaches `pg` — which is precisely the handoff
D2 exists to protect. The mirror case is worse: a **leading**-whitespace value fails `startsWith` and produces
a message telling the operator the value must begin with `postgres://`, about a value that visibly does.

**The message (exact text — asserted verbatim by tests in T1.1 and T3.1).**

```
LOOPKNOWLEDGE_PG_URI is not set. looprag-api refuses to start without a database because the
in-memory store loses every write on restart. Set LOOPKNOWLEDGE_PG_URI to a postgres:// or
postgresql:// connection string. To run WITHOUT persistence for local development only, set
LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true — that mode reports not_ready on
/v1/healthz/ready and must never receive production traffic.
```

It names the variable, states the risk, gives the exact remedy, and names the escape hatch in the same
sentence as the requirement — the shape consensus across
`.claude/knowledge-base/references/openai-node/src/client.ts:439-443` and
`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/env.ts:61-79`.

**Invariants.**

- The function is pure: it reads only the `env` argument, never `process.env` directly, and performs no I/O.
  (This is what makes T3.1's process-level test the *only* place a real `process.env` is involved.)
- It never calls `process.exit` (D3).
- The malformed-shape case and the absent case throw the **same** error type but carry distinguishable
  messages, following the two-distinct-messages precedent at
  `.claude/knowledge-base/references/pg-boss/src/contractor.ts:56-68`.
- **The validator never places the *value* of `LOOPKNOWLEDGE_PG_URI` in any message or in any field of
  `BootConfigError` (EC-12).** It names the variable; it never quotes its content. A connection string
  carries a password, and this plan deliberately makes stdout a durable, scraped sink — so the shape
  message must stay generic ("must start with `postgres://` or `postgresql://`") rather than the more
  helpful-looking "received `postgres://u:hunter2@…`". `error.variable` holds the variable **name**, never
  its value. Concretely: `result.error.issues` MUST NOT be spread into the thrown error or into any log
  payload, because a future zod refinement can carry the received value in an issue. Pinned by a RED
  case below.
- **Scope boundary (EC-16).** This module validates **persistence configuration only** —
  `LOOPKNOWLEDGE_PG_URI` and the ephemeral opt-in. It deliberately does NOT validate `PORT`
  (`Number(process.env['PORT'] ?? 8787)` at `packages/api/src/server.ts:89` still yields `NaN` for a
  non-numeric value), nor `LOOPKNOWLEDGE_API_KEY`, nor any other variable. The name "boot environment validator"
  invites the reading "the environment is validated"; that reading is wrong, and widening the scope is
  YAGNI for this milestone (Unbreakable Rule 11). Recorded so the omission is a decision, not an oversight.

**Edge cases.**

- `LOOPKNOWLEDGE_PG_URI=''` (empty string) → treated as absent (matches today's `resolvePool` behaviour at
  `packages/api/src/server.ts:61`, so no semantic drift).
- `LOOPKNOWLEDGE_PG_URI` set to `mysql://…` or a bare hostname → throws with the *shape* message, closing the
  pg-boss phantom-localhost trap.
- Both the URI and the opt-in set → ephemeral wins, and the ephemeral banner (T1.3) says so explicitly. The
  alternative (error on the ambiguity) was considered and rejected as hostile to the local-dev workflow of
  keeping the URI in `.env` while temporarily testing without a DB.
- `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=false` → **not** enabled; the guard refuses to boot. The refusal is the
  fail-closed asymmetry D4 exists for and it gets its own RED test.

#### Pseudo-code / Signatures

```pseudocode
export class BootConfigError extends Error {
  readonly name = 'BootConfigError'
  readonly variable: string
}

export type BootEnvironment =
  | { readonly mode: 'persistent'; readonly pgUri: string }
  | { readonly mode: 'ephemeral' }

export function validateBootEnvironment(env: NodeJS.ProcessEnv): BootEnvironment
  raw = env['LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE']
  if raw === 'true' or raw === '1':
      return { mode: 'ephemeral' }
  result = PersistentEnvSchema.safeParse(env)
  if not result.success:
      throw new BootConfigError(MISSING_PG_URI_MESSAGE, 'LOOPKNOWLEDGE_PG_URI')
  return { mode: 'persistent', pgUri: result.data.LOOPKNOWLEDGE_PG_URI }

# Examples
input:  {}                                                   -> throws BootConfigError('LOOPKNOWLEDGE_PG_URI is not set. …')
input:  { LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'true' } -> { mode: 'ephemeral' }
input:  { LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE: 'yes' }  -> throws BootConfigError (fail-closed)
input:  { LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/d' }       -> { mode: 'persistent', pgUri: 'postgresql://u:p@h:5432/d' }
input:  { LOOPKNOWLEDGE_PG_URI: 'postgresql://u:p@h:5432/d\n' }     -> { mode: 'persistent', pgUri: 'postgresql://u:p@h:5432/d' }   # EC-3 trimmed
input:  { LOOPKNOWLEDGE_PG_URI: 'not-a-uri' }                       -> throws BootConfigError (shape message)
```

#### Tasks

1. Write `packages/api/src/server/shared/env-guard.test.ts` with the nine RED cases below — run it, confirm
   every case fails (the module does not exist yet).
2. Create `packages/api/src/server/shared/env-guard.ts` with `BootConfigError`, `BootEnvironment`, the
   `PersistentEnvSchema`, and `validateBootEnvironment`.
3. Export the exact message as a named constant so T3.1 can import and assert it rather than duplicating the
   string (single source of truth — Unbreakable Rule 12/DRY).
4. Run the unit suite; confirm GREEN.
5. Refactor: confirm the file is under 120 LoC and has no import other than `zod`.

#### TDD

```
RED:     validateBootEnvironment_throws_BootConfigError_when_pg_uri_absent() — asserts error is instanceof BootConfigError AND message === MISSING_PG_URI_MESSAGE (exact, not substring) AND error.variable === 'LOOPKNOWLEDGE_PG_URI'
RED:     validateBootEnvironment_throws_when_pg_uri_is_empty_string() — asserts the same typed error for LOOPKNOWLEDGE_PG_URI=''
RED:     validateBootEnvironment_throws_shape_error_when_pg_uri_is_not_a_postgres_url() — input 'mysql://x', asserts BootConfigError whose message names the accepted postgres:// / postgresql:// prefixes
RED:     validateBootEnvironment_returns_ephemeral_when_flag_is_literal_true() — asserts { mode: 'ephemeral' } for 'true' and for '1'
RED:     validateBootEnvironment_fails_closed_on_flag_typo() — inputs 'True', 'yes', 'false', ' true' each assert BootConfigError is thrown (the flag did NOT enable the mode)
RED:     validateBootEnvironment_returns_persistent_with_the_uri_when_set() — asserts { mode: 'persistent', pgUri: <input> }
RED:     validateBootEnvironment_trims_a_trailing_newline_from_the_uri() — input 'postgresql://u:p@h:5432/d\n', asserts { mode:'persistent', pgUri: 'postgresql://u:p@h:5432/d' } (EC-3 — the returned value is trimmed, not merely accepted)
RED:     validateBootEnvironment_trims_leading_whitespace_from_the_uri() — input '  postgresql://u:p@h:5432/d', asserts the same trimmed result rather than a confusing shape error (EC-3)
RED:     validateBootEnvironment_never_echoes_the_uri_value_in_the_error() — input { LOOPKNOWLEDGE_PG_URI: 'mysql://user:hunter2@h:3306/d' }, asserts the thrown BootConfigError's message does NOT contain 'hunter2' AND does not contain the full input value, AND that JSON.stringify(error) contains no 'hunter2' (EC-12 — the credential must never reach the log sink this plan makes durable)
GREEN:   Implement env-guard.ts — the zod schema with the trim transform, exact-match flag parse, discriminated return, typed error
REFACTOR: Extract MISSING_PG_URI_MESSAGE and MALFORMED_PG_URI_MESSAGE as exported constants; no other cleanup expected
VERIFY:  pnpm --filter looprag-api test -- src/server/shared/env-guard.test.ts
```

#### Concurrency tests

(none — single-threaded)

`validateBootEnvironment` is a synchronous pure function over a plain object. It holds no state, opens no
handle, and is called exactly once per process before any async work begins.

#### Acceptance Criteria

- [ ] `packages/api/src/server/shared/env-guard.ts` exists and imports nothing but `zod`
      (`grep -c "^import" packages/api/src/server/shared/env-guard.ts` returns 1)
- [ ] All nine RED tests pass — `pnpm --filter looprag-api test -- src/server/shared/env-guard.test.ts` exits 0; each negative test asserts the **exact** message string, not a regex fragment
      (`.claude/rules/testing.md` § 4.1)
- [ ] The returned `pgUri` is trimmed (EC-3) — asserted by the two whitespace cases
- [ ] No message and no error field contains the value of `LOOPKNOWLEDGE_PG_URI` (EC-12) — asserted by
      `validateBootEnvironment_never_echoes_the_uri_value_in_the_error()`, and by
      `grep -c "issues" packages/api/src/server/shared/env-guard.ts` returning 0 (zod issues are never
      spread into the thrown error)
- [ ] The module's docstring states the scope boundary — persistence configuration only, `PORT` explicitly
      not validated (EC-16)
- [ ] `BootConfigError` is exported and carries a `variable` field
- [ ] No `process.exit` and no `process.env` appear anywhere in the module
      (`grep -c "process\." packages/api/src/server/shared/env-guard.ts` returns 0)
- [ ] Pass: complexity — `validateBootEnvironment` has cyclomatic complexity ≤ 5
- [ ] Pass: lint — `pnpm --filter looprag-api lint` zero warnings
- [ ] Pass: size — `env-guard.ts` ≤ 120 lines (well under the 500-line budget in `.claude/rules/architecture.md`)

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test` green
- [ ] `pnpm --filter looprag-api typecheck` zero errors
- [ ] `pnpm --filter looprag-api lint` zero warnings
- [ ] File-size budget respected (per `.claude/rules/architecture.md`)
- [ ] No new dependency added — `git diff packages/api/package.json` shows no change to `dependencies`

---

### T1.2 — Promote ADR 0008 from the draft, recording the two divergences

#### Objective

Write `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md`, superseding the draft at
`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`, with the `NODE_ENV`
rejection, the refutation of DoD bullet 3, and the production-marker decision recorded explicitly.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Creates one ADR file in the repository's canonical ADR directory, numbered 0008
(the next free number — `.claude/knowledge-base/adrs/` currently ends at `0007-contrato-de-optional-dependencies.md`),
and marks the `system-design-output/` draft as superseded by reference.

**Why it is necessary now.** DoD bullet 5 of milestone M1 requires it, and the ADR is not a formality here:
it is the only place where two *rejections* are recorded — Option A of the draft (`NODE_ENV` gating, D4/D6)
and DoD bullet 3 (queue in readiness, refuted by the discover and struck through in `ROADMAP-v9.md`). A
future reader who finds only the code will see a flag and a 503 and will not know that both alternatives were
measured and refused. Writing it in Phase 1, beside the code that implements the decision, is what keeps the
record honest (Unbreakable Rule 3).

#### Evidence

- `system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md` — the draft being promoted;
  its Option A proposes `NODE_ENV != production`.
- `Blueprint §"Cross-cutting Comparison"` — the row "Gates degraded mode on `NODE_ENV`?" reads "0 of 18 peers
  do", which is the measurement that rejects Option A.
- `ROADMAP-v9.md` M1 DoD bullet 3 — struck through with the refutation and its evidence, plus the amendment
  block dated 2026-07-26.
- `.claude/knowledge-base/audits/2026-07-25-system-design.md` — findings EST-1, SIS-2, TRD-11 that this ADR
  closes.
- `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md` — the existing ADR immediately
  preceding this one, establishing the numbering and the house format.

#### Files to edit

```
.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md (NEW) — the promoted decision record
```

#### Deep file dependency analysis

- `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` (NEW). No code imports an ADR; the
  dependents are human and process: `/review`'s cross-validation agent checks that plan ADRs are recorded,
  and `.claude/rules/audit-trail-rotation.md` lists `knowledge-base/adrs/` under "What NEVER rotates", so
  this file is permanent. The draft under `system-design-output/` is **not deleted** — it is the audit
  artifact of the run that produced it; the new ADR references it as its input.

#### Deep Dives

Required content, mapped to the plan's own ADRs so the two documents cannot drift:

- **Status:** Accepted, 2026-07-26. **Supersedes:** the draft (by path reference).
- **Context:** EST-1 / SIS-2 / TRD-11, and the one-line statement of the silent-loss path with its
  `file:line` anchors.
- **Decision:** D1 (placement), D2 (zod), D3 (throw + single exit), D4 (opt-in name + fail-closed parsing),
  D5 (readiness 503 with `db:'ephemeral'`, liveness unchanged, `db:'skipped'` preserved).
- **Rejected — Option A of the draft (`NODE_ENV != production`):** with the 0/18 measurement and the
  fail-open argument from D6.
- **Rejected — DoD bullet 3 (queue in readiness):** with the 0/18 multi-dependency measurement and the
  pointer to the circuit breaker already implemented at `packages/api/src/server/queue/queue.ts:134-147`.
- **Rejected — production-marker refusal of the opt-in:** the full D6 reasoning, including the liveness-restart
  alternative and why it loops.
- **Non-goal, recorded explicitly (EC-11):** `packages/api/src/worker.ts:794-800` exits 1 without a pool **or**
  a queue and deliberately does **not** honor the ephemeral opt-in. A worker with no database has no jobs
  table to consume and nothing to write to, so an ephemeral worker is not a degraded mode — it is a no-op
  process. The asymmetry between the two entrypoints is intentional; the obvious "consistency" refactor that
  extends the opt-in to the worker would be a regression. One line in the ADR prevents it.
- **Consequences:** the deploy-dev gate now fails loudly on an accidental ephemeral deploy; the OpenAPI enum
  widens; `smoke.sh` is deleted (D7).

#### Tasks

1. Read the draft ADR and the two audit findings in full; list every claim the draft makes that the discover
   contradicted.
2. Write `0008-boot-refuses-without-postgres.md` following the format of
   `.claude/knowledge-base/adrs/0007-contrato-de-optional-dependencies.md`.
3. Add the three "Rejected" subsections with their measurements.
4. Cross-check every `file:line` cited in the ADR resolves (`git grep -n` each anchor).

#### TDD

```
RED:     documentation task — no executable test. The verifiable gate is the citation check below.
GREEN:   ADR file exists at .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md
REFACTOR: None expected
VERIFY:  test -f .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md && \
         for p in $(grep -oE '`[a-zA-Z0-9_./-]+\.(ts|sh|md|json):?[0-9-]*`' .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md | tr -d '`' | cut -d: -f1 | sort -u); do test -e "$p" || echo "MISSING $p"; done
```

This task is documentation, so it carries no RED unit test — the falsifiable check is that every path cited
in the ADR resolves on disk, which the VERIFY command above executes and which mirrors the
fabricated-citation hard cap in `.claude/rules/plan-confidence-golden-rule.md`.

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria

- [ ] `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` exists
- [ ] It names the draft it supersedes by full path — `grep -c "system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md" .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` returns ≥ 1
- [ ] It contains a "Rejected" subsection for each of: `NODE_ENV` gating, queue-in-readiness, production-marker refusal
- [ ] Every `file:line` cited in it resolves (VERIFY command prints no `MISSING`)
- [ ] It states the 0-of-18 measurements with the blueprint as their source — `grep -c "0 of 18\|0/18" .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` returns ≥ 2
- [ ] Pass: size — `wc -l .claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md` returns ≤ 250

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] Citation check emits no `MISSING` line
- [ ] `ROADMAP-v9.md` M1 DoD bullet 5 is satisfiable by pointing at this file
- [ ] No source file was modified by this task (`git diff --name-only` shows only the new ADR)

---

### T1.3 — Wire the guard as the first statement of the boot path, with one top-level catch

#### Objective

Call `validateBootEnvironment(process.env)` as the first statement inside the entrypoint block of
`packages/api/src/server.ts`, before any `Pool` or `PgBoss` is constructed; emit the ephemeral banner or the
refusal through `createJsonLogger`; exit 1 from a single top-level handler.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Restructures the entrypoint block into an async `bootServer()` function whose first
statement is the guard, with a single `.catch` that logs the typed error as structured JSON and calls
`process.exit(1)`. The existing `resolvePool` / `resolveQueue` calls keep their signatures but receive a
logger-backed `warn` instead of `console.warn`.

**Why it is necessary now.** This is the task that makes the milestone true: the validator from T1.1 is inert
until something calls it. Placing the call *before* `resolvePool` and `resolveQueue` is load-bearing, not
cosmetic — `.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202` only asserts truthiness and
`.claude/knowledge-base/references/pg-boss/src/db.ts:30` hands the config to `new pg.Pool()`, which falls
back to libpq localhost defaults, so a client constructed before validation can silently connect to a phantom
database (D2). The single-catch structure and the structured sink are D3 and
`Blueprint §"ADRs"` D5 — `console.warn` on stderr is the output container platforms most reliably discard,
which is why EST-1/SIS-2 rated this high-risk in the first place.

#### Evidence

- `packages/api/src/server.ts:83-90` — the entrypoint block today: `resolvePool` is called with
  `warn: (msg) => console.warn(msg)` and nothing validates first.
- `packages/api/src/server.ts:105-118` — `await queue.start()` and `ensureQueues(queue)` already run at
  top-level await inside the block, so converting to an async function with a `.catch` is a structural
  refactor, not a semantic one.
- `packages/api/src/server/shared/logger.ts:33` — `createJsonLogger(sink?)` exists and already emits
  `{level, msg, ...obj}` JSON lines; `packages/api/src/server/app.ts:463` already uses it for request logging.
- `.claude/knowledge-base/references/superglue/packages/core/index.ts:7-20` — the exact structure being
  copied: validate first, then open resources, with one root `.catch` that prints and exits.
- `.claude/knowledge-base/references/composio/ts/packages/core/src/errors/ComposioError.ts:295-298` — the peer
  that deprecated exiting from inside a validator, supporting D3.
- `packages/api/src/worker.ts:794-800` — the sibling entrypoint that already refuses and exits 1; this task
  brings the HTTP entrypoint to parity.

#### Files to edit

```
packages/api/src/server.ts — wrap the boot block in bootServer(); call validateBootEnvironment first; route warn through createJsonLogger; single .catch → structured error log + process.exitCode = 1 (NOT process.exit — EC-1)
packages/api/package.json — change "start" to load the repo-root .env like its sibling scripts already do (EC-2)
```

#### Deep file dependency analysis

- `packages/api/src/server.ts` (211 LoC, `24cdd584`). Today it exports `resolvePool` and `ResolvePoolDeps`,
  and runs its boot sequence inside the `import.meta.url === file://argv[1]` guard. T1.3 changes **only
  the code inside that guard**; the exported `resolvePool` and its `ResolvePoolDeps` interface are untouched,
  which is why `packages/api/src/server.test.ts` needs no edit and why
  `packages/api/src/worker.ts:792` (which injects `resolvePool` through its `modules` seam) is unaffected.
  Downstream: the built `dist/server.js` is the Docker `CMD`, so the exit-code change is observed by the
  container runtime; `scripts/deploy-dev.sh:56-58` observes the readiness consequence in Phase 2, not here.
- Import added: `./server/shared/env-guard.js` and `./server/shared/logger.js`. Both are inner modules of the
  same package; the entrypoint is the composition root, so importing inward is the correct direction per
  `.claude/rules/architecture.md` § 1.

#### Deep Dives

**Structure after the change (inside the entrypoint guard):**

```
async function bootServer(): Promise<void> {
  const logger = createJsonLogger();
  const bootEnv = validateBootEnvironment(process.env);   // FIRST statement — before any client
  if (bootEnv.mode === 'ephemeral') logger.warn({ mode: 'ephemeral', persistence: false }, EPHEMERAL_BANNER);
  const warn = (msg: string): void => logger.warn({ component: 'boot' }, msg);
  const pool = resolvePool({ env: process.env, warn });
  const queue = resolveQueue({ env: process.env, warn });
  ...everything currently in the block, unchanged...
}
bootServer().catch((error: unknown) => {
  const logger = createJsonLogger();
  if (error instanceof BootConfigError) {
    logger.error({ variable: error.variable }, error.message);
  } else {
    // EC-12 + EC-15: keep the stack (diagnosability) but redact any credential the
    // dependency embedded in its own message. NOT String(error) — that drops the stack.
    const e = error as { message?: string; stack?: string };
    logger.error(
      { stack: redactUri(e.stack ?? ''), err: redactUri(e.message ?? String(error)) },
      'boot failed',
    );
  }
  process.exitCode = 1;   // NOT process.exit(1) — see EC-1 below
});

// EC-12 — one-liner, colocated in server.ts (rung 5 of the parsimony ladder: it is one
// line, not a module). Replaces the userinfo of any postgres URI with '***'.
const redactUri = (s: string): string => s.replace(/(postgres(?:ql)?:\/\/)[^@\s]*@/gi, '$1***@');
```

**Why `process.exitCode` and never `process.exit` (EC-1 — the single most important line in this task).**
`createJsonLogger`'s default sink is `console.log` (`packages/api/src/server/shared/logger.ts:33`). When stdout
is a **pipe** rather than a TTY — Docker, Kubernetes, CI, and the `spawn()` in T3.1 are all pipes — Node's
stdout writes are asynchronous, and `process.exit()` terminates immediately, **discarding buffered writes**.
Calling `process.exit(1)` here would therefore drop the refusal message in exactly the containerized context
that made EST-1/SIS-2 high-risk in the first place: the whole finding is "`console.warn` gets discarded by
container platforms", and a fix whose own error line gets discarded reproduces that defect one layer over
(Unbreakable Rule 3 — say so rather than ship it). Assigning `process.exitCode` lets the event loop drain and
the process exit naturally with the same status; nothing is left running after the boot throw, because the
guard fires before any listener, pool, or queue is opened. It also removes a real flake from T3.1 case (a),
which asserts on that stdout line.

**Why the fallback branch keeps the stack and redacts the URI (EC-15 + EC-12).** The obvious
`logger.error({ err: String(error) }, 'boot failed')` fails on both lenses at once. It **drops the stack**:
`String(error)` yields `"Error: connect ECONNREFUSED 127.0.0.1:5432"` and nothing else, whereas today the
same failure surfaces as an unhandled rejection that Node prints *with* a stack — so a plan whose thesis is
"an unobserved failure is the dangerous one" would ship a strict regression in diagnosability on the very
path its own `## Failure scenarios` routes `queue.start()` / `ensureQueues()` errors into. And it can
**leak a credential**: a `pg` / `pg-boss` bootstrap error can embed the connection configuration, and this
plan deliberately makes stdout a durable, scraped sink — which turns a transient stderr trace nobody
ingests into a password written to the log store. The fix is one line of redaction plus keeping
`error.stack`; both are pinned by acceptance criteria below and by the T3.1 queue-failure case.

**Invariants.**

- The guard block condition `import.meta.url === \`file://${process.argv[1] ?? ''}\`` is preserved verbatim,
  so importing `server.ts` in a unit test still does not boot a server (this is the invariant recorded in
  `## Baseline Context`).
- `resolvePool`'s exported signature and never-throws contract are unchanged (D1).
- `process.exit(` appears **zero** times in the file; the failure status is set via `process.exitCode` (EC-1).
- The guard runs before `new Pool(...)` and before `new PgBoss(...)` — verifiable by line order.
- **No log record emitted by the boot path contains the value of `LOOPKNOWLEDGE_PG_URI` (EC-12).** The
  `BootConfigError` branch logs `error.variable` (a *name*) and `error.message` (which T1.1 guarantees is
  value-free). The fallback branch passes both `message` and `stack` through `redactUri()`. `String(error)`
  is not used anywhere in the handler.
- **The fallback branch preserves `error.stack` (EC-15).** Losing it would make a `queue.start()` /
  `ensureQueues()` boot failure less diagnosable than it is today, which contradicts the milestone's thesis.
- **The `.catch` is boot-scoped, not process-scoped (EC-10).** It covers the guard, `queue.start()`,
  `ensureQueues()` and `queue.work()` registration, because `bootServer()` resolves once `serve()` returns. It
  does **not** cover later throws from the webhook reconciler interval
  (`packages/api/src/server.ts:135-149`) or from a delivery handler — that is pre-existing behaviour, unchanged
  here. Adding a global `unhandledRejection` handler is a different concern with its own failure modes and is
  out of scope (Unbreakable Rule 11). Stated so no reviewer reads the new handler as global coverage.

**Edge cases.**

- Ephemeral mode with a queue: `resolveQueue` returns `undefined` (no URI), so the existing
  `if (queue !== undefined)` branches are skipped and ingest endpoints keep returning their existing
  `503 queue_unavailable` — no new code path.
- Ephemeral mode with a URI present: `resolvePool` returns a real `Pool`. The banner still fires, and the
  readiness verdict (Phase 2) is driven by `bootEnv.mode`, not by pool presence — this is deliberate and gets
  an explicit test in T2.2, because it is the case where "ephemeral" and "has a pool" disagree.
- A throw from `queue.start()` (Postgres unreachable) now lands in the same `.catch` and exits 1 with a
  structured record, where today it produces an unhandled rejection. The routed failure is a strict improvement and is
  covered by a `## Failure scenarios` row.

#### Tasks

1. Extract the entrypoint block body into `async function bootServer()` with no behavioural change; run the
   suite to confirm nothing moved.
2. Insert `const bootEnv = validateBootEnvironment(process.env);` as the first statement of `bootServer`.
3. Build the logger once and replace both `warn: (msg) => console.warn(msg)` call sites with the
   logger-backed `warn`.
4. Emit the ephemeral banner when `bootEnv.mode === 'ephemeral'`.
5. Add the single `bootServer().catch(...)` handler with the `BootConfigError` branch and `process.exitCode = 1`
   (EC-1 — never `process.exit`).
6. Confirm by reading the diff that no `new Pool` / `new PgBoss` construction precedes the guard call.
7. **(EC-2)** Change `packages/api/package.json`'s `start` script from `tsx src/server.ts` to
   `node --env-file-if-exists=../../.env --import tsx src/server.ts`, matching the convention its siblings
   `dogfood-run` and `eval:v8-m4-cost` already use. Without this, every developer who keeps `LOOPKNOWLEDGE_PG_URI`
   in the repo-root `.env` — the convention those two scripts encode — has `pnpm start` refuse to boot on the
   first run after this merges, which is precisely M1's declared top risk 1. The `-if-exists` variant is used
   so a missing `.env` is not itself a boot failure; Node 22 is already the declared runtime
   (`.github/workflows/ci.yml`).
8. Manually verify: with `LOOPKNOWLEDGE_PG_URI` present only in the repo-root `.env` and **not** exported,
   `pnpm --filter looprag-api start` boots and serves; with the variable removed from `.env` too, it
   refuses with the typed message.

#### TDD

```
RED:     (process-level behaviour — the executable RED test for this task lives in T3.1 boot_without_pg_uri_and_without_opt_in_exits_1_with_typed_message(), which spawns the real entrypoint and asserts exit code 1 + the exact BootConfigError message on stdout as a JSON log line)
RED:     server_entrypoint_calls_validate_before_constructing_any_client() — a static assertion test in packages/api/src/server.test.ts: read the file source, assert the index of 'validateBootEnvironment(' is less than the index of both 'resolvePool({' and 'resolveQueue({'
RED:     server_entrypoint_never_calls_process_exit() — asserts the file contains ZERO occurrences of 'process.exit(' AND at least one 'process.exitCode' (EC-1 — pins the flush-safe exit; a future "cleanup" back to process.exit would silently truncate the refusal on a pipe)
RED:     start_script_loads_the_repo_root_env_file() — reads packages/api/package.json, asserts pkg.scripts.start contains '--env-file-if-exists=../../.env' (EC-2 — pins the local-dev flow that this milestone would otherwise break)
RED:     boot_catch_redacts_credentials_and_keeps_the_stack() — a unit test over the extracted redactUri helper plus a static assertion that 'String(error)' does NOT appear in server.ts and 'stack' DOES: redactUri('Error: connect to postgres://u:hunter2@h:5432/d failed') returns a string containing '***@' and NOT containing 'hunter2' (EC-12 + EC-15)
GREEN:   Implement the bootServer() restructure + guard call + logger routing + single .catch + redactUri + the start-script change
REFACTOR: Verify server.ts stays under the 500-line budget (211 today, expected ~240 after)
VERIFY:  pnpm --filter looprag-api test -- src/server.test.ts
```

The three static-source assertions are genuine executable RED tests, not prose: they fail today (the string
`validateBootEnvironment(` does not appear in the file) and they pin the invariants that a future refactor
is most likely to break silently — ordering, flush-safe exit, and the no-`String(error)` rule. The
behavioural proof is T3.1.

**On testing structure rather than behavior (EC-18 — a recorded exception, not an oversight).**
`.claude/rules/testing.md` § 6 names "tests asserting on internal structure" as an anti-pattern, and
`server_entrypoint_calls_validate_before_constructing_any_client()` does exactly that: it reads the file and
compares string indices. The exception is taken deliberately and is bounded: (i) these assertions fail today,
so they are real RED tests, not tautologies; (ii) they pin *ordering* and *exit mechanism*, two properties
with no in-process observable — the module boots a server only when it is `argv[1]`, so no unit test can
reach the boot block at all; (iii) the behavioural proof exists and is required — T3.1 case (a) proves the
runtime consequence, and EC-6's `no Pool constructed` case proves the runtime *order* rather than the text
order. The structure tests are a cheap tripwire in front of a costly real test, not a substitute for it.
Recorded here so `/review` does not re-litigate it as an unnoticed rule violation.

#### Concurrency tests

Cancellation propagation (shutdown) — assert that the existing setupGracefulDrain wiring still receives
every drainable after the restructure: extend the T3.1 integration case (c) to send SIGTERM to the spawned
persistent-mode process and assert it exits 0 within the 30s SHUTDOWN_DEADLINE_MS, proving the drain path
survived being moved inside bootServer().

This task moves `await`-bearing code (`queue.start()`, `ensureQueues`, `serve`) into a new async function and
registers a new top-level rejection handler, so the shutdown-ordering invariant at
`packages/api/src/server.ts:150-205` is exactly what a careless restructure would break. A single-threaded
unit test cannot observe it; the SIGTERM case can.

#### Acceptance Criteria

- [ ] `validateBootEnvironment(` appears in `packages/api/src/server.ts` before any `resolvePool(` /
      `resolveQueue(` / `new Pool` / `new PgBoss` (asserted by the static test)
- [ ] `process.exit(` appears **zero** times in `packages/api/src/server.ts`; the failure status is set via
      `process.exitCode` (EC-1)
- [ ] `packages/api/package.json`'s `start` script loads the repo-root `.env` (EC-2), and the manual
      verification in task step 8 was performed and recorded
- [ ] `console.warn` no longer appears in the boot path (`grep -c 'console.warn' packages/api/src/server.ts`
      returns 0)
- [ ] `String(error)` appears **zero** times in the `.catch` handler and the fallback branch logs a `stack`
      field (`grep -c 'String(error)' packages/api/src/server.ts` returns 0) — EC-15
- [ ] Every log call in the `.catch` handler routes its message and stack through `redactUri` (EC-12);
      `redactUri('postgres://u:hunter2@h:5432/d')` returns a string not containing `hunter2`, pinned by
      `boot_catch_redacts_credentials_and_keeps_the_stack()`
- [ ] The `import.meta.url === \`file://...\`` guard is unchanged
- [ ] `packages/api/src/server.test.ts`'s three pre-existing `resolvePool` tests still pass **unmodified**
      (`git diff` shows only additions to that file)
- [ ] Pass: complexity — `bootServer` cyclomatic complexity ≤ 10
- [ ] Pass: lint — `pnpm --filter looprag-api lint` reports 0 warnings
- [ ] Pass: size — `packages/api/src/server.ts` ≤ 500 lines

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test` green
- [ ] `pnpm --filter looprag-api typecheck` zero errors
- [ ] `pnpm --filter looprag-api lint` zero warnings
- [ ] File-size budget respected
- [ ] Manual check: `LOOPKNOWLEDGE_PG_URI= node --import tsx packages/api/src/server.ts` prints one JSON line and
      exits 1

---

## Phase 2: Readiness honesty — `db:'ephemeral'` answers 503

**Objective:** the readiness probe distinguishes "no DB dependency declared" (test double, 200 `skipped`)
from "running without persistence" (ephemeral, 503 `ephemeral`), while liveness stays 200 unconditionally.

### T2.1 — Teach `healthz.ts` the `ephemeral` verdict

#### Objective

Add `'ephemeral'` to the `checks.db` enum and an optional `ephemeral` flag to `registerReadyzRoute`, so that
when the flag is set the route answers `503 {status:'not_ready', checks:{db:'ephemeral'}}` without consulting
any probe.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Widens one zod enum in the response schema and adds one early-return branch to the
readiness handler, guarded by a new optional boolean parameter.

**Why it is necessary now.** DoD bullet 2 of M1 lives here, and the Kubernetes normative source is explicit
that a strict back-end dependency must be reflected in readiness "to avoid directing traffic to Pods that can
only respond with error messages" (D5). Doing it before T2.2 is required because the composition root cannot
pass a verdict the handler does not understand. The branch is placed *before* the `dbProbe` race so that
ephemeral mode never pays the 2s timeout and never depends on whether a pool happened to be injected — the
mode is a property of the boot decision, not of the pool.

#### Evidence

- `packages/api/src/server/handlers/healthz.ts:65-68` — today `dbProbe === undefined` returns
  `200 {status:'ready', checks:{db:'skipped'}}`; the comment at `healthz.ts:9-10` states the rationale
  ("In-memory mode (no probe) is ready (nothing to depend on)") that this task falsifies for the boot-mode
  case while preserving it for the test-double case.
- `packages/api/src/server/handlers/healthz.ts:37` — `READY_DB_TIMEOUT_MS = 2_000`, the in-handler probe
  timeout that must survive.
- `packages/api/src/server/handlers/healthz.ts:41-44` — `readySchema` with
  `db: z.enum(['ok','fail','skipped'])`, the enum being widened.
- `packages/api/src/server/handlers/healthz.test.ts` — existing co-located assertions for `ok` / `fail` /
  `skipped` that must keep passing.
- https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/ — the normative basis.

#### Files to edit

```
packages/api/src/server/handlers/healthz.ts — widen the db enum to include 'ephemeral'; add optional ephemeral param; early-return 503 before the probe race
packages/api/src/server/handlers/healthz.test.ts — RED tests added first (TDD)
```

#### Deep file dependency analysis

- `packages/api/src/server/handlers/healthz.ts` (82 LoC, `ba4d58b5`). Registers both health routes through
  `app.openapi(createRoute(...))`, so `readySchema` is also the published OpenAPI response schema. Adding an
  enum member widens the published contract additively. The signature change is
  `registerReadyzRoute(app, dbProbe?)` → `registerReadyzRoute(app, dbProbe?, ephemeral?)`; because the new
  parameter is optional and last, the single production caller at `packages/api/src/server/app.ts:474` and
  every test call site keep compiling unchanged until T2.2 opts in. The module must keep not importing `pg`
  (`.claude/rules/architecture.md` § 2).
- `packages/api/src/server/handlers/healthz.test.ts` (57 LoC). Gains new cases; existing ones are not edited.

#### Deep Dives

**Handler order after the change:**

1. `if (ephemeral === true)` → `c.json({status:'not_ready', checks:{db:'ephemeral'}}, 503)` — before anything
   else, so no probe runs and no timeout is paid.
2. `if (dbProbe === undefined)` → existing `200 {status:'ready', checks:{db:'skipped'}}` — **unchanged**.
3. `Promise.race([dbProbe(), timeout])` → existing `200 ok` / `503 fail` — **unchanged**.

**Invariants.**

- `/v1/healthz` (liveness) is not touched at all; it stays an unconditional 200 that never reads the DB.
- `READY_DB_TIMEOUT_MS` and its `Promise.race` survive verbatim.
- `checks.db` remains a closed enum — the widening is additive, and the three pre-existing values keep their
  exact semantics.

**Edge cases.**

- `ephemeral === true` **and** a `dbProbe` present (possible when both the URI and the flag are set, per
  T1.1's edge case): ephemeral wins, and no probe runs. The precedence is asserted explicitly, because the alternative
  reading ("we have a DB, so report ready") is exactly the ambiguity that would re-open the silent-loss path.
- `ephemeral === false` explicitly passed: identical to omitting it.

#### Pseudo-code / Signatures

```pseudocode
export function registerReadyzRoute(app: OpenAPIHono, dbProbe?: () => Promise<void>, ephemeral?: boolean): void
  app.openapi(readyzRoute, async (c) =>
    if ephemeral === true:
        return c.json({ status: 'not_ready', checks: { db: 'ephemeral' } }, 503)
    if dbProbe === undefined:
        return c.json({ status: 'ready',     checks: { db: 'skipped'   } }, 200)
    try   race(dbProbe(), timeout(2000)) -> c.json({ status:'ready',     checks:{db:'ok'}   }, 200)
    catch                                -> c.json({ status:'not_ready', checks:{db:'fail'} }, 503)
  )

# Examples
call: (app)                          GET /v1/healthz/ready -> 200 {"status":"ready","checks":{"db":"skipped"}}
call: (app, probeOk)                 GET /v1/healthz/ready -> 200 {"status":"ready","checks":{"db":"ok"}}
call: (app, probeThrows)             GET /v1/healthz/ready -> 503 {"status":"not_ready","checks":{"db":"fail"}}
call: (app, probeOk, true)           GET /v1/healthz/ready -> 503 {"status":"not_ready","checks":{"db":"ephemeral"}}
```

#### Tasks

1. Add the four RED cases to `packages/api/src/server/handlers/healthz.test.ts`; run and confirm they fail.
2. Widen `readySchema`'s `db` enum with `'ephemeral'`.
3. Add the optional third parameter and the early-return branch.
4. Run the suite; confirm the pre-existing cases are still green and the new ones pass.
5. Refactor: confirm `healthz.ts` stays under 100 LoC and still has no `pg` import.

#### TDD

```
RED:     readyz_returns_503_ephemeral_when_ephemeral_flag_is_set() — asserts status 503 AND body deep-equals {status:'not_ready', checks:{db:'ephemeral'}}
RED:     readyz_ephemeral_wins_over_a_healthy_db_probe() — passes a probe that resolves AND ephemeral=true; asserts 503 db:'ephemeral' AND that the probe spy was NEVER called
RED:     readyz_still_returns_200_skipped_when_no_probe_and_not_ephemeral() — regression pin for the test-double path (D1)
RED:     healthz_liveness_stays_200_in_ephemeral_mode() — asserts GET /v1/healthz is 200 {status:'ok'} with ephemeral=true
GREEN:   Widen the enum; add the optional param and the early-return branch
REFACTOR: Update the module docstring at healthz.ts:1-16 so the "In-memory mode (no probe) is ready" comment states the ephemeral exception
VERIFY:  pnpm --filter looprag-api test -- src/server/handlers/healthz.test.ts
```

#### Concurrency tests

Happens-before observation — readyz_ephemeral_wins_over_a_healthy_db_probe() asserts the probe spy call
count is exactly 0, proving the early return short-circuits BEFORE the Promise.race is constructed. The short-circuit is
the race-adjacent invariant of this task: the ephemeral branch must not leave a dangling 2s timer or an
unawaited probe promise.

The handler contains a `Promise.race` with a `setTimeout`, so a branch inserted above it can leave an
orphaned timer if placed carelessly. The spy-call-count assertion is the observable proof it does not.

#### Acceptance Criteria

- [ ] `readySchema`'s `db` enum contains exactly `['ok','fail','skipped','ephemeral']`
- [ ] All four new tests pass; all pre-existing `healthz.test.ts` tests pass **unmodified**
- [ ] `grep -c "from 'pg'" packages/api/src/server/handlers/healthz.ts` returns 0 (DIP preserved,
      `.claude/rules/architecture.md` § 2)
- [ ] The `/v1/healthz` liveness route is byte-identical in the diff
- [ ] `READY_DB_TIMEOUT_MS` and the `Promise.race` are unchanged in the diff
- [ ] Pass: complexity — the `registerReadyzRoute` handler has cyclomatic complexity ≤ 10
- [ ] Pass: lint — `pnpm --filter looprag-api lint` reports 0 warnings
- [ ] Pass: size — `healthz.ts` ≤ 100 lines

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test` green
- [ ] `pnpm --filter looprag-api typecheck` zero errors
- [ ] `pnpm --filter looprag-api lint` zero warnings
- [ ] File-size budget respected

---

### T2.2 — Thread the ephemeral verdict through `createApp` and pin the three readiness bodies

#### Objective

Add `ephemeral?: boolean` to `CreateAppOptions`, pass it to `registerReadyzRoute`, have `server.ts` supply
`bootEnv.mode === 'ephemeral'`, and add a contract test that pins all four readiness responses over real HTTP.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Adds one optional field to the composition-root options object, threads it one level
down to the health route registration, sets it from the boot decision in the entrypoint, and adds a contract
test that exercises the responses through the actual Hono app rather than through the handler function.

**Why it is necessary now.** T2.1 gave the handler the capability; without this task nothing ever passes the
flag, and the feature would be dead code that `/code-quality` would flag as an orphan export. Threading it
through `createApp` — rather than having the handler read `process.env` — is what keeps the DIP boundary
recorded in `## Baseline Context § Architecture boundaries affected` intact: the handler receives a decision,
it does not make one. The contract test is the second pillar of the wiring triad for this milestone's
readiness half.

#### Evidence

- `packages/api/src/server/app.ts:133` — `readonly dbProbe?: () => Promise<void>;` in `CreateAppOptions`, the
  existing precedent for an injected readiness input.
- `packages/api/src/server/app.ts:469-474` — where `dbProbe` is derived and `registerReadyzRoute(app, dbProbe)`
  is called; the single line this task extends.
- `packages/api/src/server.ts:96` — `const app = createApp(opts);`, where the new option is supplied.
- 211 of 221 `createApp(` call sites pass no options at all (`Blueprint §"ADRs"` D1), so the new field must be
  optional with a default of `false`.
- `packages/api/vitest.contract.config.ts:8` — contract tests are discovered at
  `tests/contract/**/*.contract.test.ts`; the new file's path matches.

#### Files to edit

```
packages/api/src/server/app.ts — add ephemeral?: boolean to CreateAppOptions; pass it to registerReadyzRoute
packages/api/src/server.ts — supply ephemeral: bootEnv.mode === 'ephemeral' in the createApp options object
packages/api/tests/contract/healthz-ephemeral.contract.test.ts (NEW) — RED contract tests over app.request()
```

#### Deep file dependency analysis

- `packages/api/src/server/app.ts` (720 LoC, `ba4d58b5`). Already over the 500-line budget; this task adds
  ~4 lines (one interface field with its docstring, one argument). It must not gain any new responsibility —
  the boolean is passed through, never interpreted. Callers: the 221 call sites enumerated in
  `## Baseline Context`; all keep compiling because the field is optional.
- `packages/api/src/server.ts` — gains one property in the `opts` object literal built at
  `packages/api/src/server.ts:93-95`. Note the existing literal is typed
  `{ pool?: Pool; queue?: PgBoss }` and conditionally assigns, so the type annotation widens by one field.
- `packages/api/tests/contract/healthz-ephemeral.contract.test.ts` (NEW). Uses `createApp(...).request(...)`
  in-process — no server spawn, no Postgres — so it runs in the CI `packages` job that has no database. The Postgres-free run
  is the direct beneficiary of D1's placement decision.

#### Deep Dives

**The four contract cases** (all through `app.request('/v1/healthz/ready')`):

| `createApp` options | Expected status | Expected body |
|---|---|---|
| `{}` | 200 | `{status:'ready', checks:{db:'skipped'}}` |
| `{ dbProbe: resolves }` | 200 | `{status:'ready', checks:{db:'ok'}}` |
| `{ dbProbe: rejects }` | 503 | `{status:'not_ready', checks:{db:'fail'}}` |
| `{ ephemeral: true }` | 503 | `{status:'not_ready', checks:{db:'ephemeral'}}` |

Plus one liveness case: `{ ephemeral: true }` → `GET /v1/healthz` → 200 `{status:'ok'}`.

**Invariants.**

- Row 1 is the regression pin for the test-double path: if this row ever turns 503, D1's whole placement
  argument has been violated and 144 contract tests are about to break.
- The OpenAPI document at `/v1/openapi.json` must still validate; the enum widening is additive.

**Edge cases.**

- `createApp({ pool, ephemeral: true })` — pool present *and* ephemeral. The readiness verdict is
  `ephemeral`, matching T2.1's precedence rule. Asserted so the precedence is pinned at the composition-root
  level too, not only at the handler level.

#### Tasks

1. Write `packages/api/tests/contract/healthz-ephemeral.contract.test.ts` with the five RED cases; run and
   confirm the `ephemeral` ones fail.
2. Add `readonly ephemeral?: boolean;` to `CreateAppOptions` with a docstring naming
   `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` as its only production source.
3. Change `registerReadyzRoute(app, dbProbe)` to `registerReadyzRoute(app, dbProbe, options.ephemeral)`.
4. In `packages/api/src/server.ts`, add `ephemeral: bootEnv.mode === 'ephemeral'` to the options object.
5. Run the full contract suite; confirm zero pre-existing tests changed status.
6. `grep` `packages/sdk` and `packages/mcp` for narrowing on the `checks.db` union (answers Q3).

#### TDD

```
RED:     ready_reports_ephemeral_503_when_createApp_is_given_ephemeral_true() — asserts 503 + exact body
RED:     ready_reports_skipped_200_when_createApp_is_given_nothing() — regression pin for the 211 pool-less call sites
RED:     ready_reports_ok_200_with_a_resolving_dbProbe() — regression pin
RED:     ready_reports_fail_503_with_a_rejecting_dbProbe() — regression pin
RED:     liveness_stays_200_when_createApp_is_ephemeral() — asserts GET /v1/healthz is 200 {status:'ok'}
RED:     ready_prefers_ephemeral_over_an_injected_pool_probe() — createApp({dbProbe: resolves, ephemeral: true}) asserts 503 db:'ephemeral'
RED:     ready_reports_skipped_200_when_ephemeral_is_explicitly_false() — EC-5: createApp({ ephemeral: false }) asserts 200 {status:'ready',checks:{db:'skipped'}}, identical to createApp({}). T2.1 asserts this tri-state equivalence in prose but nothing pins it; a future refactor to `if (ephemeral !== undefined)` would silently turn every explicit-false caller into a 503
GREEN:   Add the option field, thread it to registerReadyzRoute, set it from bootEnv in server.ts
REFACTOR: None expected — app.ts must not grow beyond the ~4 added lines
VERIFY:  pnpm --filter looprag-api test -- tests/contract/healthz-ephemeral.contract.test.ts
```

#### Concurrency tests

(none — single-threaded)

The contract test drives `app.request()` sequentially in-process; the only async boundary is the injected
`dbProbe` stub, whose resolve/reject behaviour is deterministic. The race-adjacent invariant (probe not
invoked in ephemeral mode) is already pinned by T2.1's spy-count assertion.

#### Acceptance Criteria

- [ ] `CreateAppOptions` has `readonly ephemeral?: boolean` with a docstring naming the env var
- [ ] All seven contract cases pass (six original + the EC-5 explicit-`false` case)
- [ ] The full contract suite is green — `pnpm --filter looprag-api test` exits 0 — with **zero** pre-existing test files modified
      (`git diff --name-only packages/api/tests/contract/` lists only the new file)
- [ ] `packages/api/src/server/app.ts` grew by ≤ 6 lines (`git diff --stat`); its pre-existing 720-LoC budget
      violation is recorded as pre-existing, not introduced here
- [ ] Q3 answered: the `grep` over `packages/sdk` and `packages/mcp` for `'skipped'` / `checks.db` narrowing is
      recorded in the implementation log
- [ ] `/v1/openapi.json` still parses and the `db` enum lists four members
- [ ] Pass: lint — `pnpm --filter looprag-api lint` reports 0 warnings
- [ ] Pass: size — `healthz-ephemeral.contract.test.ts` ≤ 200 lines

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test` green
- [ ] `pnpm --filter looprag-api typecheck` zero errors
- [ ] `pnpm --filter looprag-api lint` zero warnings
- [ ] `pnpm -r test` green — proves `packages/sdk` and `packages/mcp` contract suites are unaffected on a
      Postgres-less runner (the D1 hypothesis, verified)

---

## Phase 3: Three-state proof and dead-tooling excision

**Objective:** prove the whole chain against a real spawned process in all three boot configurations, and
delete the one workflow the change breaks.

### T3.1 — Three-state boot integration test against a real process

#### Objective

Add `packages/api/tests/integration/boot-guard.integration.test.ts` that spawns the real entrypoint three
times and asserts: (a) no URI + no opt-in → exit 1 with the exact typed message as a JSON log line;
(b) no URI + opt-in → liveness 200, readiness 503 `db:'ephemeral'`; (c) real URI → liveness 200, readiness
200 `db:'ok'`, and SIGTERM exits 0 within the drain deadline.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Creates one integration test file that uses `node:child_process` to run
`packages/api/src/server.ts` under `tsx` with three different environments, polls the HTTP surface, and
asserts on exit codes, stdout JSON records, and response bodies.

**Why it is necessary now.** This is DoD bullet 4 of M1 and the integration-test pillar of the wiring triad.
Nothing before this task proves the *composition* works: T1.1 tests a pure function, T1.3's static assertions
test source ordering, and T2.2 tests an in-process app. Only a spawned process proves that the guard actually
runs at boot, that the exit code reaches the OS, and that the structured record reaches stdout rather than a
discarded stderr — which is the specific claim EST-1/SIS-2 made and `Blueprint §"ADRs"` D5 justifies. It is
also the only place the three states exist simultaneously, which is what the DoD asks for.

#### Evidence

- `ROADMAP-v9.md` M1 DoD bullet 4 — "Testes de caso negativo cobrindo os três estados… Cada um afirma a
  mensagem tipada específica, não apenas 'lança'."
- `.claude/rules/testing.md` § 4.1 — "a negative-case test asserts the *specific typed error and message* —
  not merely 'it throws'".
- `.claude/knowledge-base/references/openai-node/tests/index.test.ts:1055-1066` — the delete-the-env-var,
  assert-the-exact-message template. `Blueprint §"Coverage Corner 1 — Integration Tests"` records that **no
  peer** tests readiness under a simulated outage, so case (b) is genuinely new work with no template.
- `packages/api/dogfood/runner.ts` — the existing in-repo precedent for spawning the server and polling it,
  including the `PORT=0` + read-the-actual-port idiom.
- `packages/api/src/server.ts:171` — the `looprag-api listening on http://127.0.0.1:${actualPort}` line
  the test parses to learn the kernel-assigned port.
- `packages/api/src/server.ts:150-205` + `SHUTDOWN_DEADLINE_MS = 30_000` — the drain path case (c) exercises
  with SIGTERM.

#### Files to edit

```
packages/api/tests/integration/boot-guard.integration.test.ts (NEW) — the three-state RED test
```

#### Deep file dependency analysis

- `packages/api/tests/integration/boot-guard.integration.test.ts` (NEW). Discovered by
  `packages/api/vitest.integration.config.ts` and run by `pnpm --filter looprag-api test:integration`,
  which executes in the Postgres-backed `integration.yml` workflow — the correct home, because case (c)
  needs a real `LOOPKNOWLEDGE_PG_URI`. It imports `MISSING_PG_URI_MESSAGE` from
  `packages/api/src/server/shared/env-guard.js` (T1.1 task 3) rather than duplicating the string, so a message
  edit cannot silently desynchronize the assertion from the implementation.
- It spawns `packages/api/src/server.ts`, so it depends on T1.3 being complete; it asserts on
  `db:'ephemeral'`, so it depends on T2.1 and T2.2.

#### Deep Dives

**Per-case mechanics.**

- **(a) refuse.** `spawn('node', ['--import','tsx', 'src/server.ts'], { env: { ...minimal, PORT: '0' } })`
  with `LOOPKNOWLEDGE_PG_URI` and the opt-in both **deleted** from the child env (not merely empty — the
  openai-node template deletes). Collect stdout; await `close`. Assert `exitCode === 1`; assert some stdout
  line parses as JSON with `level === 'error'` and `msg === MISSING_PG_URI_MESSAGE` and
  `variable === 'LOOPKNOWLEDGE_PG_URI'`.
- **(b) ephemeral.** Same spawn with `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true`, no URI. Parse the
  listening line for the port. `GET /v1/healthz` → 200 `{status:'ok'}`. `GET /v1/healthz/ready` → 503 with
  body `{status:'not_ready', checks:{db:'ephemeral'}}`. Also assert a stdout JSON line with `level==='warn'`
  and `mode==='ephemeral'` (the banner). Kill the child in `afterEach`.
- **(c) persistent.** Spawn with the suite's real `LOOPKNOWLEDGE_PG_URI`. Both probes 200; readiness body
  `{status:'ready', checks:{db:'ok'}}`. Then `child.kill('SIGTERM')` and assert exit code 0 within
  `SHUTDOWN_DEADLINE_MS`.

**stdout is MIXED text and JSON — parse defensively (EC-4).** After T1.3 the child's stdout carries both
`createJsonLogger` JSON lines **and** plain text: the listening banner at `packages/api/src/server.ts:171` is a
raw `console.log`, and the `setupGracefulDrain` logger adapter at `packages/api/src/server.ts:196-199` is too.
A `stdout.split('\n').map(JSON.parse)` therefore throws on the first plain line, before it ever reaches the
record under test — and the natural fix under time pressure would be to weaken the assertion to a substring
match, silently abandoning the DoD's "typed message, not just throws" requirement. The helper MUST filter:

```ts
const records = lines.flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
```

and every assertion runs over `records`, never over raw lines.

**Lane gating — cases (a) and (b) MUST NOT be behind `describeIntegration` (EC-13).**
`packages/api/tests/integration/_helpers/env.ts:36` exports
`describeIntegration = describe.skipIf(!hasDb)`, which gates on `LOOPKNOWLEDGE_PG_URI` being present in the
**runner's** environment. Wrapping this whole file in it would skip cases (a) and (b) on any run without a
database — and those two cases are the milestone's headline proof, need no database by construction, and are
exactly what a developer wants to run locally. Wrapping nothing makes case (c) fail spuriously on a DB-less
machine. So: **(a) and (b) go in a plain `describe`; only (c) goes inside `describeIntegration`.** Verified
by running `pnpm --filter looprag-api test:integration -- tests/integration/boot-guard.integration.test.ts`
with `LOOPKNOWLEDGE_PG_URI` unset and confirming (a) and (b) report as **run**, not skipped.

**Spawn the entrypoint the way production spawns it, and prove the child actually booted (EC-14).**
The shipped container runs `node_modules/.bin/tsx src/server.ts` (`packages/api/Dockerfile:66`). The boot
block is gated by the string comparison ``import.meta.url === `file://${process.argv[1] ?? ''}` ``
(`packages/api/src/server.ts:83`), which is sensitive to how the entry path is spelled — an absolute vs
relative `argv[1]`, or a path needing percent-encoding, makes the comparison false. If it is false the child
imports the module, **boots nothing, and exits 0**. Case (a) then fails loudly on `exitCode === 1`, but cases
(b) and (c) fail as a port-wait timeout whose diagnostic points at the network instead of at the guard. Two
mitigations, both required: (i) `SERVER_ENTRY` is an **absolute** path resolved from `import.meta.url` of the
test file, and the spawn shape mirrors the Dockerfile `CMD` so the test proves the entrypoint that ships;
(ii) in cases (b) and (c), assert the `looprag-api listening on …` line
(`packages/api/src/server.ts:171`) appeared **before** asserting any HTTP response, so a no-op child fails
with "the entrypoint never entered the boot path" rather than a timeout.

**Prior-art note — this reverses a decision recorded in this repository (EC-17).**
`packages/api/tests/integration/worker-drain.integration.test.ts:22-25` explicitly declines to spawn a
subprocess and signal it, on the grounds that "spawning a subprocess and signaling it adds CI flakiness
without proving anything more than what the `processRef` injection seam already covers in unit tests". The objection
reasoning is correct **for the worker**, whose drain contract is fully observable through an injection seam.
It does not transfer to this task: the claims under test here are that the **exit code reaches the OS** and
that the refusal record reaches **stdout** — neither has an in-process observable, and both are precisely
what EST-1/SIS-2 flagged. The flakiness the worker test avoided is real and is mitigated explicitly (PORT=0,
bounded deadlines, `afterEach` kill, `process.exitCode` instead of `process.exit`), as recorded in
`## Drawbacks & Risks`. Stated here so the divergence is a decision on the record, not an inconsistency a
reviewer discovers.

**Invariants.**

- `PORT=0` in every case — never a fixed port (the flakiness mitigation recorded in `## Drawbacks & Risks`).
- **Case (c) depends on `fileParallelism: false` (EC-19).** It spawns a real server that runs
  `queue.start()` + `ensureQueues()`, bootstrapping the pg-boss schema against the same database other
  integration files `TRUNCATE`. The arrangement is safe today only because
  `packages/api/vitest.integration.config.ts:20` sets `fileParallelism: false`. Recorded so a future
  parallelism change does not silently turn this suite flaky.
- **No stdout record contains a credential (EC-12).** Case (c)'s URI carries a password; the queue-failure
  variant routes a `pg-boss` error into the fallback log branch. Every case asserts that no line of the
  child's stdout contains the password substring of the URI it was given.
- Every spawned child is killed in `afterEach` even when an assertion fails, so a failing test cannot leak a
  process that holds the DB connection.
- Every wait has an explicit bounded deadline; a hung child fails its own case rather than hanging the suite.

**Edge cases.**

- Case (a) must not wait for a port that will never open: it awaits process `close`, not an HTTP response,
  with a 30s ceiling.
- The child inherits the parent's `PATH` but must **not** inherit `LOOPKNOWLEDGE_PG_URI` from the developer's shell
  or `.env` in cases (a) and (b) — the env is constructed explicitly, not spread from `process.env`
  wholesale. Inheriting the parent environment is the single most likely source of a false green.

#### Pseudo-code / Signatures

```pseudocode
async function spawnServer(env: Record<string,string>): Promise<{ child, stdout, port? , exit: Promise<number> }>
  child = spawn(process.execPath, ['--import','tsx', SERVER_ENTRY], { env: { PATH, NODE_ENV: 'test', PORT: '0', ...env } })
  collect stdout lines
  return handle

# Example — case (a)
env:    {}                                                     # LOOPKNOWLEDGE_PG_URI deliberately absent
expect: exit === 1
expect: some JSON stdout line satisfies { level:'error', msg: MISSING_PG_URI_MESSAGE, variable:'LOOPKNOWLEDGE_PG_URI' }
```

#### Tasks

1. Write the three cases as RED (they fail today: the entrypoint boots happily with no URI and exits 0).
2. Implement the `spawnServer` helper with explicit env construction, stdout line collection, port parsing,
   and a bounded `waitFor`.
3. Add the `afterEach` that kills any surviving child.
4. Run against a live Postgres; confirm all three GREEN.
5. Run the file twice in a row to check for port/state leakage between cases.

#### TDD

```
RED:     boot_without_pg_uri_and_without_opt_in_exits_1_with_typed_message() — asserts exitCode === 1 AND a stdout JSON line with level 'error', msg === MISSING_PG_URI_MESSAGE (imported, exact), variable === 'LOOPKNOWLEDGE_PG_URI'
RED:     boot_with_opt_in_serves_liveness_200_and_readiness_503_ephemeral() — asserts GET /v1/healthz === 200 {status:'ok'} AND GET /v1/healthz/ready === 503 with body deep-equal {status:'not_ready',checks:{db:'ephemeral'}} AND a warn-level banner line with mode 'ephemeral'
RED:     boot_with_pg_uri_serves_liveness_200_and_readiness_200_ok() — asserts both probes 200 AND readiness body deep-equal {status:'ready',checks:{db:'ok'}}
RED:     no_pool_is_constructed_when_the_guard_refuses() — EC-6: extends case (a) to assert the process exits in < 2s AND that no pg-originated connection error appears in the records. Only reachable if `new Pool()` was never constructed: a constructed pool with an unreachable host would burn the 5s connectionTimeoutMillis (packages/api/src/server.ts:71). T1.3's static test proves the SOURCE order; this proves the RUNTIME order, which is what D2's pg-boss argument actually claims
RED:     ephemeral_flag_wins_when_pg_uri_is_also_set() — EC-7: spawn with BOTH the real URI and the opt-in; assert readiness is 503 db:'ephemeral' even though a Pool was successfully constructed. The precedence rule is asserted at the unit and contract levels already; this is the developer's most likely real configuration (URI in .env, flag exported ad hoc) and precedence is exactly what is correct at the handler and lost at the composition root
RED:     boot_failure_that_is_not_a_config_error_logs_stack_and_redacts_the_uri() — EC-15 + EC-12: spawn with a WELL-FORMED LOOPKNOWLEDGE_PG_URI pointing at a closed port (so the guard passes and queue.start() throws); assert exit status 1, assert a record with msg 'boot failed' carrying a NON-EMPTY 'stack' field, and assert NO stdout line contains the URI's password substring
RED:     boot_child_reports_it_entered_the_boot_path() — EC-14: for cases (b) and (c), assert the 'looprag-api listening on' line appeared before any HTTP assertion runs, so an entrypoint-guard mismatch fails as 'never booted' instead of as a port timeout
GREEN:   No production code — this task is proof-only; it passes once T1.1/T1.3/T2.1/T2.2 are complete
REFACTOR: Extract spawnServer + waitForPort into the file's own helpers; do NOT add them to tests/integration/_helpers/ until a second consumer exists (rule of 3)
VERIFY:  pnpm --filter looprag-api test:integration -- tests/integration/boot-guard.integration.test.ts
```

#### Concurrency tests

Cancellation propagation under timeout — boot_with_pg_uri_sigterm_drains_and_exits_0(): send SIGTERM to the
case-(c) child and assert it exits 0 within SHUTDOWN_DEADLINE_MS (30s). The clean exit proves the setupGracefulDrain
wiring survived T1.3's restructure of the boot block into bootServer(), which is the one place that refactor
would silently break the server.close -> queue.stop -> pool.end ordering.

Cancellation propagation under timeout — ephemeral_process_drains_on_sigterm() (EC-8): the same assertion
against the case-(b) child. In ephemeral mode both pool and queue are undefined, so the drainables array built
at `packages/api/src/server.ts:166` contains ONLY the server.close entry. A restructure that assumes at
least one queue/pool drainable would hang the shutdown here and nowhere else — the persistent-mode SIGTERM
case cannot catch it.

#### Acceptance Criteria

- [ ] All three cases pass against a live Postgres, plus the EC-6 and EC-7 cases — `pnpm --filter looprag-api test:integration -- tests/integration/boot-guard.integration.test.ts` exits 0
- [ ] Both SIGTERM cases pass — persistent (case c) and ephemeral (EC-8) — each spawned child reports exit code 0 within `SHUTDOWN_DEADLINE_MS` (30000 ms)
- [ ] The stdout helper filters non-JSON lines rather than mapping `JSON.parse` over every line (EC-4);
      assertions run over the parsed-record array
- [ ] Case (a) asserts the message by **importing** `MISSING_PG_URI_MESSAGE`, not by duplicating the literal
- [ ] The child env is built explicitly; `...process.env` is not spread wholesale (verified by reading the diff)
- [ ] Cases (a) and (b) are NOT inside `describeIntegration` (EC-13) — verified by running the file with
      `LOOPKNOWLEDGE_PG_URI` unset and confirming both report as run, not skipped; only case (c) is gated
- [ ] `SERVER_ENTRY` is an absolute path and the spawn shape mirrors `packages/api/Dockerfile:66` (EC-14);
      cases (b) and (c) assert the listening line before any HTTP assertion
- [ ] No stdout line in any case contains the password substring of the URI supplied to that case (EC-12) — asserted by a per-case `expect(stdout).not.toContain(password)` check
- [ ] The non-config boot-failure case asserts a non-empty `stack` field (EC-15)
- [ ] `PORT=0` in all cases; no fixed port literal appears in the file
- [ ] Running the file twice consecutively is green both times — `pnpm --filter looprag-api test:integration -- tests/integration/boot-guard.integration.test.ts` exits 0 on 2 of 2 runs (no leaked process, no port reuse failure)
- [ ] Pass: lint — `pnpm --filter looprag-api lint` reports 0 warnings
- [ ] Pass: size — `wc -l packages/api/tests/integration/boot-guard.integration.test.ts` returns ≤ 300

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test:integration` green
- [ ] `pnpm --filter looprag-api typecheck` zero errors
- [ ] `pnpm --filter looprag-api lint` zero warnings
- [ ] No stray `tsx` / `node` process remains after the run (`pgrep -f 'src/server.ts'` returns nothing)

---

### T3.2 — Delete `smoke.sh` and its npm script

#### Objective

Remove `packages/api/scripts/smoke.sh` and the `"smoke"` entry in `packages/api/package.json`, and record the
removal in the CHANGELOG.

#### Why this step (action + reasoning — ReAct discipline)

**What this step does.** Deletes one shell script and one line of `package.json`, and adds a `Removed`
CHANGELOG entry naming the two suites that already cover what it asserted.

**Why it is necessary now.** The script boots the server with no database and asserts a 201 — a workflow that
D1's guard makes impossible. It is the single runtime workflow this milestone breaks, and the blueprint left
the fix-or-delete choice explicitly open (`Blueprint §"Open questions and honest limitations"`, item 5).
Leaving it broken would be invisible technical debt and a trap for the next contributor; repairing it would
mean provisioning Postgres inside a script that no CI job and no hook invokes, buying zero marginal coverage.
Parsimony rung 1 (`.claude/rules/parsimony-ladder.md`) resolves it: the cheapest code is the code that does
not exist. The full reasoning is D7.

#### Evidence

- `packages/api/scripts/smoke.sh:14-16` — `PORT="$PORT" pnpm --silent start` with no `LOOPKNOWLEDGE_PG_URI`, then
  `curl` `/v1/healthz`; the script's entire premise is the no-DB boot.
- `packages/api/scripts/smoke.sh:47-52` — its only assertions: HTTP 201 and an `"id":"col_` prefix.
- `packages/api/package.json` — `"smoke": "bash scripts/smoke.sh"` is the **only** reference to the script in
  the repository; a repo-wide search finds no CI job, no hook, and no doc outside historical CHANGELOG prose.
- `packages/api/tests/contract/collections.contract.test.ts` — already asserts the 201 + `col_` id prefix, and
  runs in the CI `packages` job.
- `packages/api/dogfood/scenarios/s001-collection-crud/` — already exercises collection CRUD end-to-end
  against a real server and real Postgres.

#### Files to edit

```
packages/api/scripts/smoke.sh — DELETED
packages/api/package.json — remove the "smoke" script entry
CHANGELOG.md — [Unreleased] § Removed entry naming the replacements
```

#### Deep file dependency analysis

- `packages/api/scripts/smoke.sh` (63 LoC, `e9100b48`, 2026-06-04). Zero code dependents. Removing it cannot
  break a build or an import; the only observable change is that `pnpm --filter looprag-api smoke` stops
  resolving.
- `packages/api/package.json` — removing one `scripts` entry. The `test`, `test:integration`, `start`,
  `worker`, `dogfood-run` entries are load-bearing (CI and `scripts/deploy-dev.sh` call them) and are not
  touched.
- `CHANGELOG.md` — per Unbreakable Rule 6 and `.claude/rules/cycle-release.md § Bump-level derivation`, a
  non-empty `Removed` section makes this release a **major** bump. Flagged here so the version jump is a
  decision, not a surprise.

#### Deep Dives

**Invariant.** After this task, `grep -rn "smoke.sh" --exclude-dir=node_modules --exclude-dir=.git .` returns
matches only in historical `CHANGELOG.md` prose (immutable per Unbreakable Rule 6 — released entries are never
edited) and in this plan and its ADR. Any other match means a reference was missed.

**Edge case.** A contributor with `pnpm smoke` in shell history gets "command not found"-class output from
pnpm rather than a helpful pointer. Mitigation is the CHANGELOG entry naming the replacements; adding a
tombstone script that prints a message was considered and rejected as the exact kind of code rung 1 exists to
prevent.

#### Tasks

1. `git rm packages/api/scripts/smoke.sh`.
2. Remove the `"smoke"` line from `packages/api/package.json`.
3. Add the `[Unreleased] § Removed` CHANGELOG entry naming
   `packages/api/tests/contract/collections.contract.test.ts` and the s001 dogfood scenario as the coverage
   that remains.
4. Run the invariant grep and confirm only historical CHANGELOG prose, this plan, and ADR 0008 match.
5. Confirm `packages/api/scripts/` is either removed or still holds other files (do not leave an empty dir).

#### TDD

```
RED:     no_orphaned_smoke_script_reference() — a contract assertion in packages/api/tests/contract/healthz-ephemeral.contract.test.ts: read packages/api/package.json, assert Object.keys(pkg.scripts) does NOT include 'smoke' AND assert existsSync('packages/api/scripts/smoke.sh') === false
GREEN:   Delete the script and the package.json entry
REFACTOR: None expected
VERIFY:  pnpm --filter looprag-api test -- tests/contract/healthz-ephemeral.contract.test.ts
```

The RED assertion is executable and fails today (both the script and the entry exist). It is co-located in the
Phase-2 contract file rather than in a new file of its own, because a single two-line assertion does not
warrant a file (rung 5 of `.claude/rules/parsimony-ladder.md`).

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria

- [ ] `packages/api/scripts/smoke.sh` no longer exists
- [ ] `packages/api/package.json` has no `smoke` script
- [ ] The RED assertion `no_orphaned_smoke_script_reference()` passes — `pnpm --filter looprag-api test -- tests/contract/healthz-ephemeral.contract.test.ts` exits 0
- [ ] `grep -rn "smoke.sh"` (excluding `node_modules`, `.git`) matches only historical CHANGELOG prose, this
      plan, and ADR 0008
- [ ] `CHANGELOG.md` `[Unreleased] § Removed` names the two remaining coverage sources
- [ ] Pass: lint — `pnpm --filter looprag-api lint` reports 0 warnings (no source changed)

#### DoD (Definition of Done)

- [ ] All tasks completed and validated
- [ ] `pnpm --filter looprag-api test` green
- [ ] `pnpm -r test` green (nothing else referenced the script)
- [ ] CHANGELOG updated under `[Unreleased]` (Unbreakable Rule 6)

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | M1 DoD bullet 1 — without `LOOPKNOWLEDGE_PG_URI` the process refuses to boot with a typed error naming the variable, unless an explicit opt-in is set [EST-1, SIS-2] | T1.1, T1.3 | `validateBootEnvironment` throws `BootConfigError` with the variable name; the entrypoint calls it first and exits 1 from one top-level catch |
| 2 | M1 DoD bullet 2 — with the opt-in, `/v1/healthz/ready` answers 503 `not_ready` / `db:'ephemeral'`; `/v1/healthz` stays 200 [EST-1] | T2.1, T2.2 | `checks.db` enum widened; early-return branch before the probe race; the flag threaded from `bootEnv.mode` through `createApp` |
| 3 | M1 DoD bullet 3 — ~~probe the queue in readiness~~ **REFUTED by the discover; must NOT be implemented** [EST-1] | T1.2 | Deliberately not implemented. The refutation and its 0-of-18 measurement are recorded as a rejected alternative in ADR 0008, alongside the pointer to the circuit breaker already shipped at `packages/api/src/server/queue/queue.ts:134-147` |
| 4 | M1 DoD bullet 4 — negative tests for all three states, each asserting the specific typed message [`.claude/rules/testing.md` § 4.1] | T1.1, T3.1 | Six unit cases assert the exact message on the pure validator; three spawned-process cases assert exit code, log record, and readiness bodies end-to-end |
| 5 | M1 DoD bullet 5 — ADR promoted from the `system-design-output` draft | T1.2 | ADR 0008 written, superseding the draft and recording its Option A as rejected |
| 6 | M1 DoD bullet 6 — wiring triad: boot path is the caller; integration test covers all three configurations; the refusal and the ephemeral state are observable in a structured log and a runtime signal, not `console.warn` | T1.3, T2.2, T3.1 | Caller = the entrypoint (T1.3); integration test = T3.1; observability = `createJsonLogger` records + exit code 1 for the refusal, and the 503 readiness response counted by the existing observability middleware for the ephemeral state (see § Runtime-metric note below) |
| 7 | M1 top risk 1 — some local-dev or test flow depends on the silent no-Postgres boot; sweep `dogfood/`, `eval/` and the vitest configs before changing the default | T1.3, T2.2, T3.2 | Swept, and the sweep was widened to the deployment surfaces after `/edge-case-plan` (EC-9). **Safe:** 211/221 `createApp(` call sites are pool-less and keep working because the guard is at the boot boundary (D1), pinned by T2.2's `skipped`-200 regression case; `dogfood/runner.ts:169-190` and `worker.ts:794-800` already refuse without the URI; `eval/` and both vitest configs supply it or run in-process; `docker-compose.yaml`'s `api` service sets `LOOPKNOWLEDGE_PG_URI` with a default and gates on `pgvector: service_healthy`; `.github/workflows/integration.yml:57` exports it into `$GITHUB_ENV`; `scripts/deploy-dev.sh` runs against compose. **Two flows genuinely break, both resolved:** `smoke.sh` (deleted by T3.2, D7) and the `start` npm script (fixed by T1.3 step 7, EC-2) |
| 13 | EC-1 — `process.exit(1)` discards buffered stdout on a pipe, dropping the refusal message in exactly the containerized context that made EST-1/SIS-2 high-risk | T1.3 | `process.exitCode = 1` replaces `process.exit(1)`; pinned by the `server_entrypoint_never_calls_process_exit()` RED test asserting zero occurrences |
| 14 | EC-2 — `pnpm start` carries no `--env-file` while its sibling scripts do, so the primary local-dev command refuses to boot for developers whose URI lives in `.env` | T1.3 | `start` becomes `node --env-file-if-exists=../../.env --import tsx src/server.ts`; pinned by the `start_script_loads_the_repo_root_env_file()` RED test |
| 15 | EC-3 — a URI with trailing whitespace/newline (the classic ConfigMap and `.env` footgun) passes shape validation and reaches `pg` malformed; a leading-whitespace URI produces a confusing message | T1.1 | The schema trims before validating and returns the trimmed value; two RED cases pin both directions |
| 16 | EC-4 — the child's stdout mixes JSON records with plain-text `console.log` lines, so a naive `JSON.parse` per line throws before reaching the record under test | T3.1 | The helper filters unparseable lines and asserts over the parsed-record array; stated in the task's Deep Dives and in its acceptance criteria |
| 8 | M1 top risk 2 — the readiness change breaks `scripts/deploy-dev.sh`'s gate | T2.2, T3.1 | Accepted as designed: `scripts/deploy-dev.sh:56-58` gates on both probes, so an accidental ephemeral deploy now fails loudly. Real deploys supply the URI and are unaffected; T3.1 case (c) proves the persistent path still answers 200/200 |
| 9 | Blueprint open question — is the opt-in refused in the presence of a production marker? | T1.2 | Answered NO in ADR D6 with three reasons (no reliable marker; markers fail open; the not-ready pod is a loud standard k8s failure), recorded in ADR 0008 as a rejected alternative including the liveness-restart variant |
| 10 | Blueprint open question — repair or delete `packages/api/scripts/smoke.sh` | T3.2 | Deleted, per ADR D7: zero callers, coverage duplicated by a contract test and a dogfood scenario, repair would provision Postgres for a script nobody runs |
| 11 | Audit finding TRD-11 (`suggests_adr`) — the same decision through the trade-off lens | T1.2 | Closed by ADR 0008, which records the trade-off explicitly (data safety vs. the zero-config dev boot) and names the ephemeral opt-in as the preserved affordance |
| 12 | pg-boss phantom-localhost trap — a malformed URI constructs cleanly and connects to a libpq default | T1.1, T1.3 | The schema validates the `postgres://` / `postgresql://` shape, and the guard runs before any `Pool` or `PgBoss` is constructed |
| 17 | EC-12 — the refusal / boot-failure log can echo `LOOPKNOWLEDGE_PG_URI`, whose userinfo is a password, into the stdout sink this plan deliberately makes durable and scraped | T1.1, T1.3, T3.1 | T1.1 invariant: the validator names the variable, never quotes its value, and never spreads zod `issues`; T1.3 routes the fallback branch's `message` and `stack` through a one-line `redactUri`; pinned by `validateBootEnvironment_never_echoes_the_uri_value_in_the_error()`, `boot_catch_redacts_credentials_and_keeps_the_stack()`, and a no-password-on-stdout assertion in every T3.1 case |

**Coverage: 17/17 gaps covered (100%)**

Rows 1–12 are the milestone's own requirements; rows 13–17 are the five MUST-FIX items absorbed from
`.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-plan-edge-cases-2026-07-26.md` — rows 13–16
from that report's first pass (v1.1), row 17 (EC-12) from its second independent pass (v1.2). The
TEST-RECOMMENDED items (EC-5 → T2.2; EC-6/EC-7/EC-8/EC-13/EC-14 → T3.1; EC-15 → T1.3 + T3.1) are absorbed as
additional RED cases and acceptance criteria inside their tasks' `#### TDD`, `#### Concurrency tests` and
`#### Acceptance Criteria` blocks; the DOCUMENT items (EC-9 → row 7 above, EC-10 → T1.3 Invariants,
EC-11 → T1.2 ADR non-goal, EC-16 → T1.1 Invariants § scope boundary, EC-17 → T3.1 Deep Dives § prior-art
note, EC-18 → T1.3 TDD § recorded exception, EC-19 → T3.1 Invariants) are absorbed as prose in the places
named. Every one of the 19 edge cases has a named home; none is left in an appendix.

**Runtime-metric note (gap 6, honest scope).** `packages/api` has no counter/gauge facility today — observability is
OpenTelemetry spans plus structured logs (`packages/api/src/server/middleware/observability.ts:29-40`). The milestone
therefore delivers the third pillar of the wiring triad as **two runtime-observable signals rather than a
counter**: (i) for the boot refusal, a structured `error` record plus process exit code 1 — a refusing process has
no scrape endpoint to expose a metric on (`Blueprint §"ADRs"` D5); (ii) for the ephemeral state, a structured
`warn` banner at boot plus the 503 readiness response, which the existing observability middleware already records
as a `request` log line with `status: 503` on `/v1/healthz/ready`. Introducing a metrics facility for this milestone
would be a new subsystem for one counter (Unbreakable Rule 11). The absence is stated as a deliberate scope decision, not
an omission.

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm --filter looprag-api test` and `pnpm --filter looprag-api test:integration` green
- [ ] `pnpm -r test` green — proves `packages/sdk` and `packages/mcp` contract suites still pass on a runner with no Postgres (the D1 hypothesis)
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter looprag-api lint`
- [ ] File-size budget respected for every **new** file (per `.claude/rules/architecture.md`); the pre-existing 720-LoC violation in `packages/api/src/server/app.ts` is recorded, not introduced, and grows by ≤ 6 lines
- [ ] `CHANGELOG.md` updated under `[Unreleased]` with `Added` (the guard, the opt-in, the `ephemeral` readiness verdict) and `Removed` (`smoke.sh`) — Unbreakable Rule 6
- [ ] Backward compatibility: the `/v1/healthz` liveness contract is unchanged; the `/v1/healthz/ready` enum widening is additive; `resolvePool`'s exported signature and the 211 pool-less `createApp()` call sites are untouched
- [ ] ADR 0008 exists and every path it cites resolves
- [ ] `ROADMAP-v9.md` M1's six DoD bullets are each satisfiable by a named artifact (five implemented, bullet 3 closed by recorded refutation)
- [ ] **Runtime-metric proof** — the integration run observes (i) exit code 1 plus the structured `error` record for the refusal and (ii) the structured `warn` banner plus a `status: 503` observability log line on `/v1/healthz/ready` for ephemeral mode. Per the Runtime-metric note above, no counter is introduced; the proof is these two observed signals, not a compiled-but-unfired metric
- [ ] **Plan archived** — after `/review` returns `READY_TO_MERGE` AND the PR is merged, move this file to `.claude/knowledge-base/plans/completed/v9-m1-fail-fast-sem-postgres-plan.md`

## Failure scenarios

This milestone is entirely about external-I/O failure modes, so every dependency the boot path touches is
enumerated.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres` (env config) | `LOOPKNOWLEDGE_PG_URI` absent from the environment | T3.1 case (a): spawn the entrypoint with the variable **deleted** from the child env (not empty) | Process exits 1; exactly one structured `error` JSON line on stdout with `msg === MISSING_PG_URI_MESSAGE` and `variable === 'LOOPKNOWLEDGE_PG_URI'`; no `Pool` and no `PgBoss` is ever constructed |
| `postgres` (env config) | `LOOPKNOWLEDGE_PG_URI` present but malformed (`mysql://…`, bare hostname, empty string) | T1.1 unit cases with each malformed value | `BootConfigError` naming the accepted `postgres://` / `postgresql://` prefixes; the pg-boss phantom-localhost path (`references/pg-boss/src/db.ts:30`) is never reached |
| `postgres` (TCP) | URI well-formed but the host is unreachable / refuses the connection | Not reproduced at boot **by design** — the guard validates shape, not connectivity. The existing readiness probe covers it: T2.2's `dbProbe`-rejects contract case | Process boots; `/v1/healthz` 200; `/v1/healthz/ready` 503 `db:'fail'`; `connectionTimeoutMillis: 5_000` (`packages/api/src/server.ts:71`) bounds the first-request hang. Recorded as a Drawback, not a gap |
| `postgres` (TCP) | DB hangs (accepts the connection, never answers `SELECT 1`) | T2.2 contract case with a `dbProbe` that never resolves, against the pre-existing 2s race | `/v1/healthz/ready` answers 503 `db:'fail'` within `READY_DB_TIMEOUT_MS = 2_000`; liveness stays 200 so the container is not restarted for a DB blip |
| `pg-boss` (queue bootstrap) | `queue.start()` or `ensureQueues()` throws because Postgres is unreachable or the schema migration fails | T3.1 `boot_failure_that_is_not_a_config_error_logs_stack_and_redacts_the_uri()`: spawn with a well-formed URI pointing at a closed port; assert exit status 1 with a structured `error` record | Today this produces an unhandled rejection; after T1.3 it lands in the single top-level `.catch`, logs a structured record carrying a **non-empty `stack`** (EC-15 — `String(error)` would drop it and make the fix less diagnosable than the bug) whose `message` and `stack` are passed through `redactUri` so no credential reaches stdout (EC-12), and sets `process.exitCode = 1` |
| `pg-boss` (queue absent) | Ephemeral mode: no URI, so `resolveQueue` returns `undefined` | T3.1 case (b) | Boot succeeds; no `queue.start()` branch runs; ingest endpoints keep returning the pre-existing explicit `503 queue_unavailable` (`packages/api/src/server/queue/queue.ts:134-147`) — the circuit-breaker arm that D4's refutation of DoD bullet 3 relies on |
| HTTP listener (`@hono/node-server`) | Port already in use / `serve()` callback never fires | T3.1 uses `PORT=0` (kernel-assigned) and bounds every wait with an explicit deadline | The kernel-assigned port makes collision structurally impossible; a listener that never announces fails its own case within the deadline rather than hanging the suite |
| Process lifecycle (SIGTERM) | Container shutdown during a request | T3.1 SIGTERM case on the persistent-mode child | Exits 0 within `SHUTDOWN_DEADLINE_MS = 30_000`, preserving the `server.close → queue.stop → pool.end` drain order (`packages/api/src/server.ts:150-205`) |

## Final Phase: Integration Validation (MANDATORY)

> Runs after Phases 1–3 are complete. The plan is NOT done until this chain passes.

**Objective:** validate the three boot states, the readiness contract, and the untouched pool-less paths in a
real workload — including on a runner with no Postgres, which is the specific hypothesis D1 rests on.

### Execution

```
pnpm -r build                                          # every package builds
pnpm -r typecheck                                      # zero type errors across the workspace
pnpm --filter looprag-api lint                    # zero lint warnings
pnpm -r test                                           # unit + contract, INCLUDING sdk + mcp — must pass with NO Postgres available
pnpm --filter looprag-api test:integration        # Postgres-backed, includes boot-guard.integration.test.ts
```

Failure-scenario pass (the `## Failure scenarios` rows that have a reproduction):

```
pnpm --filter looprag-api test:integration -- tests/integration/boot-guard.integration.test.ts
pnpm --filter looprag-api test -- tests/contract/healthz-ephemeral.contract.test.ts
```

End-to-end dogfood (proves nothing in the live surface regressed):

```
pnpm --filter looprag-api dogfood-run
```

### Acceptance Criteria

- [ ] All test suites green — `pnpm -r test`, `pnpm --filter looprag-api test:integration` and `pnpm --filter looprag-api dogfood-run` each exit 0
- [ ] `pnpm -r test` passes **without** `LOOPKNOWLEDGE_PG_URI` exported — the direct falsification test for D1's
      placement decision. If this fails, the guard leaked into `createApp` and the plan must be revisited
- [ ] Coverage ≥ 90% on every changed file; 100% on `packages/api/src/server/shared/env-guard.ts` (it is the
      critical path of this milestone)
- [ ] Zero type errors and zero lint warnings — `pnpm -r typecheck` and `pnpm --filter looprag-api lint` each exit 0 with 0 reported problems
- [ ] Runtime-signal proof — the T3.1 run observes exit code 1 + the structured `error` record (case a) and the
      structured `warn` banner + the `status: 503` observability line on `/v1/healthz/ready` (case b)
- [ ] Failure scenarios green — every row of `## Failure scenarios` with a reproduction column was exercised and
      the expected behavior observed; the two rows marked "not reproduced at boot by design" are recorded as
      Drawbacks with their readiness-probe coverage cited
- [ ] Manual confirmation that `scripts/deploy-dev.sh` still passes against a dev deploy that supplies a real
      `LOOPKNOWLEDGE_PG_URI` (the gate must fail only for ephemeral deploys, which is the intent)

### If Validation Fails

1. Identify which failures are caused by this plan's changes vs pre-existing (the 720-LoC `app.ts` budget
   violation is pre-existing and does NOT block).
2. Fix all plan-caused failures before declaring the plan complete.
3. Re-run the validation chain to confirm the fixes.
4. Pre-existing issues are logged in the PR description but do not block plan completion.

## Absorbed MUST-FIX items (from /edge-case-plan)

Source report: `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-plan-edge-cases-2026-07-26.md`
(19 cases across two independent passes — 5 MUST-FIX, 7 TEST-RECOMMENDED, 7 DOCUMENT). The table below is a
**ledger**, not the absorption itself:
each item was woven into the task that owns it, because an appendix nobody reads at implementation time is
how MUST-FIX items get lost. Every row below names the exact place the fix now lives.

| # | Level | Item | Absorbed into | Form it took |
|---|---|---|---|---|
| EC-1 | MUST FIX | `process.exit(1)` truncates the refusal on a pipe | T1.3 Deep Dives + TDD + Acceptance | `process.exitCode = 1`; RED test asserting **zero** `process.exit(` in `server.ts` |
| EC-2 | MUST FIX | `pnpm start` has no `--env-file`, breaking the primary local-dev command | T1.3 Files to edit + Tasks 7–8 + TDD + Acceptance | `start` loads the repo-root `.env`; RED test pins the script string |
| EC-3 | MUST FIX | URI with trailing/leading whitespace passes shape validation | T1.1 Deep Dives + Pseudo-code + TDD + Acceptance | zod `.transform(v => v.trim())` before validation; 2 RED cases |
| EC-4 | MUST FIX | Mixed JSON/plain stdout breaks a naive line parser | T3.1 Deep Dives + Acceptance | defensive `flatMap` parse; assertions run over parsed records |
| EC-5 | TEST-RECOMMENDED | `ephemeral: false` must equal omitting it | T2.2 `#### TDD` | 7th contract RED case |
| EC-6 | TEST-RECOMMENDED | Prove no `Pool` is constructed when the guard refuses | T3.1 `#### TDD` | RED case asserting < 2s exit and no `pg` connection error |
| EC-7 | TEST-RECOMMENDED | Opt-in **and** URI both set — precedence at the composition root | T3.1 `#### TDD` | RED case at the integration level, not only in-process |
| EC-8 | TEST-RECOMMENDED | SIGTERM in ephemeral mode (drainables array holds only `server.close`) | T3.1 `#### Concurrency tests` | second cancellation-propagation case |
| EC-9 | DOCUMENT | Compose / Dockerfile / integration-workflow sweep — verified safe | Coverage Matrix row 7 | sweep widened and its result cited |
| EC-10 | DOCUMENT | The top-level `.catch` is boot-scoped, not process-scoped | T1.3 Deep Dives § Invariants | explicit invariant so no reviewer reads it as global |
| EC-11 | DOCUMENT | `worker.ts` deliberately does not honor the opt-in | T1.2 Deep Dives | recorded as an ADR non-goal |
| EC-12 | MUST FIX | The refusal / boot-failure log can echo the URI, whose userinfo is a password | T1.1 Invariants + TDD + Acceptance; T1.3 Deep Dives + Invariants + TDD + Acceptance; T3.1 Invariants + TDD + Acceptance | validator never quotes the value and never spreads zod `issues`; `redactUri` on the fallback branch; no-password-on-stdout assertion in every spawned case |
| EC-13 | TEST-RECOMMENDED | The `describeIntegration` gate would skip the milestone's headline proof on a DB-less run | T3.1 Deep Dives § Lane gating + Acceptance | cases (a)/(b) in a plain `describe`; only (c) gated; verified by running with `LOOPKNOWLEDGE_PG_URI` unset |
| EC-14 | TEST-RECOMMENDED | The spawn must mirror the shipped `CMD`, and the child must prove it entered the boot path | T3.1 Deep Dives + TDD + Acceptance | absolute `SERVER_ENTRY`; listening-line assertion before any HTTP assertion |
| EC-15 | TEST-RECOMMENDED | `String(error)` drops the stack, making a non-config boot failure less diagnosable than today | T1.3 Deep Dives + Invariants + TDD + Acceptance; T3.1 TDD | log `message` + `stack`; `grep` for `String(error)` returns 0 |
| EC-16 | DOCUMENT | `PORT` is not validated — the module's name invites the wrong reading | T1.1 Invariants § scope boundary | explicit scope statement in the module docstring, pinned by an acceptance criterion |
| EC-17 | DOCUMENT | T3.1's spawn+SIGTERM reverses the decision recorded in `worker-drain.integration.test.ts:22-25` | T3.1 Deep Dives § prior-art note | the divergence and why the server case differs, on the record |
| EC-18 | DOCUMENT | T1.3's static-source assertions test structure (`testing.md` § 6 anti-pattern) | T1.3 `#### TDD` § recorded exception | bounded exception with the three reasons, so `/review` does not re-litigate |
| EC-19 | DOCUMENT | Case (c) is safe only because `fileParallelism: false` is set | T3.1 `**Invariants.**` | the dependency named with its file:line |

**Three of the five MUST-FIX items (EC-1, EC-2, EC-12) were severe enough to change the plan's verdict on
its own mechanism**, and all three belong to the same family: the refusal signal failing to be *observed*
correctly — truncated on a pipe, fired where it was not expected, or carrying a credential into the log
store. The symmetry is the milestone's own thesis turned on the milestone's own fix, found independently by two
reviewers, and recorded here rather than quietly patched (Unbreakable Rule 3).

