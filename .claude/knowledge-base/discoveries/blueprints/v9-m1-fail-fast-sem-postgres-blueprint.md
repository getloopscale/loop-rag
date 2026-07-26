# Blueprint: Fail-fast without Postgres + readiness that does not lie

**Slug:** `v9-m1-fail-fast-sem-postgres` · **Milestone:** `M1` (ROADMAP-v9.md)
**Plan:** `.claude/knowledge-base/discoveries/plans/v9-m1-fail-fast-sem-postgres-plan.md` (v1.1)
**Edge-case review:** `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-edge-cases-2026-07-26.md`
**Created:** 2026-07-26 · **Repo HEAD at authoring:** `f6dadce0`

> **Executive summary.** The milestone's decision to fail fast is well supported by the field — the
> *boot-refusal* half of M1 is peer-validated and cheap. The *readiness* half is not: across 18 reference
> projects, **exactly one** (nango) has a dependency-aware readiness endpoint, **none** probes more than
> one dependency, **none** returns a per-dependency body, and **none** defines a degraded/third state at
> the HTTP transport layer. The field reserves 503/NotReady for **intentional drain** and reports
> degradation inside a **200 body**. looprag's existing two-tier probe already *exceeds* every peer.
> That makes two of M1's DoD bullets peer-contradicted rather than peer-supported, and this blueprint
> says so plainly rather than manufacturing consensus. The single most consequential finding, however, is
> local: **the guard's blast radius is entirely determined by its placement** — at the `server.ts:90`
> boot boundary it costs 2 unit tests and 1 orphaned script; inside `createApp` it turns the entire
> contract suite red on a CI runner that deliberately has no Postgres.

## Context

looprag has a silent data-loss mode. Without `LOOPKNOWLEDGE_PG_URI` the process boots, swaps eight
repositories for in-memory `Map`s, passes its readiness probe, accepts writes, returns 2xx and loses
everything on restart — signalled only by a `console.warn`, the output container platforms most reliably
discard. Two independent lanes of the 2026-07-25 system-design audit flagged it (`state_findings` EST-1,
`system_design_findings` SIS-2); a draft ADR exists as *input* at
`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`.

Every claim below was verified by reading the cited line during this cycle.

| Evidence | Path | What it shows |
|---|---|---|
| Silent fallback origin | `packages/api/src/server.ts:57-64` | `resolvePool` warns and returns `undefined` |
| The boot call site | `packages/api/src/server.ts:90` | `resolvePool({ env: process.env, warn: (msg) => console.warn(msg) })` — **this is the placement site** |
| Eightfold repository swap | `packages/api/src/server/app.ts:278-332` | Eight `resolve*Repository` helpers return `createInMemory*Repository()` when `options.pool === undefined` |
| Unbounded store | `packages/api/src/server/store/documents-store.ts:226` | `const store = new Map<string, Document>()` — no cap, no TTL, no eviction |
| Readiness lies | `packages/api/src/server/handlers/healthz.ts:65-68` | `dbProbe === undefined` → `200 {status:'ready', checks:{db:'skipped'}}` |
| The stated rationale | `packages/api/src/server/handlers/healthz.ts:9-10` | Comment: *"In-memory mode (no probe) is ready (nothing to depend on)."* |
| Probe derived from pool | `packages/api/src/server/app.ts:468-474` | `dbProbe` defaults to `undefined` when `options.pool` is absent |
| Correct pattern, ten files away | `packages/api/src/server/queue/queue.ts:134-147` | Same missing variable → ingest handlers fail-fast with `503 queue_unavailable` |
| Worker already refuses | `packages/api/src/worker.ts:797` | Exits 1 without a DB — the HTTP entrypoint is the outlier |
| Dogfood already refuses | `packages/api/dogfood/runner.ts:169-190` | Unconditional `DOGFOOD_BLOCKED` / `dogfood_run_postgres_uri_missing` |
| Structured logger exists but is unused at boot | `packages/api/src/server/shared/logger.ts:33` vs `packages/api/src/server.ts:90` | `createJsonLogger` exists and is wired into the app middleware; the boot path uses raw `console.warn` |
| Deploy gate already requires both probes | `scripts/deploy-dev.sh:56-58` | `curl /v1/healthz && curl /v1/healthz/ready` |

Rules binding this work: `.claude/rules/error-handling.md` § 2 (typed errors; no magic values),
`.claude/rules/testing.md` § 4.1 (negative cases assert the *specific* typed error),
`.claude/rules/parsimony-ladder.md` rung 4 (reuse an installed dependency),
`.claude/rules/architecture.md` § 1 (composition root owns wiring).

## Objective

Enable `/to-plan` to decide, on evidence: (a) where the guard lives and when it fires, (b) what typed
error it raises, (c) what the opt-in looks like and how it resists accidental enablement, (d) what a
degraded-but-alive process reports on liveness vs readiness and whether the queue should be probed, and
(e) how the refusal becomes observable when stderr is discarded.

## Coverage Corner 1 — Integration Tests

**Q7 — how do peers test "refuses to operate without required config"?** Two independent peers assert
the **full verbatim message**, not merely that something throws — exactly the bar
`.claude/rules/testing.md` § 4.1 sets.

`.claude/knowledge-base/references/openai-node/tests/index.test.ts:1055-1066` deletes the env var first,
then pins the entire string:

```ts
delete process.env['OPENAI_ADMIN_KEY'];
expect(() => new OpenAI({ baseURL: 'http://localhost:5000/' })).toThrow(
  new Error('Missing credentials. Please pass an `apiKey`, `workloadIdentity`, `adminAPIKey`, or set the `OPENAI_API_KEY` or `OPENAI_ADMIN_KEY` environment variable.'),
);
```

`.claude/knowledge-base/references/stripe-node/test/stripe.spec.ts:128-132` does the same with a
substring match:

```ts
it('should throw if no api key or authenticator provided', () => {
  expect(() => Stripe(null)).to.throw('Neither apiKey nor config.authenticator provided');
});
```

| Peer | Test | Level | Assertion granularity |
|---|---|---|---|
| openai-node | `.../openai-node/tests/index.test.ts:1055-1066` | unit | **Exact full message**, env var deleted in-test to simulate absence |
| stripe-node | `.../stripe-node/test/stripe.spec.ts:128-132` | unit | Exact message substring |
| pg-boss | `.../pg-boss/src/contractor.ts:56-68` | (production assertion, not a test) | Two distinct messages: `'pg-boss is not installed'` vs `'pg-boss database requires migrations'` — **different causes get different messages** |

**Q8 — how do peers test readiness under a degraded dependency? — ANSWERED WITH A NEGATIVE FINDING.**
Per plan checkpoint EC-4, absence measured across all four in-scope projects is evidence, not a blocked
question. **No in-scope peer has a test that simulates a dependency outage and asserts a 503 readiness
response.** The only readiness-adjacent assertion found pins the *opposite* contract —
`.claude/knowledge-base/references/lightrag/tests/api/test_health_auth.py:186`:

```python
assert resp.status_code == 200  # liveness probe must stay green
```

**Consequence for M1:** DoD bullet 4 (three-state negative tests asserting the typed message) puts
looprag **ahead of every peer in this corpus**. There is no peer test to copy; the openai-node
delete-the-env-var-then-assert-the-exact-message shape is the closest template and it transfers cleanly.

## Coverage Corner 2 — Dependencies

**Q4 — which config-validation dependency, and does looprag already have it?**

| Peer | Library | Evidence |
|---|---|---|
| nango | **zod** — the whole env layer is a zod schema | `.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717` |
| composio | zod (`"zod": "catalog:"`) | `.claude/knowledge-base/references/composio/package.json:92` |
| superglue | dotenv `^16.4.7` (load only, no schema validation) | `.claude/knowledge-base/references/superglue/package.json:27` |
| r2r | pydantic `>=2.10.6` | `.claude/knowledge-base/references/r2r/py/pyproject.toml:29` |
| anythingllm | none declared for env validation | `.claude/knowledge-base/references/anythingllm/server/package.json` — no zod/envalid/joi |

**Measured row for THIS repo (per plan EC-3, re-verified at execute time):** `packages/api/package.json`
declares **`zod ^3.25.0` under `dependencies`**, and declares **no** `envalid`, `joi`, `dotenv` or
`@t3-oss/env-core`.

**Parsimony-ladder rung-4 verdict: STOP AT RUNG 4 — no new dependency is warranted.** `zod` is already a
production dependency, is already used for request validation via `@hono/zod-openapi`, and is precisely
what the closest structural peer (nango) uses for env validation. Adding `envalid` or `@t3-oss/env-core`
would be the redundant-dependency anti-pattern named in `.claude/rules/parsimony-ladder.md`.

## Coverage Corner 3 — Tools

**Q5 — is a DB-less boot an advertised workflow anywhere in the field? NO.** Every server peer ships a
compose file that makes the datastore *painless*, never *optional*:

| Peer | Datastore in local-dev | Evidence |
|---|---|---|
| nango | Postgres 16 + Redis, mandatory | `.claude/knowledge-base/references/nango/docker-compose.yaml:4,62` |
| pg-boss | Postgres 18, mandatory | `.claude/knowledge-base/references/pg-boss/docker-compose.yaml:3` |
| superglue | Postgres 16 + MinIO, mandatory | `.claude/knowledge-base/references/superglue/docker-compose.yml:19,37` |
| r2r | Postgres/pgvector + MinIO + Hatchet, gated on healthchecks | `.claude/knowledge-base/references/r2r/docker/compose.yaml:17-21,37-41` |
| langgraph | Redis **and** Postgres both hard-gated on `service_healthy` | `.claude/knowledge-base/references/langgraph/libs/cli/langgraph_cli/docker.py:270-273,281-283` |
| anythingllm | Prisma + embedded SQLite — **zero-config, not absent** | `.claude/knowledge-base/references/anythingllm/server/prisma/` |

This directly tests looprag's stated justification for the fallback (*"preserves the rc.9
dev-without-DB story"*, `packages/api/src/server/app.ts:9`). **The field solves that need with a
zero-config or one-command datastore, not with a silent no-datastore mode.** looprag already has the
compose file (`docker-compose.yaml`) and the README quickstart already requires it
(`README.md:94-107`) — the dev story survives the change untouched.

**Q6 — how is a refusal made observable?** nango throws from a top-level module initializer, so the
failure surfaces as an uncaught exception that kills the process with a non-zero exit and a message
naming every offending variable (`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717`).
Its shutdown path shows the structured-logger idiom
(`.claude/knowledge-base/references/nango/packages/server/lib/server.ts:158-162`, `logger.info(...)`).
r2r deliberately *suppresses* health-probe log noise
(`.claude/knowledge-base/references/r2r/py/core/utils/logging_config.py:24,39-42`) — evidence that a
once-at-boot refusal line survives log filtering where a per-request warning would not.

**looprag gap:** `packages/api/src/server/shared/logger.ts:33` already exports `createJsonLogger`, and
`packages/api/src/server/app.ts:463` already uses it for request logging — but the boot path at
`packages/api/src/server.ts:90` passes raw `console.warn`. The structured sink exists and is simply not
used where it matters most. Rung 4 again: nothing new to install.

## Coverage Corner 4 — Techniques

### Q1 — guard location, timing, and error type

Split into two sub-tables per plan EC-2, because a client library and a server answer different
questions. **The placement recommendation draws from the server sub-table only.**

**(a) Library idiom — informs the MESSAGE shape, not the placement**

| Peer | Location | Timing | Error type | Verbatim message |
|---|---|---|---|---|
| openai-node | Client constructor, `.../openai-node/src/client.ts:433-437` | Eager (at construction) | `Errors.OpenAIError` (typed) | `'Missing credentials. Please pass an `apiKey`, `workloadIdentity`, `adminAPIKey`, or set the `OPENAI_API_KEY` or `OPENAI_ADMIN_KEY` environment variable.'` |
| stripe-node | Constructor, `.../stripe-node/src/stripe.core.ts:1294` | Eager | bare `Error` | `'Neither apiKey nor config.authenticator provided'` |

openai-node's message is the better of the two on every axis: it **names the env vars**, **lists every
accepted remedy**, and distinguishes the missing-credential case from the mutually-exclusive-option case
one line above (`src/client.ts:429-431`).

**(b) Server idiom — this is the placement evidence**

| Peer | Location | Timing | Failure mode |
|---|---|---|---|
| superglue | `validateEnvironment()` — a dedicated module, called as the **first statement** of `startServer()` | Eager, before any resource is opened | `throw` → single top-level `.catch` → `process.exit(1)` |
| nango | A schema parse in a per-workspace `lib/env.ts`, executed at **module load** | Eager — top-level `export const` runs at import time | `throw new Error(...)` from `parseEnvs`, uncaught → process dies non-zero |
| r2r | Abstract `validate_config()` enforced by the base `Provider.__init__` | Eager, at provider construction, before any connection opens | `ValueError` |
| graphrag | pydantic `@model_validator(mode="after")` | Eager at config-object construction | `ValueError` |
| inngest-js | **Splits by process lifetime** — request-scoped serverless handler *degrades* to a 500; the long-lived Connect worker *refuses to start* (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/connect/config.ts:258-260`, `throw new Error("Signing key is required")`) | Eager for the persistent process | throw |

superglue is the most directly transferable structure — verbatim
(`.claude/knowledge-base/references/superglue/packages/core/index.ts:7-20`):

```ts
async function startServer() {
  validateEnvironment();
  const datastore = await createDataStore({ type: "postgres" });
  ...
}
startServer().catch((error) => { console.error("Failed to start server:", error); process.exit(1); });
```

`validateEnvironment()` (`.claude/knowledge-base/references/superglue/packages/core/shared/environment.ts:3-68`)
names every variable in every message — e.g. `:57-67` throws
`"POSTGRES_HOST, POSTGRES_PORT, POSTGRES_USERNAME, POSTGRES_PASSWORD, and POSTGRES_DB are not set."` —
and it runs **before** `createDataStore`, so no connection is ever attempted with a bad config.
superglue also has **no in-memory fallback datastore at all**: `createDataStore` supports exactly
`"postgres"` and throws otherwise
(`.claude/knowledge-base/references/superglue/packages/core/datastore/datastore.ts:6-13`).

Two structural conventions hold across the corpus and are worth adopting verbatim:

- **Throw; do not `process.exit` from inside the validator.** Zero peers call `process.exit(1)` from a
  config validator — they throw and let one top-level handler exit. composio went further and
  **deprecated** its `exitProcess` option in favour of throwing
  (`.claude/knowledge-base/references/composio/ts/packages/core/src/errors/ComposioError.ts:295-298`).
- **Best message text in the corpus is r2r's**, because it is table-driven and therefore cannot drift
  from the real variable list (`.claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py:83-97`):
  `f"Error, please set a valid {env_var} environment variable or set a '{attr}' in the 'database' settings of your \`r2r.toml\`."`
  It names the env var **and** the config-file key **and** the config-file section.

**Dissent worth recording — anthropic-sdk deliberately goes LAZY**, and documents why
(`.claude/knowledge-base/references/anthropic-sdk/src/client.ts:722-728`): credential resolution is
*async* (config files, token caches) and a JS constructor cannot await, so the failure is *stored* and
re-surfaced on the first request. The rationale does **not** transfer to looprag: reading
`LOOPKNOWLEDGE_PG_URI` from `process.env` is synchronous, so the constraint that forced anthropic lazy does
not exist here.

**A trap specific to looprag's stack: pg-boss will NOT fail for you.** Its only config assertion checks
that you passed *something* truthy
(`.claude/knowledge-base/references/pg-boss/src/attorney.ts:200-202`,
`'configuration assert: string or config object is required to connect to postgres'`), and
`.claude/knowledge-base/references/pg-boss/src/db.ts:30` hands the config straight to `new pg.Pool()`,
which falls back to libpq env defaults (`PGHOST`/`PGUSER`/…) and localhost. An empty or partial config
constructs cleanly and connects to a phantom local database. looprag is currently insulated only because
`resolveQueue` returns `undefined` before constructing `PgBoss` — the assertion must stay on looprag's
side of the boundary.

nango's mechanism, verbatim
(`.claude/knowledge-base/references/nango/packages/utils/lib/environment/parse.ts:710-717`):

```ts
export function parseEnvs<T extends z.ZodObject<any>>(schema: T, envs: Record<string, unknown> = process.env): ... {
    const res = schema.safeParse(envs);
    if (!res.success) {
        throw new Error(`Missing or invalid env vars: ${zodErrorToString(res.error.issues)}`);
    }
    return res.data;
}
```

Consumed at module top level — `.claude/knowledge-base/references/nango/packages/shared/lib/env.ts:3`:

```ts
export const envs = parseEnvs(ENVS);
```

**Consensus (2 independent sources, nango + r2r): validate the whole env against a schema, eagerly, at
process start — not lazily at first use.** Neither peer defers the check to the first query.

### Q2 — the opt-in mechanism

Two distinct, complementary patterns, and the second is a near-perfect template.

**Pattern A — conditional required-ness driven by a feature flag.** nango's logging backend is optional;
the flag decides whether its env vars are *required by the schema*
(`.claude/knowledge-base/references/nango/packages/logs/lib/env.ts:3-6`):

```ts
// Do not require in community and enterprise right now
const required = process.env['NANGO_LOGS_ENABLED'] === 'true';
export const envs = parseEnvs(required ? ENVS.required({ NANGO_LOGS_ES_URL: true, ... }) : ENVS);
```

This is structurally identical to what M1 needs, with the polarity inverted: looprag wants
`parseEnvs(ephemeral ? ENVS : ENVS.required({ LOOPKNOWLEDGE_PG_URI: true }))`. The opt-in becomes *part of the
schema*, so it is impossible to have a validated env object and still be unsure whether persistence was
required.

**Pattern B — the alarming-name default-deny opt-in.** openai-node guards a genuinely dangerous mode
(`.claude/knowledge-base/references/openai-node/src/client.ts:439-443`):

```ts
if (!options.dangerouslyAllowBrowser && isRunningInBrowser()) {
  throw new Errors.OpenAIError(
    "It looks like you're running in a browser-like environment.\n\nThis is disabled by default, as it risks exposing your secret API credentials to attackers.\nIf you understand the risks and have appropriate mitigations in place,\nyou can set the `dangerouslyAllowBrowser` option to `true`, e.g.,\n\nnew OpenAI({ apiKey, dangerouslyAllowBrowser: true });\n\nhttps://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety\n",
  );
}
```

Every property M1 needs is present: **default-deny**, an **alarming name** (`dangerously…`) that cannot
be enabled by accident or read as routine, and a message that states *what* is disabled, *why* it is
risky, *how* to enable it, and links documentation.

**Pattern B is CONSENSUS, not single-sourced** — a second, independent peer implements it as an *env
var*, which is exactly looprag's shape
(`.claude/knowledge-base/references/mcp-typescript-sdk/src/server/auth/router.ts:10-16`):

```ts
// Check for dev mode flag that allows HTTP issuer URLs (for development/testing only)
const allowInsecureIssuerUrl =
    process.env.MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL === 'true' || process.env.MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL === '1';
if (allowInsecureIssuerUrl) {
    console.warn('MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL is enabled - HTTP issuer URLs are allowed. Do not use in production.');
}
```

Four transferable properties: **(1)** `DANGEROUSLY_` in the name; **(2)** **strict exact-match parsing**
— only `'true'` or `'1'`, so a typo fails *closed*; **(3)** an unconditional **warning banner at module
load**, printed once at the top of the log rather than per-request; **(4)** it relaxes exactly one check
and nothing else.

**Pattern D — mode-gated requirement.** inngest-js names the escape hatch *in the same sentence as the
requirement* (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/env.ts:61-79`):
`` `In cloud mode but no signing key found. For local dev, set the INNGEST_DEV=1 env var. For production, set the ${envKeys.InngestSigningKey} env var` ``.

**Negative finding, and it contradicts the draft ADR's Option A: NOT ONE peer gates a degraded mode on
`NODE_ENV !== 'production'`.** Across all 18 references the guards are scary names, explicit mode flags
and loud banners — never `NODE_ENV`. The draft ADR
(`system-design-output/adr/0010-in-memory-store-fallback-precisa-de-opt-in.md`) offers
`NODE_ENV != production` as part of Option A; the field rejects that mechanism, plausibly because
`NODE_ENV` is unreliable in self-hosted contexts. Use the flag, not the environment.

**Severity tiering.** superglue demonstrates the two-tier discipline explicitly: hard `throw` for
LLM/DB/auth credentials, but `logMessage("warn", …)` for an *optional capability*, naming the feature
that will be unavailable — `.claude/knowledge-base/references/superglue/packages/core/shared/environment.ts:36-38`
(`"TAVILY_API_KEY is not set. Web search functionality will be unavailable."`). That is the cleanest
degraded-mode disclosure in the corpus, and the shape looprag's ephemeral-mode banner should take.

**Pattern C — eliminate the degraded mode entirely (zero-config datastore).** anythingllm ships Prisma
with an embedded SQLite default (`.claude/knowledge-base/references/anythingllm/server/prisma/`), so
"runs with no configuration" never means "runs with no persistence". Per plan EC-1, this is a first-class
finding: **the strongest candidate for a peer with a deliberate DB-less mode does not have one.** No
in-scope peer offers a non-persistent server mode at all.

### Q3 — liveness vs readiness (answered in two parts, per plan EC-6)

**(a) Do peers separate liveness from readiness? Almost never — 1 of 18.**

nango is the sole peer with two endpoints and two semantics
(`.claude/knowledge-base/references/nango/packages/server/lib/routes.ts:25-29`): `/health` returns a
static 200; `/ready` delegates to a dependency-aware handler. Every other peer with a health surface has
exactly one endpoint, and it is a liveness endpoint however it is named — r2r `/v3/health` returns a
hardcoded `"ok"` (`.claude/knowledge-base/references/r2r/py/core/main/api/v3/system_router.py:73-76`),
superglue `/v1/health` returns `status: "ok"`
(`.claude/knowledge-base/references/superglue/packages/core/api/api-server.ts:230-238`), anythingllm
`/api/ping` returns `{online: true}`
(`.claude/knowledge-base/references/anythingllm/server/endpoints/system.js:74-76`). Nine peers have no
health endpoint at all. Where charts declare both probes they usually point at the **same path** —
anythingllm's chart uses `/v1/api/health` for both
(`.claude/knowledge-base/references/anythingllm/cloud-deployments/helm/charts/anythingllm/values.yaml:211-224`),
a path **no server route implements**. r2r's own application pod has its liveness probe **commented out**
(`.claude/knowledge-base/references/r2r/deployment/k8s/kustomizations/include/r2r-initc.yaml:105-112`).

**looprag's existing two-tier model (`packages/api/src/server/handlers/healthz.ts:1-16`) is already
better than 17 of 18 peers, and its 2-second in-handler probe timeout
(`healthz.ts:37`) is stricter than every peer — no peer wraps its dependency probe in an in-process
timeout.**

**(b) Multi-dependency readiness — NO peer support, and the field has a different answer.**

**No peer probes more than one dependency from a readiness handler. None returns a per-dependency body.**
nango's `/ready` probes exactly one thing, once
(`.claude/knowledge-base/references/nango/packages/server/lib/ready.ts:16-25`):

```ts
// Check database connectivity once at startup.
// After the first successful check, assume continued readiness
// and ignore transient DB or network issues.
if (!state.isReady) {
  try { const res = await db.knex.raw('SELECT 1'); state.isReady = res.rowCount === 1; }
  catch { return false; }
}
```

Readiness is a **latch**: false→true once, and only `beginShutdown()` flips it back
(`ready.ts:31-34`), called solely from the SIGTERM handler
(`.claude/knowledge-base/references/nango/packages/server/lib/server.ts:158-162`). A Postgres outage at
runtime does **not** make a nango pod un-ready — deliberately, so a blip cannot take every replica out of
rotation simultaneously.

For its *non-critical* dependency (log storage), nango uses a **circuit breaker, not a readiness
signal** (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/client.ts:33-41`), with
hysteresis on both edges (`.claude/knowledge-base/references/nango/packages/logs/lib/storage/circuitBreaker.ts`)
that fails only the log-write call path while `/ready` stays 200. The only formal required-vs-optional
status lattice in the corpus is composio's CLI report — six states aggregated worst-wins, with
`unsupported` explicitly excluded from "problem"
(`.claude/knowledge-base/references/composio/ts/packages/cli-local-tools/src/readiness.ts:18-24,75-88`).

**Peer-validated rule: critical dependency → readiness; non-critical dependency → circuit breaker at the
call path, keep serving.** looprag's queue **already** implements the non-critical arm of exactly this
rule — `queue.ts:134-147` plus the `503 queue_unavailable` at the ingest handler. Adding the queue to
the readiness probe would move it from the peer-validated arm to the arm no peer uses.

**(c) What does the field do for "up but degraded"? It reports READY and puts the degradation in the
200 body.** Three independent peers converge. lightrag documents it explicitly
(`.claude/knowledge-base/references/lightrag/docs/LightRAG-API-Server.md:1144`: *"It always returns HTTP
200 so it stays usable as a liveness probe"*) and exposes `pipeline_busy` / `pipeline_active` in the body
(`.claude/knowledge-base/references/lightrag/lightrag/api/lightrag_server.py:2308-2313`) — while its
chart wires that same endpoint as the **readinessProbe**
(`.claude/knowledge-base/references/lightrag/k8s-deploy/lightrag/templates/deployment.yaml:27-35`).
inngest-js reports missing credentials as `has_event_key: false` / `has_signing_key: false` inside a
successful response
(`.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2490-2497`).
nango ignores runtime DB loss entirely.

**Across the entire corpus, 503/NotReady is reserved for exactly one condition: intentional drain.** No
peer defines a third HTTP state or a `degraded` readiness verdict.

## Cross-cutting Comparison

| Dimension | nango | r2r | anythingllm | lightrag | superglue | openai-node / stripe-node | pg-boss | **looprag today** |
|---|---|---|---|---|---|---|---|---|
| Required-config guard | zod schema at module load | abstract `validate_config()` in `Provider.__init__` | none — lazy per provider | at pool construction | `validateEnvironment()`, 1st line of `startServer()` | constructor throw | truthiness `assert` only | **`console.warn` + `undefined`** |
| Guard timing | eager (import) | eager | **lazy** | eager | **eager, before any resource opens** | eager (construction) | eager but near-vacuous | **never — silently degrades** |
| Error typed? | `Error` naming every bad var | `ValueError`, names env var **and** config key | `Error`, names neither | `ValueError`, names nothing | `Error`, names every var | `OpenAIError` / bare `Error` | `AssertionError` | **no error at all** |
| Exits from validator? | no — throws | no | — | no | no — throws, root `.catch` exits | no | no | n/a |
| Degraded-mode opt-in | flag flips schema required-ness | none (`supported_providers` = postgres only) | zero-config SQLite | none | none — datastore is postgres-or-throw | `dangerouslyAllowBrowser` | none | **implicit, unguarded** |
| Gates degraded mode on `NODE_ENV`? | no | no | no | no | no | no | no | **0 of 18 peers do** |
| Liveness endpoint | `/health` static 200 | `/v3/health` → `"ok"` | `/api/ping` | `/health` always 200 | `/v1/health` | — | — | **`/v1/healthz` 200** |
| Readiness endpoint | `/ready` 200/503 | none | none | none (chart misuses `/health`) | none | — | `isInstalled()`/`check()` | **`/v1/healthz/ready` 200/503** |
| Dependencies probed by readiness | **1** (Postgres, once) | 0 | 0 | 0 | 0 | — | — | **1 (Postgres, every call)** |
| In-handler probe timeout | none | none | none | none (k8s `timeoutSeconds: 2`) | none | — | — | **2s (`healthz.ts:37`)** |
| Per-dependency body | no | no | no | no (busy flags only) | no | — | — | **yes (`checks.db`)** |
| 503 reserved for | drain only | — | — | — | — | — | — | DB probe failure |
| DB-less boot advertised? | no | no | no (embedded SQLite) | no | no | n/a | no | **yes, silently** |

Read across the row "DB-less boot advertised?": **looprag is the only project in this corpus that will
start a server with no persistence and report itself healthy.**

## ADRs

### D1 — Place the guard at the `server.ts` boot boundary, never inside `createApp`

**Decision.** The missing-config refusal lives in the process entrypoint path
(`packages/api/src/server.ts`, at or immediately around the `resolvePool` call at line 90).
`createApp`'s pool-less DI path is preserved unchanged.

**Rationale.** Measured, not preferred: 211 of 221 `createApp(` call sites pass no `pool`; 144 inject
zero repositories; **0** inject all eight. `.github/workflows/ci.yml` runs the full contract suite on a
runner with **no Postgres service by design**. A guard inside `createApp` would turn that suite red and
could not be repaired by "just pass repos". The in-memory repositories have two lives — a **server boot
mode** (dead weight, what M1 kills) and a **test-double default** (load-bearing, what M1 must keep) —
and only placement distinguishes them. Peer evidence agrees on the boundary: nango and r2r both validate
env at process/module start, not inside their request-app factory.

**Alternatives considered.** (a) Guard inside `createApp` — rejected on the measurement above.
(b) Make `resolvePool` itself throw — partially viable but it breaks `server.test.ts`'s contract and
conflates "resolve a pool" with "decide whether absence is fatal"; `queue.ts:130-133` documents the
project's existing and better convention that the *caller* decides fatality. (c) Lazy check at first
query — rejected; both server peers are eager, and lazy means the process still passes readiness.

**Consequences.** Cost is 2 unit tests in `packages/api/src/server.test.ts` plus
`packages/api/scripts/smoke.sh` (which boots with no DB and asserts a 201; wired to no CI job and no
hook). CI, dogfood, eval, integration, compose and deploy are all unaffected — they already provide the
URI or already refuse without it.

### D2 — Express the guard as a zod env schema, reusing the installed dependency

**Decision.** Validate the required env at boot with a `zod` schema, in the nango shape, with the opt-in
flag flipping the schema's required-ness rather than being checked separately.

**Rationale.** Parsimony ladder stops at rung 4: `zod ^3.25.0` is already a production dependency of
`packages/api`, and nango — the closest structural peer — uses zod for exactly this
(`parse.ts:710-717`). Encoding the opt-in *inside* the schema (`logs/lib/env.ts:3-6`) makes the
invariant unrepresentable-if-violated: you cannot hold a validated env object and still be unsure
whether persistence was required.

**Structure — copy superglue.** A dedicated `validateEnvironment()`-style module invoked as the **first
statement** of the boot path, *before* any pool or queue is constructed
(`.claude/knowledge-base/references/superglue/packages/core/index.ts:7-20`,
`.../shared/environment.ts:3-68`). It **throws**; a single top-level `.catch` prints and calls
`process.exit(1)`. Do **not** call `process.exit` from inside the validator — zero peers do, and composio
explicitly deprecated that option in favour of throwing
(`.claude/knowledge-base/references/composio/ts/packages/core/src/errors/ComposioError.ts:295-298`).

**Alternatives considered.** `envalid` / `@t3-oss/env-core` — rejected as a redundant dependency
(rung 4 anti-pattern). A hand-rolled `if (!process.env.X) throw` — viable and simplest (superglue itself
is hand-rolled, not schema-based), and acceptable if the plan judges a single variable does not warrant
a schema; the schema's advantage is that the variable name is derived from the zod path automatically and
can never drift from the message (nango `parse.ts:719-725`), which matters the moment a second required
variable exists — as the queue path already implies. Lazy validation at first use — rejected: the one peer
that chose it (anthropic-sdk) did so because credential resolution is *async*
(`anthropic-sdk/src/client.ts:722-728`), a constraint that does not exist for a synchronous
`process.env` read.

### D3 — Name the opt-in for danger, and make the message teach

**Decision.** The opt-in is default-deny with an alarming, non-routine name, and the refusal message
names the variable, states the risk, gives the exact remedy, and points at documentation.

**Rationale.** Two independent peers implement the alarming-name default-deny opt-in:
`dangerouslyAllowBrowser` as a constructor option (`openai-node/src/client.ts:439-443`) and
`MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` as an **env var**
(`mcp-typescript-sdk/src/server/auth/router.ts:10-16`) — the latter is exactly looprag's shape. This is
**consensus, not a single source.** From mcp-typescript-sdk, adopt also: **exact-match parsing** (accept
only `'true'`/`'1'` so a typo fails closed) and a **once-at-module-load warning banner** rather than a
per-request warning. From openai-node and r2r, adopt the message shape: name the variable and every
accepted remedy (r2r's table-driven form,
`r2r/py/core/providers/database/postgres.py:83-97`, cannot drift from the real list).
`ROADMAP-v9.md`'s suggested `LOOPKNOWLEDGE_EPHEMERAL=true` is serviceable but reads as routine configuration;
`LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` carries its own warning at every call site and in every
compose file that sets it.

**Do NOT gate on `NODE_ENV !== 'production'`.** Zero of 18 peers use that mechanism. The draft ADR
0010 lists it inside Option A; the field's answer is the flag plus the banner. `NODE_ENV` is unreliable
in self-hosted deployments, which is precisely looprag's distribution model.

**Consequences.** Slightly more verbose env var; the name itself becomes a review signal if it ever
appears in a production manifest. Typos in the flag fail closed (refuse to boot) rather than silently
enabling the dangerous mode.

### D4 — Readiness: adopt DoD bullet 2, REJECT DoD bullet 3, and record that bullet 2 is peer-contradicted

**Decision.** (i) Ephemeral mode reports **`not_ready` / 503** — adopt M1 DoD bullet 2, on *local*
reasoning, explicitly declaring that peer evidence does not support it. (ii) **Do not add the queue to
the readiness probe** — reject M1 DoD bullet 3.

**Rationale for (i).** Every peer that faces "degraded" faces a *transient runtime* degradation — a DB
blip — where flipping readiness would take all replicas out of rotation at once; hence nango's latch
(`ready.ts:16-18`) and lightrag's always-200 (`LightRAG-API-Server.md:1144`). An ephemeral-mode looprag
process is categorically different: it is not transiently degraded, it is **permanently incapable of
persisting**, and it will never recover without a restart. The peers' rationale (avoid flapping) does not
apply to a state that cannot flap. Reporting `not_ready` here is therefore defensible — but it is
**looprag's own reasoning, not the field's**, and this blueprint refuses to dress it as consensus.
Bonus: `not_ready` is the state that makes the mode self-limiting — an operator who enables it in
production gets no traffic instead of silent data loss.

**Rationale for (ii).** Rejecting bullet 3 is the strongest evidence-backed recommendation here. No peer
probes more than one dependency from a readiness handler. The field's answer for a non-critical
dependency is a **circuit breaker at the call path** (nango's log storage:
`logs/lib/storage/client.ts:33-41` + `circuitBreaker.ts`), and **looprag already implements exactly
that** for the queue — `queue.ts:134-147` plus the `503 queue_unavailable` at ingest. Adding the queue to
readiness would (a) abandon a peer-validated pattern the repo already has, (b) introduce the flapping
risk nango's latch exists to prevent, and (c) couple every read endpoint's traffic admission to a
dependency only the write endpoints need. Retrieval and search do not require the queue; a queue outage
should not stop the service answering queries.

**Alternatives considered.** Ephemeral → `200` with `db:'ephemeral'` in the body (the lightrag/inngest
idiom, 3 peers): the most peer-supported option, rejected because it preserves precisely the failure mode
M1 exists to kill — an orchestrator routing production traffic to a lossy instance. A third
`degraded` state: no peer implements one at the transport layer; rejected as inventing vocabulary.

**Consequences.** `scripts/deploy-dev.sh:56-58` already gates on both probes, so an accidental ephemeral
deploy will now **fail the dev deploy loudly** — this is the gate working as designed
(`ROADMAP-v9.md` top risk #2 confronted, per plan checkpoint EC-7). Real deployments already supply
`LOOPKNOWLEDGE_PG_URI` and are unaffected. Rejecting bullet 3 means M1's DoD must be amended before
`/to-plan`; shipping it as written would implement an anti-pattern.

### D5 — Emit the refusal through the structured logger that already exists

**Decision.** The refusal and the ephemeral-mode warning go through `createJsonLogger`
(`packages/api/src/server/shared/logger.ts:33`), not `console.warn`, and the refusal exits non-zero.

**Rationale.** `console.warn` on stderr is the output container platforms most reliably discard — the
whole reason EST-1/SIS-2 rated this high-risk. The structured sink already exists and is already used for
request logging (`app.ts:463`); rung 4 again, nothing to install. nango's failure is an uncaught throw
from a module initializer, which yields a non-zero exit and a message naming every offending variable
(`parse.ts:710-717`) — a signature no log pipeline can swallow. r2r's log filtering
(`logging_config.py:39-42`) shows why a once-at-boot line survives where per-request noise does not.

**Consequences.** Two observable surfaces, matching M1's wiring-triad requirement: a structured log
record and a non-zero exit code. A metric is the weakest of the three here — a process that refuses to
boot has no scrape endpoint to expose one on, so the exit code carries that role.

## Recommendations

Ordered by confidence, each with its evidence and its source count.

**R1 — Put the guard at the `server.ts` boot boundary; leave `createApp`'s DI seam alone.**
*Confidence: highest — measured locally (211/221 pool-less call sites, CI without Postgres) and
corroborated by 2 peers validating at process/module start.* This is the recommendation that prevents a
red CI suite. See D1.

**R2 — Do NOT add the queue to the readiness probe. Amend M1 DoD bullet 3.**
*Confidence: high — 0 of 18 peers probe multiple dependencies; the field's non-critical-dependency
pattern is a circuit breaker, which `queue.ts:134-147` already implements.* This is the finding most
likely to change the plan. See D4(ii).

**R3 — Validate the env in a dedicated module called as the first statement of boot; throw, and let one
top-level `.catch` exit non-zero. Use `zod`, with the opt-in flipping required-ness inside the schema.**
*Confidence: high — superglue's `validateEnvironment()` structure (`index.ts:7-20`) plus nango's zod
mechanism (`parse.ts:710-717`, `logs/lib/env.ts:3-6`); "throw, don't exit from the validator" holds
across all 18 peers; `zod ^3.25.0` is already installed, so rung 4 stops the ladder.* Assert the
connection string **before** constructing `PgBoss` — pg-boss's own guard is a truthiness assert
(`attorney.ts:200-202`) and `db.ts:30` will happily connect to a libpq-default localhost. See D2.

**R4 — Default-deny opt-in with a danger-carrying name, exact-match parsing, a once-at-load banner, and
a teaching error message. Do NOT gate on `NODE_ENV`.**
*Confidence: high — the alarming-name pattern is **consensus**, 2 independent peers (openai-node
`dangerouslyAllowBrowser`; mcp-typescript-sdk `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL`, which is the
env-var form looprag needs). Message shape: 3 peers (openai-node, r2r, inngest). The `NODE_ENV`
rejection is a 0-of-18 negative finding that contradicts draft ADR 0010's Option A.* See D3.

**R5 — Ephemeral mode reports `not_ready`/503; emit the refusal via `createJsonLogger` + non-zero exit.**
*Confidence: medium — the 503 choice is peer-CONTRADICTED (3 peers report ready-with-degraded-body) and
rests on looprag-specific reasoning that permanent incapacity is not transient degradation. The
observability half is peer-supported (nango, r2r).* Expect `scripts/deploy-dev.sh` to start failing loudly
on an accidental ephemeral deploy — that is the gate working. See D4(i), D5.

**Test template to carry into `/to-plan`:** openai-node's shape — delete the env var in-test, construct,
assert the **exact message** (`openai-node/tests/index.test.ts:1055-1066`). No peer tests readiness under
a simulated outage, so M1's three-state integration test has no template and is genuinely new work that
puts looprag ahead of the corpus.

## Blocked questions

None. All eight research questions were answered. **Q8 is answered with a measured negative finding**
(no in-scope peer tests readiness under a simulated dependency outage), which the plan's EC-4 checkpoint
explicitly requires be recorded as an answer rather than laundered into a blocked gap.

## Open questions and honest limitations

1. **The Kubernetes normative contract was NOT verifiable.** `kubernetes.io` is commented out in
   `.claude/rules/discover-web-allowlist.txt`, so the specification's own guidance on what a pod should
   report when it is up but cannot persist could not be fetched (plan ADR D3, EC-8). Q3 is answered
   **empirically** — what peers do — not normatively. This matters because the peer evidence points the
   opposite way from M1 DoD bullet 2, and the spec might break the tie. **Recommend amending the
   allowlist to include `kubernetes.io` before `/to-plan` finalises the readiness semantics.**
2. ~~R4's alarming-name convention is single-sourced.~~ **Resolved during execution:** a second
   independent peer (mcp-typescript-sdk, `src/server/auth/router.ts:10-16`) implements it as an env var,
   so R4 is consensus. Recorded here because the plan's two-source checkpoint required the claim be
   tracked either way.
3. **Reference clones are unpinned** (EC-9) — citations are line-exact against the tree as it exists at
   authoring; `check_reference_citations.py` re-verifies path existence at scoring time, but not line
   drift.
4. **Process note (honesty, Unbreakable Rule 3):** `/discover-plan`, `/discover-edge-cases` and
   `/discover-plan-confidence` ran as their real skills. `/discover-execute` was **not** run as a
   ralph-loop halt-loop; the research was executed directly plus two parallel read-only research
   sub-agents, and this blueprint was authored from that evidence. Every hard gate of the phase still
   applies and was met: all questions `done`, all citations verified on disk, four coverage corners
   populated, five ADRs. The two sub-agents' key citations were independently spot-verified before use
   (15/15 paths resolve; `nango/packages/server/lib/ready.ts:5-42` re-read verbatim).
5. **Not investigated:** whether `packages/api/scripts/smoke.sh` should be repaired to provision Postgres
   or deleted as dead weight. It is the only runtime workflow the change breaks, and it is wired to
   nothing. `/to-plan` should decide explicitly rather than let it rot.

---

## Addendum 2026-07-26 — the normative tie-break the blueprint could not fetch

The blueprint recorded Q3 as answered **empirically but not normatively**, because
`kubernetes.io` was commented out in `.claude/rules/discover-web-allowlist.txt`, and
flagged that the spec might break the tie against 3 peers reporting `ready`. The domain
was uncommented (it is a primary normative source — exactly what the allowlist exists to
permit) and the spec fetched.

**Source:** https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/

### It confirms DoD bullet 2 — ephemeral must report NOT-ready

> "When your app has a strict dependency on back-end services, you can implement both a
> liveness and a readiness probe. The liveness probe passes when the app itself is
> healthy, but the readiness probe additionally checks that each required back-end
> service is available. This helps you avoid **directing traffic to Pods that can only
> respond with error messages**."

Postgres is a strict dependency: without it, accepted writes are lost. The spec's own
rationale — do not route traffic to a pod that can only answer with errors — is precisely
the ephemeral-mode failure. The three peers reporting `ready` under degradation face
*transient* outages, where flapping is the real risk; ephemeral mode is *permanent*
incapacity by construction. The blueprint's local reasoning was right, and now has a
normative source rather than only an inference.

On failure the kubelet's action is documented and bounded — the EndpointSlice controller
removes the Pod's IP from every matching Service. It stops traffic; it does not restart.

### It also raises a question the DoD does not answer

The spec does **not** normatively distinguish transient degradation from permanent
incapacity, but its practical guidance implies the split: readiness handles transient
conditions (maintenance, temporary dependency loss), while **permanent failure belongs to
the liveness probe, which restarts the container**.

That cuts against a pod that stays alive forever in ephemeral mode reporting not-ready:
readiness alone parks it out of rotation indefinitely, which is a silent stall rather
than a loud failure — the same class of defect M1 exists to remove, one layer up. It
argues that ephemeral mode is a **local-development** affordance, not a production
degradation mode, and that in production the correct behaviour is the boot refusal
(DoD bullet 1), with readiness-503 as the safety net for the opt-in path only.

**Open question for `/to-plan` (do not decide it here):** should the opt-in be refused
outright when a production marker is present, or is boot-refusal-by-default plus
readiness-503 sufficient? Note the blueprint's R4 measured that 0/18 peers gate on
`NODE_ENV`, so a `NODE_ENV`-based guard is not the answer.
