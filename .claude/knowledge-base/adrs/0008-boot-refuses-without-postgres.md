# ADR 0008 — The HTTP entrypoint refuses to boot without Postgres, and readiness stops lying

**Status:** Accepted (2026-07-26)
**Milestone:** ROADMAP-v9 M1 (fail-fast without Postgres + readiness that does not lie)
**Deciders:** looprag maintainers (subject to owner override at PR review)
**Supersedes:** `system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md` (status `proposed`)
**Executed by:** plan `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md` tasks T1.1, T1.3, T2.1, T2.2, T3.1, T3.2

## Context

With `LOOPKNOWLEDGE_PG_URI` absent, `resolvePool` emitted a `console.warn` and returned
`undefined` (`packages/api/src/server.ts`); `createApp` then substituted **eight**
repositories with in-memory `Map` implementations (`packages/api/src/server/app.ts`);
and `/v1/healthz/ready` answered **200 `ready`** with `checks.db='skipped'`
(`packages/api/src/server/handlers/healthz.ts`).

The consequence is the highest-blast-radius defect in the repository: a deployment that
loses the database environment variable **boots, passes its readiness probe, accepts
writes, answers 2xx, and discards everything on restart**. The only signal is a
`console.warn` — the output container platforms most reliably discard.

Two independent lanes of the 2026-07-25 system-design audit
(`.claude/knowledge-base/audits/2026-07-25-system-design.md`) raised it separately:
`state_findings` **EST-1** (data-flow lens) and `system_design_findings` **SIS-2**
(trade-off lens, ranked the report's #2 priority), with `suggests_adr` **TRD-11**
recording the same decision a third time. Convergence across lanes is stronger evidence
than any single lane.

The correct pattern already existed ten files away: the same missing variable makes
`resolveQueue` return `undefined` and the ingest handlers refuse immediately with an
explicit `503 queue_unavailable` (`packages/api/src/server/queue/queue.ts`). The worker
entrypoint already refuses to boot without a database (`packages/api/src/worker.ts`).
The HTTP entrypoint was the outlier.

The decision below is informed by a discovery cycle over an 18-project reference corpus
(`.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md`,
SHIPPABLE 94.2, 44/44 citations), which changed the milestone's own Definition of Done —
see the two "Rejected" sections that record refutations rather than preferences.

## Decision

### D1 — The guard lives at the process boot boundary, never inside `createApp`

`validateBootEnvironment()` is invoked as the first statement of the entrypoint block in
`packages/api/src/server.ts`. `createApp`'s pool-less dependency-injection path is
preserved, including the `db:'skipped'` readiness verdict it produces.

Measured, not preferred: 211 of 221 `createApp(` call sites pass no `pool`, 144 inject
zero repositories, and 0 inject all eight. The `packages` job in
`.github/workflows/ci.yml` runs the full contract suite of every workspace package on a
runner that declares **no Postgres service, by design**. A guard inside `createApp`
would turn that suite red, including `packages/sdk` and `packages/mcp`. The in-memory
repositories have two distinct lives — a **server boot mode** (dead weight, killed here)
and a **test-double default** (load-bearing, preserved here) — and only placement
distinguishes them.

### D2 — Validate with the installed `zod`, and validate the URI's SHAPE

`packages/api/src/server/shared/env-guard.ts` parses a `zod` schema through a `safeParse`
wrapper that throws on failure. The ephemeral flag decides which requirement applies, so
the requirement lives inside the schema rather than beside it. The value is **trimmed
before validation** and the trimmed value is what the caller receives.

`zod` is already a production dependency, which stops the parsimony ladder at rung 4
(`.claude/rules/parsimony-ladder.md`); no dependency is added. Shape validation is not
gold-plating: pg-boss's own configuration assert is a truthiness check
(`.claude/knowledge-base/references/pg-boss/src/attorney.ts`) and it hands the config to
`new pg.Pool()` (`.claude/knowledge-base/references/pg-boss/src/db.ts`), which falls back
to libpq localhost defaults — so a malformed value connects cleanly to a phantom
database. The `safeParse`-and-throw mechanism is copied from
`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts`.

### D3 — Throw from the validator; set a non-zero exit from exactly one top-level handler

The validator throws a typed `BootConfigError` and never calls `process.exit`. The
entrypoint wraps the boot sequence in `bootServer()` and a single `.catch` emits one
structured record through `createJsonLogger` and sets `process.exitCode = 1`.

A validator that exits is untestable without process-level mocking; a validator that
throws is a pure function with a typed error, which is what `.claude/rules/error-handling.md`
requires. **`process.exitCode` and never `process.exit(1)`**: when stdout is a pipe —
Docker, Kubernetes, CI — Node's writes are asynchronous and `process.exit()` discards
buffered output. A fix whose own refusal line gets discarded would reproduce the defect
it exists to remove, one layer over.

### D4 — The opt-in is default-deny, alarmingly named, and parsed by exact match

The variable is `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE`, off by default. Only the
literal values `'true'` and `'1'` enable it; every other value — including `'True'`,
`'yes'`, `' true'` — is treated as not set, so a typo fails **closed**. When enabled, a
once-at-boot structured warning names the mode and states that data will not survive a
restart.

The alarming-name default-deny convention is consensus across two independent peers, in
both shapes available here: a constructor option (`dangerouslyAllowBrowser` in
`.claude/knowledge-base/references/openai-node/src/client.ts`) and an env var
(`MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` in
`.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts`), the
latter being exactly this shape and the source of both the exact-match parsing and the
once-at-load banner. The roadmap's suggested `LOOPKNOWLEDGE_EPHEMERAL=true` is serviceable but
reads as routine configuration; the longer name carries its own warning into every
compose file and manifest that sets it, which makes it a review signal.

### D5 — Ephemeral mode reports `not_ready`/503; liveness stays 200; `db:'skipped'` is preserved

`checks.db` gains a fourth member, `'ephemeral'`. When the composition root is told the
process booted ephemeral, `/v1/healthz/ready` answers
`503 {status:'not_ready', checks:{db:'ephemeral'}}` **before** any probe runs.
`/v1/healthz` remains an unconditional 200. The pre-existing `db:'skipped'` 200 response
is kept unchanged for the pool-less, non-ephemeral path — i.e. every `createApp()` in the
contract suite.

Normative basis: for a strict back-end dependency the readiness probe must check it, "to
avoid directing traffic to Pods that can only respond with error messages"
(https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/).
The discovery measured 3 of 18 peers reporting `ready` under degradation — evidence
against the 503 — but those peers face **transient** outages, where readiness flapping is
the real risk. Ephemeral mode is **permanent** incapacity by construction and cannot flap.

## Alternatives

### Rejected — gate the degraded mode on `NODE_ENV != production` (option A of the superseded draft)

This is the mechanism the draft
`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md` proposed,
and it is the only substantive divergence between that draft and this record. Rejected
on measurement: **0 of 18** peers in the reference corpus gate a degraded mode on
`NODE_ENV`. It is also unreliable in exactly this product's distribution model —
looprag is self-hosted, and "production" is frequently a customer's bare Docker host
where `NODE_ENV` is unset. An unset marker would fail **open**, which re-creates the
defect class this ADR removes.

### Rejected — probe the queue in readiness (DoD bullet 3 of ROADMAP-v9 M1)

The milestone's own Definition of Done asked for it. The discovery refuted it with
evidence and it is **struck through in `ROADMAP-v9.md`**: **0 of 18** peers probe more
than one dependency in readiness. The field pattern for a **non-critical** dependency is
a circuit breaker on the call path — which `packages/api/src/server/queue/queue.ts`
already implements, returning an explicit `503 queue_unavailable` from the endpoints that
need the queue. Adopting the bullet would add cascading-readiness and flapping risk to
solve something already solved, and it contradicts the Kubernetes contract's own wording
("each required back-end service") — the queue is not required to serve reads.

Recorded here as closed **by refutation, not by implementation**.

### Rejected — refuse the opt-in in the presence of a production marker

The blueprint's addendum left this question open for the plan. Answered NO, for three
reasons in order of weight.

1. **There is no reliable marker, and an unreliable one fails open.** `NODE_ENV` is
   refuted above. `KUBERNETES_SERVICE_HOST` is wrong in both directions — developers run
   kind/minikube locally, and customers deploy on bare Docker hosts. A new
   `LOOPKNOWLEDGE_ENV=production` marker is circular: exactly as forgettable as
   `LOOPKNOWLEDGE_PG_URI`, and forgetting it fails **open** — a guard that silently does nothing
   when its input is absent is worse than no guard, because it manufactures confidence.
2. **The silent-stall risk does not materialize.** A pod that never becomes ready is one
   of the loudest states Kubernetes has: the Deployment shows `0/N ready`, the rollout
   stalls, and `progressDeadlineSeconds` surfaces `ProgressDeadlineExceeded`. Meanwhile
   `scripts/deploy-dev.sh` already fails the dev deploy on the readiness check. And the
   *default* production path is not the parked pod at all — it is D1's boot refusal,
   which exits non-zero and produces a container restart loop.
3. **Parsimony rung 1.** The residual risk after D1 + D4 + D5 is "an operator deliberately
   typed `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true` into a production manifest and
   ignored a not-ready pod". The mitigations for that scenario — the alarming name at
   manifest-authoring time and the 503 — already ship here.

The residual exposure is accepted and named: ephemeral mode is a **local-development
affordance**, and the defence is default-deny plus loud signals, not a lock. If evidence
later shows the mode reaching production manifests, the follow-up is a marker built on a
*positively asserted* production signal.

### Rejected — escalate permanent incapacity to the liveness probe so the container restarts

The Kubernetes spec assigns permanent failure to liveness, which is a real argument for
it. Rejected because restarting an ephemeral-mode container restarts it **into ephemeral
mode again** — an infinite restart loop that resolves nothing and destroys the
local-development affordance the opt-in exists to provide. It would also break the
invariant that `/v1/healthz` never touches the DB.

### Rejected — 200 with `db:'ephemeral'` in the body (the most peer-supported option)

Three of 18 peers do this. Rejected because it preserves precisely the failure mode this
milestone exists to kill: an orchestrator routing production traffic to a lossy instance.

### Rejected — repair `packages/api/scripts/smoke.sh` instead of deleting it

The script boots the server with no database and asserts a 201 — a workflow D1 makes
impossible. It is the only runtime workflow this change breaks, and it is wired to
nothing: its sole reference is the npm script that names it, with no CI job and no hook.
Its single assertion is already covered twice by suites that **do** run
(`packages/api/tests/contract/collections.contract.test.ts` in the CI `packages` job, and
the `s001-collection-crud` dogfood scenario against a real server and real Postgres).
Repairing it by provisioning Postgres would pay maintenance cost for zero marginal
coverage; repairing it by setting the ephemeral opt-in would make the repository's own
tooling the first documented consumer of the dangerous flag, normalizing exactly what D4
keeps abnormal. Deleted (parsimony rung 1).

## Non-goal — the worker deliberately does NOT honor the ephemeral opt-in

`packages/api/src/worker.ts` exits 1 when either the pool **or** the queue is missing, and
this ADR does not extend the opt-in to it. A worker with no database has no jobs table to
consume and nothing to write to, so an ephemeral worker is not a degraded mode — it is a
no-op process. The asymmetry between the two entrypoints is intentional; the obvious
"consistency" refactor that teaches the worker the flag would be a regression.

## Consequences

- Losing `LOOPKNOWLEDGE_PG_URI` becomes a loud, immediate, typed boot refusal with a non-zero
  exit, instead of a silently lossy server answering 2xx.
- A malformed URI fails at boot with a message naming the accepted prefixes, instead of
  connecting to a phantom localhost database through libpq defaults.
- The guard validates **shape, not connectivity**. A well-formed URI pointing at a dead
  host still boots; the pre-existing readiness probe then reports `503 db:'fail'`. A
  boot-time `SELECT 1` is deliberately out of scope — it would add a startup failure mode
  on transient DB unavailability, which is what readiness exists to handle.
- `scripts/deploy-dev.sh` gates on both probes, so an accidental ephemeral deploy now
  fails the dev deploy loudly — the gate working as designed.
- The published OpenAPI document (served at /v1/openapi.json) gains one enum member on
  `checks.db`; the widening is additive for consumers that parse.
- `pnpm --filter looprag-api smoke` stops existing (see the rejection above); the
  CHANGELOG `Removed` entry names the two suites that retain the coverage. A non-empty
  `Removed` section makes this release a **major** bump per
  `.claude/rules/cycle-release.md`.
- Local development keeps its no-database story, behind one deliberately ugly variable.

## Cross-references

- Plan: `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md` (ADRs D1–D7)
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md`
- Audit that raised it twice: `.claude/knowledge-base/audits/2026-07-25-system-design.md` (EST-1, SIS-2, TRD-11)
- Superseded draft: `system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`
- Error-handling rule behind the typed error: `.claude/rules/error-handling.md`
- Parsimony rule behind reusing `zod` and deleting the smoke script: `.claude/rules/parsimony-ladder.md`
- Negative-case discipline behind the exact-message assertions: `.claude/rules/testing.md`
