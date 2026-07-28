# Dependency Audit — v9-m3-external-call-resilience

Date: 2026-07-27
Mode: 2 (plan-bound) — cross-references
`.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` (v1.1) `## Dependencies`
Contract: [`deps-audit-golden-rule.md`](../../rules/deps-audit-golden-rule.md)

## Verdict

**`FAIL_MEDIUM`** (score cap 70)

**Hard caps triggered:** none. Golden-rule hard caps #1 (golden rule present), #2 (allowlist parses — the file
is empty, which parses), #3 (no CRITICAL/HIGH CVE on a **declared** dep) and #4 (plan `## Dependencies`
present and complete) all **pass**. `FAIL_MEDIUM` does **not** block `/plan-confidence`
(`deps-audit-golden-rule.md §1` — only `FAIL_INSECURE` and `INVALID_PLAN_DEPS` do), but it must be resolved by
a version bump or an allowlist entry before merge.

## Auditors run

| Auditor | Version | Status |
|---|---|---|
| `pnpm audit` | pnpm 10.34.4 | ran clean |
| `osv-scanner` | 1.9.2 (installed) | available; OSV.dev API queried directly for the NEW dependency |
| OSV.dev API | — | queried per-package for `cockatiel` and `opossum` |

No auditor was unavailable, so no `auditor_unavailable_*` finding applies.

## Plan cross-reference

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `cockatiel@^4.0.0` | New | n/a (not yet installed) — exists on registry at 4.0.0 | **yes — 0 vulns in OSV** | **yes** — two alternatives evaluated and rejected with reasons | **PASS** |
| `hono@^4.12.25` | Existing | ✔ 4.12.25 | **no — 3 MODERATE** | n/a | **FAIL_MEDIUM** |
| `@hono/node-server@^1.19.14` | Existing | ✔ 1.19.14 | **no — 1 MODERATE** | n/a | **FAIL_MEDIUM** |
| `vitest` (workspace dev) | Existing | ✔ 4.1.8 | transitive HIGH (`postcss`) | n/a | PASS_WITH_CAVEATS (soft, cap 89) |
| `@opentelemetry/api@^1.9.1` | Existing | ✔ 1.9.1 | yes | n/a | PASS |
| `pg-boss@^10.4.2` | Existing | ✔ 10.4.2 | yes | n/a | PASS |
| `openai@^6.41.0` | Existing | ✔ 6.42.0 | yes | n/a | PASS |
| `@anthropic-ai/sdk@^0.105.0` | Existing | ✔ 0.105.0 | yes | n/a | PASS |
| `cohere-ai@^8.0.0` | Existing | ✔ 8.0.0 | yes | n/a | PASS |

Every declared version resolves in the workspace at the declared range. No `plan_dep_version_unset`, no
`plan_missing_dependencies_section`.

## Findings

### F1 — `cve_medium_npm`: `hono@4.12.25` carries three MODERATE advisories

| Advisory | Vulnerable range | Installed | Fixed in |
|---|---|---|---|
| `hono/jsx` does not isolate context per request → cross-request data disclosure | `>=4.11.8 <4.12.27` | 4.12.25 | 4.12.27 |
| Server-side XSS via JSX escaping bypass in `cx()` | `>=4.0.0 <4.12.27` | 4.12.25 | 4.12.27 |
| AWS API Gateway v1 adapter can drop a repeated request header during de-duplication | `>=4.3.3 <4.12.27` | 4.12.25 | 4.12.27 |

**Exposure assessment (honest):** two of the three are `hono/jsx` issues and theo-rag's API serves JSON and
SSE, not JSX; the third is an AWS API Gateway adapter theo-rag does not use (it runs behind Traefik via
`@hono/node-server`). Exposure is therefore **plausibly nil** — but the golden rule scores the declared
version, not my reading of the blast radius, and I have not proven the JSX path is unreachable from every
route. Reporting it as a real MEDIUM is the honest call.

**Remediation (low risk, recommended):** `hono@4.12.32` is the current release and satisfies the existing
`^4.12.25` range. This is a **lockfile-only** update — no manifest edit, no semver-range change:

```
pnpm update hono --recursive
```

### F2 — `cve_medium_npm`: `@hono/node-server@1.19.14` carries one MODERATE advisory

| Advisory | Vulnerable range | Installed | Fixed in |
|---|---|---|---|
| Path traversal in `serve-static` on Windows via encoded backslash (`%5C`) | `<2.0.5` | 1.19.14 | 2.0.5 |

**Exposure assessment (honest):** the advisory is scoped to `serve-static` on **Windows**. theo-rag serves no
static files from this adapter and its deployment target is Linux containers. Exposure is plausibly nil.

**Remediation — and a real coupling this plan must not gloss over.** The fix version `2.0.5` is a **MAJOR**
bump from `1.19.14` (current latest `2.0.12`, `engines: {node: '>=20'}`, compatible with the repo's Node
22.22.2). But **task T0.2's entire evidence base was read from `@hono/node-server@1.19.14`'s
`dist/index.mjs`** — specifically the lazily-created `AbortController`
(`this[abortControllerKey] ||= new AbortController()` at `:117`), the `Request` construction with
`signal: abortController.signal` at `:52`, and the client-disconnect abort at `:591-596`. A major bump may
change those internals, which would invalidate the verified basis for T0.2's "read `c.req.raw.signal`
eagerly" requirement.

Therefore this bump **MUST NOT** be applied blind. Two acceptable paths:

1. **Bump and re-verify** — upgrade to `2.0.x`, then re-read the abort semantics in the new `dist/index.mjs`
   and re-confirm T0.2's eager-read requirement still holds (and update the plan's Evidence block with the new
   line numbers).
2. **Allowlist with sunset** — add an entry to `.claude/rules/deps-audit-allowlist.txt` recording that the
   advisory is Windows/`serve-static`-scoped and this deployment is neither, with a sunset ≤ 90 days, plus a
   `CHANGELOG.md` entry under `[Unreleased] § Changed` (`deps-audit-golden-rule.md §4`). MEDIUM does not
   require an ADR — only HIGH/CRITICAL do.

Both are legitimate. Choosing between them is a human call, so it is added to the plan's
`## Unresolved Questions` rather than decided here.

### F3 — soft warning (cap 89): transitive HIGH `postcss` rooted at `vitest`

`postcss` (HIGH — path traversal in source-map auto-loading, `<=8.5.17`) reaches the tree via
`vitest@4.1.8` → `@vitest/mocker@4.1.8`. Per `deps-audit-golden-rule.md §5`, a transitive CVE rooted at a
declared dep is a **soft warning capped at 89**, not a blocking finding. `vitest` is a dev-only test runner
and ships in no published artifact.

### F4 — out of scope: HIGH advisories NOT rooted at any plan-declared dep

Reported here for completeness so the reader does not mistake the audit for a clean bill of health on the
repository as a whole. These are **pre-existing** and **outside this plan's declared dependency set**, so they
do not affect the verdict:

| Package | Severity | Roots at | In scope for this plan? |
|---|---|---|---|
| `sharp` | HIGH | `@usetheo/rag` → optionalDependencies (`@huggingface/transformers` chain) | no |
| `fast-uri` | HIGH | `@usetheo/rag-mcp` deps + `@usetheo/rag-api` devDeps | no |
| `brace-expansion` | HIGH (×3) | deep tooling chain | no |
| `protobufjs` | MODERATE | `@usetheo/rag` → optionalDependencies | no |
| `tar` | MODERATE | `@usetheo/rag-api` deps | no |

Several of these sit under `@usetheo/rag`'s `optionalDependencies` — the surface `ROADMAP-v9.md §"M8"`
already targets for deletion (`@huggingface/transformers` / `createLocalReranker`). Removing that surface
would remove the `sharp` and `protobufjs` exposure as a side effect. Recorded as context, not as a claim that
M8 owns the CVE.

## Rule 9 evaluation of the NEW dependency

`deps-audit-golden-rule.md §2` makes a missing Rule 9 column a hard cap (`plan_new_dep_no_rule9_evaluation`).
The plan's row is populated and the evaluation is genuine — both alternatives were downloaded and read, not
merely named:

| Criterion (`CLAUDE.md §9` table) | `cockatiel@4.0.0` | `opossum@10.0.0` (rejected) |
|---|---|---|
| Last release | 2026-05-26 (2 months) — acceptable (< 6 months) | 2026-06-24 (1 month) — acceptable |
| License | MIT — compatible | Apache-2.0 — compatible |
| Transitive dependencies | **zero** | **zero** |
| TypeScript types | **first-party** (`dist/index.d.ts`, per-module `.d.ts`) | **none shipped**; `@types/opossum@8.1.9` lags `opossum@10.0.0` by two majors |
| Known CVEs (OSV.dev) | **0** | **0** |
| Supply-chain policy (`pnpm-workspace.yaml`: `minimumReleaseAge: 10080`, `trustPolicy: no-downgrade`) | published 2026-05-26, far outside the 7-day quarantine — **clears** | clears |
| Fitness for the specific need | bounded half-open admission (`dist/CircuitBreakerPolicy.js:193` counts `inFlight`; default `{calls:1}` at `:303`); `minimumRps` volume floor (`dist/breaker/SamplingBreaker.d.ts`); native `AbortSignal` threading | equivalent breaker semantics (`lib/circuit.js:711`/`:723`, `volumeThreshold` at `:992`) |

The decisive axis is TypeScript typing in a repo where `pnpm -r typecheck` is a hard gate. The rejection
reason is specific and verifiable, not "we preferred the other one".

**Placement check:** the plan declares `cockatiel` for `packages/api` (`private: true`) only. The published
`@usetheo/rag` manifest is untouched, and the plan's Global DoD asserts
`pnpm --filter @usetheo/rag test:deps` stays green. This is the correct placement per plan ADR D3 and
`architecture.md §2`.

## Remediation summary

| # | Action | Risk | Blocking? |
|---|---|---|---|
| 1 | `pnpm update hono --recursive` → 4.12.32 (within the existing `^4.12.25` range; lockfile only) | low | resolves F1 |
| 2 | Decide `@hono/node-server`: bump to 2.0.x **and re-verify T0.2's abort evidence**, OR allowlist with sunset + CHANGELOG | medium — a major bump may invalidate T0.2's verified internals | resolves F2 |
| 3 | Accept F3 as a soft caveat (dev-only, not published) | low | no |
| 4 | No action for `cockatiel` — clean | — | no |

## Cross-references

- Golden rule: [`deps-audit-golden-rule.md`](../../rules/deps-audit-golden-rule.md)
- Allowlist (currently empty): `.claude/rules/deps-audit-allowlist.txt`
- Plan audited: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` (v1.1)
- Unbreakable Rule 9 — do not reinvent; the library evaluation above is that rule applied
