# Blueprint — r4-api-openapi-public (completion)

> Goal: migrate the remaining v1 handlers to appear in `GET /v1/openapi.json` using
> `@hono/zod-openapi`. NO code changes in this cycle — this is a design blueprint.
> Slug: `r4-api-openapi-public`. Date: 2026-06-20.

## Summary of the decisive finding

`@hono/zod-openapi@0.18.4`'s `app.openapi(route, handler)` **registers the route in the
spec AND mounts REQUEST validators** for `query`/`params`/`headers`/`cookies`/`body`, but it
**NEVER runtime-validates the RESPONSE body**. The `responses` schemas in `createRoute` are
consumed only by `registerPath(route)` for spec generation. Therefore:

- The response is **compile-time type-checked only** (`c.json(...)` is typed against the
  route's declared response schema by TS); there is **no runtime response validation**.
- The real rework risk of Pattern B is NOT the response — it is the **automatic REQUEST
  validation**, which returns **HTTP 400** on failure (the `@hono/zod-validator` default),
  whereas every existing handler returns **HTTP 422** for the same validation failures.

Evidence:
- `node_modules/.pnpm/@hono+zod-openapi@0.18.4_hono@4.12.25_zod@3.25.76/node_modules/@hono/zod-openapi/dist/index.js:73-148`
  — the `openapi` method body. It calls `this.openAPIRegistry.registerPath(route)` (line 74),
  then pushes a `zValidator` ONLY for `route.request.query` (77), `route.request.params` (81),
  `route.request.headers` (85), `route.request.cookies` (89), and `route.request.body.content`
  (93-135). **`route.responses` is never referenced in the handler-mounting path** — no response validator is ever pushed.
- `node_modules/.pnpm/@hono+zod-validator@0.4.3_hono@4.12.25_zod@3.25.76/node_modules/@hono/zod-validator/dist/index.js:29-30`
  — `if (!result.success) { return c.json(result, 400); }` — the default request-validation
  failure status is **400**, not 422.

---

## Coverage Corner 1 — Integration Tests

### How `openapi.contract.test.ts` asserts the spec today

`packages/api/tests/contract/openapi.contract.test.ts` boots a real app via `createApp({})` and
issues `app.request('/v1/openapi.json')` (an in-process Hono request — no network). It then
parses the JSON and asserts on `spec.openapi`, `spec.info.title`, `spec.paths`:

- L10-17: `spec.openapi === '3.1.0'` and `spec.info.title` matches `/rag/i`
  (`packages/api/tests/contract/openapi.contract.test.ts:10-17`).
- L19-28: `paths.length >= 3` and `paths` contains `/v1/healthz`,
  `/v1/documents/{doc_id}/chunks`, `/v1/chunks/{id}`
  (`packages/api/tests/contract/openapi.contract.test.ts:19-28`).
- L30-36: `spec.paths['/v1/healthz'].get.responses['200']` is defined
  (`...:30-36`).
- L38-46: `spec.paths['/v1/documents/{doc_id}/chunks'].get.parameters` includes `doc_id`
  (`...:38-46`).
- L48-54: spec is **auth-exempt** — `createApp({ authVerifier: new BearerAuthVerifier('secret-key') })`
  then `GET /v1/openapi.json` returns 200, NOT 401 (`...:48-54`). This passes because `app.doc(...)`
  is mounted in `createApp` BEFORE `app.use('/v1/*', bearerAuth(...))`
  (`packages/api/src/server/app.ts:259-277`).
- L56-60: a non-exempt route (`GET /v1/collections`) returns 401 when auth is enabled
  (`...:56-60`).

Note the OpenAPI path syntax uses `{param}` (e.g. `/v1/documents/{doc_id}/chunks`), while Hono's
router uses `:param` (e.g. `/v1/documents/:doc_id/chunks`). `createRoute({ path })` uses the
`{param}` form; `app.openapi` rewrites it internally with
`route.path.replaceAll(/\/{(.+?)}/g, "/:$1")` before calling `this.on(...)`
(`.../dist/index.js:139`). For Pattern A (`registerPath` + plain `app.get`) the developer must
write BOTH forms by hand: `{param}` in `createRoute.path` and `:param` in `app.get` — exactly as
`chunks.ts` does today (`packages/api/src/server/handlers/chunks.ts:38` vs `:92`).

### How to test "all v1 routes present"

Add to `openapi.contract.test.ts` a data-driven test that asserts every expected `{method, path}`
pair appears in `spec.paths`. The canonical list of all 33 routes is in
`## Per-handler route inventory` below. Shape:

```ts
const EXPECTED: ReadonlyArray<[string, string]> = [
  ['get',  '/v1/healthz'],
  ['post', '/v1/collections'],
  ['get',  '/v1/collections'],
  ['get',  '/v1/collections/{id}'],
  // ... all 33 entries from the inventory table, in {param} form ...
];
it.each(EXPECTED)('spec documents %s %s', (method, path) => {
  expect(spec.paths[path]?.[method]).toBeDefined();
});
```

This is the regression net that proves the migration is complete and stays complete. It reads the
spec via the same `app.request('/v1/openapi.json')` boundary the existing tests use — no mocks,
real `createApp({})`.

### Regression guard for the 74 existing 422 assertions

`grep -rn "422" packages/api/tests --include="*.test.ts" | wc -l` → **74** assertions across
`documents.contract.test.ts`, `webhooks.contract.test.ts`, `api-keys.contract.test.ts`,
`retrievals.contract.test.ts`, `documents-upload.contract.test.ts`, `members.contract.test.ts`,
`answers.contract.test.ts`. Any migration approach MUST keep these green. Pattern A keeps them
green by construction (handler body unchanged). Pattern B with a request schema would route
malformed input through `zValidator` → **400** before the handler runs, breaking these 422
assertions (see ADR D1).

---

## Coverage Corner 2 — Dependencies

No new dependencies are needed. The migration uses only the already-installed surface.

| Package | Installed version | Evidence | Role |
|---|---|---|---|
| `@hono/zod-openapi` | `0.18.4` | `node_modules/.pnpm/@hono+zod-openapi@0.18.4_hono@4.12.25_zod@3.25.76/node_modules/@hono/zod-openapi/package.json` (`"version": "0.18.4"`) | `OpenAPIHono`, `createRoute`, `z`, `app.openapi`, `app.openAPIRegistry`, `app.doc` |
| `hono` | `4.12.25` | pnpm dir suffix `_hono@4.12.25` | base `Hono` class |
| `zod` | `3.25.76` (single version) | `ls node_modules/.pnpm | grep '^zod@'` → only `zod@3.25.76` | schema authoring |
| `@hono/zod-validator` | `0.4.3` | `node_modules/.pnpm/@hono+zod-validator@0.4.3_.../package.json` | request validator used internally by `app.openapi` |
| `@asteasolutions/zod-to-openapi` | `7.3.4` | `node_modules/.pnpm/@asteasolutions+zod-to-openapi@7.3.4_zod@3.25.76/...` | `OpenAPIRegistry.registerPath` / `registerComponent` |

### API surface relevant to the migration

- `app.openAPIRegistry.registerPath(route)` — registers a route in the spec WITHOUT mounting a
  handler. Signature:
  `node_modules/.pnpm/@asteasolutions+zod-to-openapi@7.3.4_zod@3.25.76/node_modules/@asteasolutions/zod-to-openapi/dist/openapi-registry.d.ts:95`.
  This is what `chunks.ts:89-90` uses today.
- `app.openapi(route, handler, hook?)` — registers the route AND mounts the handler with request
  validators; `hook` defaults to `this.defaultHook`
  (`.../@hono/zod-openapi/dist/index.js:73`).
- `app.openAPIRegistry.registerComponent('securitySchemes', name, obj)` — registers a raw
  security scheme component. Signature:
  `.../@asteasolutions/zod-to-openapi/dist/openapi-registry.d.ts:108`.
- `new OpenAPIHono(init?)` accepts `init.defaultHook`
  (`.../@hono/zod-openapi/dist/index.js:36-41`). `createApp` currently calls `new OpenAPIHono()`
  with NO init (`packages/api/src/server/app.ts:245`) → **no defaultHook is set today**.

### The zod-instance question (resolved — NOT a problem)

The `z` re-exported by `@hono/zod-openapi` is literally `require("zod").z`
(`.../@hono/zod-openapi/dist/index.js:26 'z: () => import_zod.z'`, `:33 'var import_zod = require("zod")'`).
At load time the lib runs `extendZodWithOpenApi(import_zod.z)`
(`.../@hono/zod-openapi/dist/index.js:238`), which patches the **shared singleton** zod prototype
(adding `.openapi()`). Because the whole monorepo resolves a SINGLE zod version (`zod@3.25.76` —
verified via `ls node_modules/.pnpm | grep '^zod@'`), the `z` used by the contract package
(`packages/core/src/contract/**` all `import { z } from 'zod'` — e.g.
`packages/core/src/contract/retrieval/retrieve-params.ts:1`) is the **same object** that the lib
extended. Consequence:

- Existing `@usetheo/rag/contract/*` Zod schemas (plain `zod`) CAN be used directly as
  `createRoute` request/response `schema` values — no re-import, no `.openapi()` registration
  required, no cross-instance `instanceof` failure. (The lib's only runtime check is
  `schema instanceof import_zod.ZodType` at `.../dist/index.js:99`, which passes for plain-zod
  schemas since it is the same `ZodType`.)
- Optional refinement: contract schemas without `.openapi('Name')` render as inline schemas in the
  spec (not `$ref`-shared `components/schemas`). That is cosmetic; it does not block the goal.

---

## Coverage Corner 3 — Tools

- `vitest` — the contract-test runner (`packages/api/tests/contract/*.contract.test.ts`).
  `app.request(path)` is Hono's in-process test client — no real socket, fast, deterministic.
- `grep`/`rg` — to enumerate routes and count 422 assertions (commands recorded inline above).
- TypeScript compiler (`tsc`)/`vue-tsc`-equivalent in the api package — **the only enforcer of the
  Pattern-B compile-time response typing**. Because `app.openapi` does not runtime-validate the
  response, the response-schema correctness is caught (if at all) by `tsc`. If the api package
  builds with loose handler typing, Pattern B's "type safety" benefit is weaker than it appears.
- No spec linter (e.g. `@redocly/cli` / `spectral`) is wired today. Adding one is OUT OF SCOPE for
  this slice but worth a backlog note: the `all-routes-present` vitest test (Corner 1) is the
  pragmatic substitute.

---

## Coverage Corner 4 — Techniques

### `createRoute(...)` — declarative route definition

`createRoute({ method, path, request?, responses, tags?, security? })`. The `path` uses
`{param}` placeholders. See the two working exemplars in the repo:
- Full migration exemplar (`app.openapi`): `packages/api/src/server/handlers/healthz.ts:13-27`.
- Register-only exemplar (`registerPath` + plain `app.get`):
  `packages/api/src/server/handlers/chunks.ts:36-74` (route defs) + `:89-90` (register calls) +
  `:92-122` (plain handlers).

### `c.req.valid('param'|'query'|'json')` — Pattern B input access

Under `app.openapi`, validated input is read via `c.req.valid('param')`, `c.req.valid('query')`,
`c.req.valid('json')`. This is ONLY populated when the route declares the matching
`request.params/query/body` schema (the lib pushes the validator conditionally —
`.../dist/index.js:75-135`). If a route omits `request`, no validator runs and `c.req.valid(...)`
has nothing — the handler keeps using `c.req.param()`/`c.req.query()`/`c.req.json()` as today.

### `registerPath(route)` — Pattern A

`app.openAPIRegistry.registerPath(route)` populates the spec without touching routing. The handler
stays `app.get/post/...`. Zero coupling between spec and request/response validation. This is the
deliberate choice already documented in-code at `packages/api/src/server/handlers/chunks.ts:9-13`
and `:86-90` ("Handler wiring uses plain app.get() to avoid zod-openapi handler type strictness").

### `registerComponent('securitySchemes', ...)` — security scheme

```ts
app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'Workspace API key as Bearer token (see /v1/api_keys).',
});
```

Then each protected route declares `security: [{ bearerAuth: [] }]` inside its `createRoute`. The
component reference renders under `components.securitySchemes` in the emitted doc. Signature:
`.../@asteasolutions/zod-to-openapi/dist/openapi-registry.d.ts:108`. The auth-exempt routes
(`/v1/healthz`, `/v1/openapi.json`) MUST NOT declare `security` (mirror the auth-exempt mounting
order in `packages/api/src/server/app.ts:256-277`).

### `defaultHook` and response-validation behavior

- `defaultHook` is an `OpenAPIHono` constructor option
  (`.../@hono/zod-openapi/dist/index.js:36-41`). It is the post-validation hook applied to EVERY
  `app.openapi` route's REQUEST validators. `createApp` does not set it today
  (`packages/api/src/server/app.ts:245` → `new OpenAPIHono()`).
- A `defaultHook` could be used to convert the default 400 into a 422 to preserve the existing
  contract IF Pattern B were chosen with request schemas. Shape:
  `new OpenAPIHono({ defaultHook: (result, c) => { if (!result.success) return c.json({ error: 'validation_error', details: result.error.flatten() }, 422); } })`.
  This is a global behavior change to `createApp` and would interact with the existing handlers'
  bespoke 422 bodies (each handler emits its own error envelope — e.g. `collections.ts:105`
  `{ error: 'validation_error', details }`, `retrievals.ts:145` `{ error: 'invalid_request', ... }`).
  Reconciling 33 routes' bespoke error shapes with one global hook is high-risk — see ADR D1.
- **Response validation: there is none at runtime.** Confirmed by the absence of any
  `route.responses` reference in the handler-mounting path of `app.openapi`
  (`.../dist/index.js:73-148`). The response `schema` only feeds the generated spec.

---

## ADRs

### D1 — Migration pattern: recommend **Pattern A (register-only) for all 8 handlers** (hybrid only where free)

**Context.** Two patterns populate the spec:
- Pattern A: `app.openAPIRegistry.registerPath(createRoute(...))` + keep `app.get/post/...`
  (what `chunks.ts` does). Spec populated; handler untouched; no request/response validation
  coupling.
- Pattern B: `app.openapi(createRoute(...), handler)` — automatic REQUEST validation (400 on
  failure) + compile-time response typing (NO runtime response validation).

**Decision.** Use **Pattern A (register-only)** for all 7+1 handlers
(collections, documents, documents-content, retrievals, answers, webhooks, api-keys, members).
Do NOT migrate to `app.openapi`.

**Rationale (evidence-backed).**
1. **The literal goal — "all handlers appear in `/v1/openapi.json`" — is fully satisfied by
   Pattern A.** `registerPath` is the exact mechanism `chunks.ts` already proved works
   (`packages/api/src/server/handlers/chunks.ts:89-90` → the route shows in the spec; asserted by
   `openapi.contract.test.ts:26-27`).
2. **Pattern B changes request-failure status from 422 → 400.** The lib mounts a `zValidator`
   for any declared `request.{query,params,body}` (`.../@hono/zod-openapi/dist/index.js:75-135`),
   and `@hono/zod-validator` returns **400** on failure
   (`.../@hono/zod-validator/dist/index.js:29-30`). The codebase has **74 assertions on 422**
   in the contract suite. Pattern B with request schemas breaks them unless every route's
   validation is funneled through a `defaultHook` that re-emits the handler-specific 422 envelope
   — and the envelopes differ per handler (`collections.ts:105` vs `retrievals.ts:142-149` vs
   `webhooks.ts:44-47` vs `api-keys.ts:34-37`). That reconciliation is rework + risk with no user
   benefit.
3. **Pattern B's headline "type safety" is compile-time only.** `app.openapi` does NOT
   runtime-validate the response (`.../dist/index.js:73-148` never reads `route.responses` in the
   mount path). So Pattern B does not make responses safer at runtime; it only adds a `tsc`
   constraint that several handlers cannot satisfy cleanly because their responses are repository
   DTOs (`collections.ts:109` returns `repository.create(...)` whose type is not a Zod-derived
   shape) and lib-validated objects returned as-is (`answers.ts:101` returns lib `Answer`;
   `retrievals.ts:195` returns `{ trace_id, results: scored }`). Pinning these to a route response
   schema is busywork that buys runtime nothing.
4. **Lowest risk / zero rework.** Pattern A touches only the registration site of each handler
   (add `createRoute` defs + `registerPath` calls), exactly mirroring the established `chunks.ts`
   structure. No handler logic, no status codes, no error envelopes change. All 74 existing 422
   assertions stay green by construction.

**When a hybrid (Pattern B) is acceptable.** Only `healthz` already uses `app.openapi`
(`healthz.ts:26`) and SHOULD stay that way (it has no request input and a trivial literal
response, so there is no 422/400 tension and the response type is clean). For the 8 domain
handlers, no route has a response that is BOTH a clean Zod shape AND has no manual 422 path —
so the free-hybrid set is empty. Recommendation: leave `healthz` on Pattern B, put everything else
on Pattern A. Revisit Pattern B per-route only after a future slice introduces a `defaultHook`
that standardizes the 422 envelope (backlog: `r4-api-openapi-request-validation`).

**Consequences.** Spec is complete and accurate for documentation/codegen consumers. Request
validation remains the handlers' own responsibility (status quo). The spec's documented request
schemas (from `createRoute.request`) are descriptive, not enforced by the framework — acceptable
because the handlers already enforce equivalent validation and return richer error bodies.

### D2 — Security scheme: register `bearerAuth` via `registerComponent` and tag protected routes

**Context.** `app.doc('/v1/openapi.json', {...})` in `createApp`
(`packages/api/src/server/app.ts:259-269`) declares `openapi`, `info` — but **no
`components.securitySchemes` and no global `security`**. Consumers reading the spec cannot tell
that `/v1/*` (except healthz + openapi.json) requires a Bearer token, even though
`app.use('/v1/*', bearerAuth(authVerifier))` enforces it at runtime
(`packages/api/src/server/app.ts:277`; auth-exempt order proven by `openapi.contract.test.ts:48-60`).

**Decision.** Register a single `bearerAuth` HTTP-bearer security scheme via
`app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer' })`
in `createApp` (alongside the `app.doc(...)` call). Add `security: [{ bearerAuth: [] }]` to every
`createRoute` for routes under `/v1/*` that the bearer middleware protects. Do NOT add `security`
to `/v1/healthz` (auth-exempt) or to `/v1/openapi.json` (it is not a `createRoute` — it is
`app.doc`).

**Rationale.** Bearer is the actual scheme (`packages/api/src/server/middleware/auth.ts:60`
`bearerAuth`). Documenting it makes generated SDKs attach the `Authorization: Bearer` header.
`registerComponent` is the supported API for raw components
(`.../@asteasolutions/zod-to-openapi/dist/openapi-registry.d.ts:101-114`). Per-route `security`
(rather than a single global `security` in `app.doc`) lets healthz stay correctly unauthenticated,
matching the runtime auth-exempt order in `app.ts:256-277`.

**Consequences.** The spec now documents auth. The `registerComponent` call MUST run before
`getOpenAPI31Document` is generated — i.e. inside `createApp` near `app.doc(...)`. Ordering note:
`registerComponent` and `registerPath` can be called in any order relative to each other; the doc
is generated lazily on each `GET /v1/openapi.json` (`app.doc` handler at `.../dist/index.js`
`doc = (path, configure) => this.get(path, (c) => {... getOpenAPI31Document(config) ...})`), so
all registrations done during `createApp` are present by request time.

---

## Recommended design for r4-api-openapi-public

**Net: Pattern A for all 8 domain handlers; keep `healthz` on Pattern B; register `bearerAuth`
and tag protected routes; add an `all-routes-present` contract test.**

### Per-handler plan (pattern + work)

| Handler file | Pattern | Work |
|---|---|---|
| `healthz.ts` | B (keep) | No change — already `app.openapi` (`healthz.ts:26`). |
| `chunks.ts` | A (done) | No change — already `registerPath` (`chunks.ts:89-90`). |
| `collections.ts` | **A** | Add `createRoute` defs (5) + `registerPath` calls; add `security`. |
| `documents.ts` | **A** | Add `createRoute` defs (10) + `registerPath`; add `security`. |
| `documents-content.ts` | **A** | Add `createRoute` defs (3) + `registerPath`; add `security`. |
| `retrievals.ts` | **A** | Add `createRoute` def (1) + `registerPath`; add `security`. |
| `answers.ts` | **A** | Add `createRoute` def (1) + `registerPath`; add `security`. |
| `webhooks.ts` | **A** | Add `createRoute` defs (6) + `registerPath`; add `security`. |
| `api-keys.ts` | **A** | Add `createRoute` defs (3) + `registerPath`; add `security`. |
| `members.ts` | **A** | Add `createRoute` defs (4) + `registerPath`; add `security`. |

### Exact `createRoute` shape (Pattern A) — copy the chunks.ts idiom

```ts
import { createRoute, z } from '@hono/zod-openapi';

const listCollectionsRoute = createRoute({
  method: 'get',
  path: '/v1/collections',                      // {param} form for path params
  security: [{ bearerAuth: [] }],               // D2 — protected route
  request: {
    query: z.object({ limit: z.string().optional(), offset: z.string().optional() }),
  },
  responses: {
    200: {
      content: { 'application/json': {
        schema: z.object({ items: z.array(z.object({ id: z.string(), name: z.string().nullable() }).passthrough()) }),
      } },
      description: 'List collections in the caller workspace',
    },
  },
  tags: ['collections'],
});

export function registerCollectionsRoutes(app, repository, webhookDeps?) {
  app.openAPIRegistry.registerPath(listCollectionsRoute);   // spec only
  // ... registerPath for the other 4 routes ...
  app.get('/v1/collections', async (c) => { /* UNCHANGED handler */ });
  // ... unchanged handlers ...
}
```

Notes:
- Response schemas may be approximate (`.passthrough()` / reuse `@usetheo/rag/contract/*` schemas
  where they exist — they CAN be used directly per Corner 2). Since responses are NOT runtime
  validated (the decisive finding), an approximate response schema is documentation, not a
  correctness contract. Prefer reusing contract schemas (e.g.
  `@usetheo/rag/contract/retrieval` `RetrievalResponseSchema`,
  `@usetheo/rag/contract/webhook` endpoint schemas) for fidelity, but inline `z.object` is
  acceptable for handlers returning repository DTOs.
- Path-param routes need the `{param}` form in `createRoute.path` and the matching `:param` form
  stays in the existing `app.get(':param')`. Do NOT change the `app.get` paths.
- `request.body` in `createRoute` for POST/PATCH is **descriptive only** under Pattern A (no
  validator is mounted because the handler is plain `app.post`, not `app.openapi`). Document it for
  consumers; the handler keeps its own validation + 422.

### Security registration (in `createApp`, next to `app.doc`)

```ts
// packages/api/src/server/app.ts — near line 259, before/after app.doc(...)
app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'Workspace API key as a Bearer token.',
});
```

### The test that asserts every v1 route is in the spec

Extend `packages/api/tests/contract/openapi.contract.test.ts` with the data-driven `it.each`
over the full 33-route list (see Corner 1). Also assert the security scheme is documented:

```ts
it('documents the bearerAuth security scheme', async () => {
  const spec = await (await createApp({}).request('/v1/openapi.json')).json();
  expect(spec.components?.securitySchemes?.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
});
it('protected route declares security; healthz does not', async () => {
  const spec = await (await createApp({}).request('/v1/openapi.json')).json();
  expect(spec.paths['/v1/collections']?.get?.security).toEqual([{ bearerAuth: [] }]);
  expect(spec.paths['/v1/healthz']?.get?.security).toBeUndefined();
});
```

These keep using the real `createApp({})` + `app.request('/v1/openapi.json')` boundary — no mocks.

---

## Per-handler route inventory

All routes under the 8 domain handlers. Path column shows the OpenAPI `{param}` form (what goes in
`createRoute.path`); the live Hono handler uses `:param`. "Reads" = request inputs the handler
consumes. "Status" = status codes returned. Pattern column = recommended migration pattern.

| # | Handler (file:line) | Method | Path ({param} form) | Reads | Statuses | Response shape | Pattern |
|---|---|---|---|---|---|---|---|
| 1 | collections.ts:100 | POST | /v1/collections | json: `{name?, metadata?}` (.strict) | 201, 422 | Collection | A |
| 2 | collections.ts:112 | GET | /v1/collections | query: `limit?, offset?`; hdr out `X-Total-Count` | 200 | `{items: Collection[]}` | A |
| 3 | collections.ts:121 | GET | /v1/collections/{id} | param: `id` | 200, 404 | Collection | A |
| 4 | collections.ts:128 | PATCH | /v1/collections/{id} | param `id`; json `{name?, metadata?}` (.strict) | 200, 404, 422 | Collection | A |
| 5 | collections.ts:142 | DELETE | /v1/collections/{id} | param `id` | 204, 404 | (empty) | A |
| 6 | documents.ts:332 | POST | /v1/documents/raw | json: `{collection_id, name, content, mode?, idempotency_key?, metadata?}` | 202, 200(idempotent), 404, 413, 422, 503 | Document | A |
| 7 | documents.ts:408 | POST | /v1/documents/url | json: `{collection_id, name, url, mode?, idempotency_key?, metadata?}` | 202, 200, 404, 422, 503 | Document | A |
| 8 | documents.ts:468 | GET | /v1/documents | query: `collection_id?, limit?, offset?`; hdr out `X-Total-Count` | 200 | `{items: Document[]}` | A |
| 9 | documents.ts:481 | GET | /v1/documents/{id} | param `id` | 200, 404 | Document | A |
| 10 | documents.ts:488 | PATCH | /v1/documents/{id} | param `id`; json `{name?, metadata?}` (.strict) | 200, 404, 422 | Document | A |
| 11 | documents.ts:502 | DELETE | /v1/documents/{id} | param `id` | 204, 404 | (empty) | A |
| 12 | documents.ts:536 | POST | /v1/documents/{id}/retry | param `id` | 202, 404, 422, 503 | Document | A |
| 13 | documents.ts:565 | POST | /v1/documents | multipart: `file, collection_id, name?, metadata?` | 202, 200, 404, 413, 422, 503 | Document | A |
| 14 | documents.ts:584 | PUT | /v1/documents/{id}/raw | param `id`; json `{content}` | 202, 404, 413, 422, 503 | Document | A |
| 15 | documents.ts:629 | PUT | /v1/documents/{id}/url | param `id`; json `{url}` | 202, 404, 422, 503 | Document | A |
| 16 | documents-content.ts:33 | GET | /v1/documents/{id}/content | param `id` | 200, 404 | `{content: string}` | A |
| 17 | documents-content.ts:49 | GET | /v1/documents/{id}/summary | param `id` | 200, 404, 503 | `{summary, document_id}` | A |
| 18 | documents-content.ts:93 | PUT | /v1/documents/{id}/file | param `id`; multipart `file` | 202, 404, 413, 422, 503 | Document | A |
| 19 | retrievals.ts:129 | POST | /v1/retrievals | json: `{query, strategy?, top_k?, filter?, collection_id}` (.strict) | 200, 400, 404, 422, 501, 503 | `{trace_id, results: ScoredChunk[]}` | A |
| 20 | answers.ts:61 | POST | /v1/answers | json: `{question, collection_id, top_k?}` (.strict) | 200, 400, 404, 422, 503 | Answer (lib) | A |
| 21 | webhooks.ts:40 | POST | /v1/webhook_endpoints | json: CreateWebhookEndpointParams | 201, 422 | WebhookEndpoint (+secret once) | A |
| 22 | webhooks.ts:53 | GET | /v1/webhook_endpoints | query: `limit?, cursor?` | 200 | `{items, next_cursor}` | A |
| 23 | webhooks.ts:60 | GET | /v1/webhook_endpoints/{id} | param `id` | 200, 404 | WebhookEndpoint | A |
| 24 | webhooks.ts:67 | PATCH | /v1/webhook_endpoints/{id} | param `id`; json UpdateWebhookEndpointParams | 200, 404, 422 | WebhookEndpoint | A |
| 25 | webhooks.ts:82 | DELETE | /v1/webhook_endpoints/{id} | param `id` | 204, 404 | (empty) | A |
| 26 | webhooks.ts:90 | GET | /v1/webhook_deliveries | query: `limit?, cursor?, endpoint_id?` | 200 | `{items, next_cursor}` | A |
| 27 | api-keys.ts:30 | POST | /v1/api_keys | json: `{name, user_id?}`; role admin | 201, 403, 422 | `{...key, token}` (token once) | A |
| 28 | api-keys.ts:75 | GET | /v1/api_keys | role admin | 200 | `{items: ApiKey[]}` | A |
| 29 | api-keys.ts:80 | DELETE | /v1/api_keys/{id} | param `id`; role admin | 204, 404 | (empty) | A |
| 30 | members.ts:34 | GET | /v1/members | role admin | 200 | `{items: Member[]}` | A |
| 31 | members.ts:39 | POST | /v1/members | json: `{email, role}`; role admin | 201, 409, 422 | Member | A |
| 32 | members.ts:56 | PATCH | /v1/members/{user_id} | param `user_id`; json `{role}`; role admin | 200, 404, 409, 422 | Member | A |
| 33 | members.ts:71 | DELETE | /v1/members/{user_id} | param `user_id`; role admin | 204, 404, 409 | (empty) | A |

**Totals:** 33 routes across 8 domain handlers (+ already-in-spec: `/v1/healthz`,
`/v1/documents/{doc_id}/chunks`, `/v1/chunks/{id}` = 3 → 36 total v1 routes once complete).
Per the prompt's "7 remaining handlers" framing the documents pair (documents + documents-content)
is one domain; counted as files there are 8 handler files to touch (collections, documents,
documents-content, retrievals, answers, webhooks, api-keys, members).

### Rework risks

1. **Status-code regression (the big one) — AVOIDED by Pattern A.** Pattern B mounts request
   validators that return 400, colliding with 74 existing 422 assertions
   (`@hono/zod-validator/dist/index.js:29-30`). Pattern A does not mount validators, so no
   regression.
2. **Path-form mismatch.** Forgetting the `{param}` vs `:param` duality yields a route in the spec
   under the wrong path or a 404 at runtime. Mitigation: copy the chunks.ts idiom verbatim and
   cover with the `all-routes-present` `it.each` test.
3. **Security tagging drift.** If a new protected route omits `security: [{ bearerAuth: [] }]`,
   the spec under-documents auth. Mitigation: the "protected route declares security" test asserts
   at least the representative routes; a fuller assertion can iterate all non-healthz paths.
4. **Response-schema fidelity is cosmetic only.** Because responses are not runtime-validated, an
   inaccurate response schema mis-documents but does not break runtime. Low risk; prefer reusing
   `@usetheo/rag/contract/*` schemas where available.
5. **`registerComponent` timing.** Must run inside `createApp` before the first
   `GET /v1/openapi.json`. Since the doc is generated lazily per request and all registrations
   happen during `createApp`, this is satisfied by placing the call next to `app.doc(...)`
   (`packages/api/src/server/app.ts:259`).

---

## References (all resolve on disk)

- `packages/api/src/server/app.ts` (createApp, app.doc, auth-exempt order) — :245, :256-277.
- `packages/api/src/server/handlers/healthz.ts` (Pattern B exemplar) — :13-27.
- `packages/api/src/server/handlers/chunks.ts` (Pattern A exemplar) — :9-13, :36-74, :86-90, :92-122.
- `packages/api/src/server/handlers/{collections,documents,documents-content,retrievals,answers,webhooks,api-keys,members}.ts` (route inventory).
- `packages/api/src/server/middleware/auth.ts:60` (bearerAuth).
- `packages/api/tests/contract/openapi.contract.test.ts` (existing spec assertions).
- `node_modules/.pnpm/@hono+zod-openapi@0.18.4_hono@4.12.25_zod@3.25.76/node_modules/@hono/zod-openapi/dist/index.js` — :26, :33, :36-41, :73-148, :238 (the decisive no-response-validation evidence).
- `node_modules/.pnpm/@hono+zod-validator@0.4.3_hono@4.12.25_zod@3.25.76/node_modules/@hono/zod-validator/dist/index.js:29-30` (default 400).
- `node_modules/.pnpm/@asteasolutions+zod-to-openapi@7.3.4_zod@3.25.76/node_modules/@asteasolutions/zod-to-openapi/dist/openapi-registry.d.ts:95,108` (registerPath, registerComponent).
- `packages/core/src/contract/retrieval/retrieve-params.ts:1` (contract uses plain `zod`; single zod version → safe to reuse).
