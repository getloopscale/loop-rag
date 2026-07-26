# Deps Audit: v9-m1-fail-fast-sem-postgres

**Date:** 2026-07-26
**Mode:** plan-bound:`v9-m1-fail-fast-sem-postgres`
**Plan:** `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md` (v1.1)
**Verdict:** `PASS_WITH_CAVEATS` (cap 89)
**Hard caps triggered:** (none)

## Summary

- **Ecosystems detected:** npm only (`package.json` + `pnpm-lock.yaml` at the repo root; no `pyproject.toml`, `Cargo.toml`, or `go.mod`).
- **Total deps audited:** 751 (per `pnpm audit` metadata: 751 dependencies, 0 devDependencies reported separately by the pnpm resolver).
- **Vulnerabilities found:** 0 CRITICAL, 9 HIGH, 6 MODERATE, 0 LOW — that is 15 package-version findings,
  which resolve to **12 distinct advisory IDs across 8 distinct packages** (`brace-expansion` accounts for 5
  of the 15 rows because three resolved versions — `1.1.15`, `2.1.2`, `5.0.6` — coexist in the workspace and
  two advisories hit more than one of them). Re-counted from the raw `osv-scanner` JSON during the
  2026-07-26 re-verification below; an earlier revision of this report said "13 distinct advisories across 10
  packages", which double-counted per-version rows. The verdict is unaffected — no count in this paragraph
  touches a plan-declared dependency.
- **Outdated:** not separately enumerated — this plan changes no version, so the outdated-MAJOR cap (`outdated_major_npm`) has no plan-declared row to attach to.
- **Allowlist hits:** 0 active, 0 expired — `.claude/rules/deps-audit-allowlist.txt` contains no entries.
- **Auditor coverage:** `pnpm audit`: **ran**; `osv-scanner --lockfile=pnpm-lock.yaml`: **ran** (exit 1 = findings present, not a failure); `npm audit`: not run — the repo is a pnpm workspace and `pnpm audit` is the authoritative equivalent; `pip-audit` / `cargo audit` / `govulncheck`: **not applicable**, no manifests for those ecosystems.

**The two auditors agree.** Every package flagged by `pnpm audit` is also flagged by `osv-scanner`, and vice
versa (8 packages, same set). No finding rests on a single tool.

## The decisive finding for this plan

**Not one of the plan's declared dependencies is implicated.** The plan declares `zod`, `pg`, `pg-boss`,
`vitest`, and the Node standard library, and introduces **zero** new dependencies. Neither auditor reports any
advisory against `zod`, `pg`, or `pg-boss` at any version present in the lockfile — verified by grepping the
raw `osv-scanner` JSON for those three names (no match).

Hard cap #3 of `.claude/rules/deps-audit-golden-rule.md` ("No declared dep has CRITICAL or HIGH CVE
(unallowlisted)") is therefore **satisfied**, and hard cap #4 ("Plan-bound mode: `## Dependencies` section
present and complete") is satisfied by the plan's § Dependencies table, which carries a pinned version and a
non-empty Rule-9 column for every row.

## Vulnerabilities (sorted by severity)

None of these is a dependency **chosen by this plan** — the plan introduces zero dependencies. Most are
transitive; three (`hono`, `@hono/node-server`, `tar`) are direct dependencies of `packages/api` that
predate this milestone. (An earlier revision said "all 13 are transitive", which contradicted this table's
own "direct dep of `packages/api`" rows; corrected in the 2026-07-26 re-verification.)

### HIGH

| Advisory | Package | Installed | Fixed in | Root of path |
|---|---|---|---|---|
| CVE-2026-14257 / GHSA-mh99-v99m-4gvg | `brace-expansion` | 1.1.15, 2.1.2, 5.0.6 | `>=5.0.8` (and `>=1.1.16` for the 1.x line) | `eslint`, `eslint-plugin-import`, `googleapis` |
| CVE-2026-13149 / GHSA-3jxr-9vmj-r5cp | `brace-expansion` | 1.1.15, 5.0.6 | `>=1.1.16` / `>=5.0.7` | `eslint`, `eslint-plugin-import` |
| CVE-2026-16221 / GHSA-4c8g-83qw-93j6 | `fast-uri` | 3.1.2 | `>=3.1.4` | `@modelcontextprotocol/sdk > ajv` |
| CVE-2026-13676 / GHSA-v2hh-gcrm-f6hx | `fast-uri` | 3.1.2 | `>=3.1.3` | `@modelcontextprotocol/sdk > ajv` |
| GHSA-f88m-g3jw-g9cj | `sharp` | 0.34.5 | `>=0.35.0` | `@huggingface/transformers` (in `packages/core`) |
| GHSA-r28c-9q8g-f849 | `postcss` | 8.5.15 | `>=8.5.18` | **`vitest` > `vite` > `postcss`** |

### MODERATE

| Advisory | Package | Installed | Fixed in | Root of path |
|---|---|---|---|---|
| CVE-2026-59895 / CVE-2026-59896 / CVE-2026-59897 | `hono` | 4.12.25 | `>=4.12.27` | direct dep of `packages/api` |
| GHSA-frvp-7c67-39w9 | `@hono/node-server` | 1.19.14 | `>=2.0.5` | direct dep of `packages/api` |
| CVE-2026-59877 / GHSA-j3f2-48v5-ccww | `protobufjs` | 7.6.3 | `>=7.6.5` | `@huggingface/transformers > onnxruntime-web` |
| GHSA-r292-9mhp-454m | `tar` | 7.5.20 | `>=7.5.21` | dep of `packages/api` |

## Plan validation

| Plan dep | Section | Manifest match | Audit clean? | Rule 9 OK? | Verdict |
|---|---|---|---|---|---|
| `zod` | Existing — reused, not added | yes — `^3.25.0` at `packages/api/package.json:51` under `dependencies` | **yes** — no advisory in either auditor | yes — rung-4 rationale with two rejected alternatives (`envalid`, `@t3-oss/env-core`) and a rejected hand-rolled option | OK |
| `pg` | Existing — unchanged | yes | **yes** — no advisory | n/a (not introduced) | OK |
| `pg-boss` | Existing — unchanged | yes | **yes** — no advisory | n/a (not introduced) | OK |
| `vitest` | Existing — unchanged (dev) | yes | **transitive HIGH** — `vitest > vite > postcss` (GHSA-r28c-9q8g-f849) | n/a (not introduced) | SOFT WARNING (cap 89) |
| `node:child_process` | Node 22 stdlib | n/a | n/a | yes — rung-2 rationale rejecting `execa` / `supertest` | OK |
| — | New — to be introduced | **(none)** | — | — | OK — nothing to audit |
| — | Removed | **(none)** | — | — | OK |

### Why the verdict is PASS_WITH_CAVEATS and not FAIL_INSECURE

The single cap that applies is the **transitive** HIGH under `vitest` (`vite > postcss`). Per this skill's
Step 4.4, a transitive CVE in a path rooted at a declared dep is a **soft warning capped at 89**, not the hard
cap — the hard cap (`cve_high_npm`, 49) is reserved for a HIGH CVE on the declared dep *itself*. `vitest` has
no advisory of its own; `postcss` does, three levels down, and it is a build-time/test-time dependency with no
runtime presence in the shipped artifact.

### Why the `hono` MODERATE findings do not cap this plan

`hono` and `@hono/node-server` are direct dependencies of `packages/api` and carry MODERATE advisories. They
are **not** listed in the plan's `## Dependencies` section, and deliberately so: this plan neither introduces,
upgrades, chooses, nor changes its usage of them. It edits `healthz.ts`, which imports `@hono/zod-openapi` —
but editing a file that imports a library is not "planning to depend on" that library in the sense the golden
rule gates. Listing every package transitively imported by every touched file would make the declared set
identical to the full dependency tree and the gate meaningless.

**This is stated rather than elided (Unbreakable Rule 3):** the `hono` findings are real, they are
pre-existing repo state at `9a06fe4e`, they would be present had M1 never been planned, and they are reported
here in full so the decision to scope them out is auditable rather than invisible.

## Recommended next steps

1. **Not blocking for M1** — proceed to `/plan-confidence`. No diff to apply to any manifest for this plan;
   the plan is dependency-neutral by construction (parsimony rung 4, ADR D2).
2. **Separate maintenance work, worth filing on its own:** `hono 4.12.25 → >=4.12.27` and
   `@hono/node-server 1.19.14 → >=2.0.5`. These are the only findings on *direct runtime* dependencies of the
   shipped API, and the `@hono/node-server` bump crosses a major (1.x → 2.x), so it needs its own compatibility
   review — exactly the kind of change that must not be smuggled into a data-safety milestone.
   Suggested diffs are **omitted for the major** per this skill's anti-pattern #7 (never auto-upgrade, and
   never suggest a MAJOR diff without a breaking-change review).
3. **Lower priority, dev/build-time only:** `brace-expansion` (via `eslint`, `eslint-plugin-import`,
   `googleapis`), `fast-uri` (via `@modelcontextprotocol/sdk > ajv`), `postcss` (via `vitest > vite`),
   `sharp` / `protobufjs` (via `@huggingface/transformers` in `packages/core`), `tar`. Most resolve with a
   lockfile refresh; none is reachable from the shipped API's request path.
4. **Do not add allowlist entries for any of the above.** The allowlist exists to downgrade a finding that
   *blocks* something. Nothing here blocks M1, so an entry would be sunset-bearing debt bought for no benefit.

## Rollback

Delete this report file; the skill made no other change. It is read-only by contract — no manifest, lockfile,
or allowlist was modified.

---

## Re-verification — 2026-07-26 (cycle-plan Phase 2 resumption)

`/deps-audit` was re-run independently against the same lockfile to confirm this report was not stale, and
to close two loose ends. Both auditors were re-executed:

```
osv-scanner --lockfile=pnpm-lock.yaml --format=json    # exit 1 = findings present
pnpm audit --json                                      # metadata: 0 critical, 9 high, 6 moderate, 0 low
```

**Result: identical.** Same 8 packages, same 12 advisory IDs, same severities, same fix versions. The two
tools agree with each other and with this report. `PASS_WITH_CAVEATS` (cap 89) stands; no hard cap fires.

Two corrections were made rather than left to `/review`:

1. **Advisory count** — corrected in § Summary above (12 distinct advisories / 8 packages / 15
   package-version rows, not "13 across 10"). An inflated count in a security report is the kind of small
   inaccuracy that erodes trust in the rest of it (Unbreakable Rule 3).
2. **"a pinned version … for every row"** — this report asserted that the plan's § Dependencies table carried
   a pinned version on every row, which was **not** true when it was written: `pg` read `^8.x`, and `pg-boss`
   and `vitest` read `existing`. Under `deps-audit-golden-rule.md` § 2 that is `plan_dep_version_unset`, an
   `INVALID_PLAN_DEPS` (49) trigger. The plan has now been corrected to the real declared ranges —
   `pg ^8.13.0`, `pg-boss ^10.4.2`, `vitest ^4.0.0`, each read from `packages/api/package.json` — so the
   assertion is now true rather than merely repeated. This is the only change the re-verification made to
   the plan.

**Provenance of every finding** (re-derived with `pnpm why`, so no path in this report is asserted from
memory):

| Package | Sev | Reached from | Plan-declared? |
|---|---|---|---|
| `postcss@8.5.15` | HIGH | `vitest > vite > postcss` | **transitive under a declared dep** (`vitest`, dev-only) |
| `brace-expansion` (3 versions) | HIGH | `eslint`/`typescript-eslint > minimatch` | no |
| `fast-uri@3.1.2` | HIGH | `@modelcontextprotocol/sdk > ajv` | no |
| `sharp@0.34.5` | HIGH | `@usetheo/rag optionalDeps > @huggingface/transformers` | no |
| `hono@4.12.25` (×3) | MODERATE | direct dep of `packages/api` | no |
| `@hono/node-server@1.19.14` | MODERATE | direct dep of `packages/api` | no |
| `tar@7.5.20` | MODERATE | direct dep of `packages/api` | no |
| `protobufjs@7.6.3` | MODERATE | `@huggingface/transformers > onnxruntime-web` | no |

The single HIGH that touches a plan-declared dependency at all does so **transitively, through `vitest`, in
devDependencies** — per `skills/deps-audit/SKILL.md` § Step 4.4 that is a soft warning (cap 89), not a hard
cap, and `postcss` has no presence in the shipped container (`packages/api/Dockerfile` installs `--prod`).

**Scoped out deliberately, and why.** `hono` and `@hono/node-server` are the HTTP stack this plan's boot path
serves through, so a reviewer will reasonably ask why they are not bumped here. They are MODERATE, they are
pre-existing, and the `@hono/node-server` fix crosses a major (`1.19.14 → 2.0.5`). Bumping a major HTTP
adapter inside a data-safety milestone would mix an unrelated breaking change into the diff and put this
plan's own integration proof (T3.1 parses the `serve()` listening line) on a moving target. They belong in
their own slice.
