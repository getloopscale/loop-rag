# Re-review — v9-m0-published-package-integrity (M0, ROADMAP-v9.md)

**Date:** 2026-07-26
**Branch:** `develop` · **Range:** `88a36502^..e0302ddb` (12 commits) + the fix loop
**Supersedes:** `v9-m0-published-package-integrity-review-2026-07-26.md` (`NEEDS_FIXES`)
**Verdict:** `READY_TO_MERGE`

Per `.claude/rules/cycle-auto-plan.md`, a `NEEDS_FIXES` verdict gets ONE targeted fix
loop and a re-run. This is that re-run. Scope: confirm the two HIGHs are genuinely
closed and that nothing regressed — not a from-scratch re-review.

## Severity matrix

| Severity | Prior | Closed | New | Now |
|---|---|---|---|---|
| BLOCKER | 0 | — | 0 | **0** |
| HIGH | 2 | **2** | 1 → fixed | **0** |
| MEDIUM | 8 | 0 | 4 → 3 fixed | 9 |
| LOW | 7 | 0 | 3 | 10 |
| INFO | 6 | 0 | 2 | 8 |

`READY_TO_MERGE` per `cycle-review.md`: no BLOCKER, no unmitigated HIGH.

## H1 — "proven by CI" was unproven → CLOSED

Every milestone commit was unpushed, so no CI run existed for any milestone SHA and
DoD bullet 4 FAILed. Worse, `develop` had been red since 2026-07-21. The reviewer
verified the closure independently rather than from commit bodies:

- `git rev-list --left-right --count origin/develop...develop` → `0  0`.
- CI run **30202678502** on `31278a82` — all three jobs `success`.
- The CI log carries the real gate output: `pack smoke: OK (3 packages, 6 scenarios)`
  and `dependency check: OK (3 publishable package(s) audited)`.
- DoD bullet 4 is now *entailed*, not merely green: `runNoOptionalVariant` is called at
  `pack-smoke.ts:347` and feeds the same `failures` array; the `OK` line at `:352` only
  prints when `failures.length === 0`.

Four defects were uncovered and fixed on the way, each reproduced locally first:

| Commit | Defect |
|---|---|
| `72a71255` | CI typecheck OOM — `FATAL ERROR: Ineffective mark-compacts near heap limit`, exit 134 at ~984 MB. `packages/api` needs 2.17 GB (measured). |
| `5d6ca0a8` | Build now precedes typecheck — `mcp` consumes the SDK's published `.d.ts` from `dist/`, so a clean checkout emitted 12× TS2307. Hidden behind the OOM. |
| `3c50192f`, `aca70447` | Two eval tests read corpora from `knowledge-base/references/` (cloned, git-untracked) → ENOENT on a clean checkout. Guarded with `skipIf`. |
| `31278a82` | `pack-smoke` and the SDK contract test shelled out to `npx tsc`/`npx tsx`, resolving **TypeScript 7.0.2** on a clean runner vs the repo's **5.9.3**. Now the repo's pinned binaries. Same commit gave EC-1 an explicit 120s timeout. |

## H2 — the typed error was unreachable → CLOSED

`OptionalDependencyMissingError`, the entire point of ADR 0007, was exported from no
barrel while `_internal` is absent from the `exports` map — so consumers could only
string-match the message. Fixed in `800576b4`.

The reviewer did **not** trust the source re-exports. `@usetheo/rag` publishes source
(`files: src/**/*.ts`), so they packed the real tarball, installed it in a scratch dir
outside the workspace with `--omit=optional`, and probed:

```
instanceof Error           : true
caught cross-subpath (llm) : true
caught cross-subpath (trn) : true
identity embedders===llm   : true
identity embedders===trans : true
name                       : OptionalDependencyMissingError
```

`load-optional-module.ts` ships in the tarball; 0 `.test.ts` leaked. **Reachable through
the published surface, not merely re-exported in source.**

## Judgement on the fixes (they were made by the agent being reviewed)

1. **4 GB heap — band-aid, correctly labelled, right call.** The 2.17 GB is honest
   (reproduced at 2,218,732 KiB) and the env var is step-scoped. Deferring project
   references is correct scoping. *But its deferral claim was false* — filed as N4.
2. **`skipIf` guards — legitimate, sweep complete, one over-broad.** Both diffs are
   guard-only; every `it()` body byte-identical; suites genuinely run when the corpora
   are present. Across 445 test files exactly three read `references/`, all guarded.
   *One guard was over-broad* — filed as N3.
3. **Pinning restores determinism.** Both call sites anchor on `import.meta.url`; module
   resolution still happens in the scratch tree because TS and Node resolve relative to
   the importing file. The honest failure (installing the toolchain into the scratch
   broke on `--no-optional` → `tsx`→`esbuild`) is disclosed in the source, where the
   next reader will find it. *The TS 7.0.2 diagnostic was never captured* — N5.
4. **EC-1 timeout does not weaken the assertion.** The assertion set is byte-identical
   before and after; only the time budget changed.
5. **Reachability proven** — see H2.

## Findings raised by the re-review, and their disposition

| Id | Sev | Finding | Status |
|---|---|---|---|
| H3 | HIGH | CHANGELOG carried two adjacent contradictory entries; the older described a mechanism that no longer exists, and `cycle-release` renders release notes verbatim from `[Unreleased]`. | **FIXED** (`89b92309`) |
| N3 | MEDIUM | `describe.skipIf` darkened 3 assertions over git-tracked data; only one test needs the corpus. | **FIXED** — narrowed to `it.skipIf` (`89b92309`) |
| N4 | MEDIUM | `ci.yml` and the commit asserted the tsconfig split "is tracked separately"; it was not filed. The "20k-LoC" framing understated by ~3×. | **FIXED** — backlog entry filed with the measurement: `tsc --listFiles` compiles 494 files / 61,664 lines (`89b92309`) |
| N6 | LOW | `repoBin()` had no guard; the determinism fix had no regression coverage. | **FIXED** — throws `PackSmokeError` naming the cause; two tests pin it (`c087384b`) |
| N2 | MEDIUM | The optional-dependency contract is still false for `cohere-ai` and `@anthropic-ai/sdk` (2× TS2307 for a `--omit=optional` typecheck consumer). Same defect class as M0, one package over; the gate is runtime-only so it will never catch it. | **OPEN** — outside M0's literal DoD; next-milestone candidate |
| N5 | MEDIUM | The TS 7.0.2 red was closed without capturing the diagnostic; "the compiler floated" is an inference, and no supported-TS range is declared anywhere. | **OPEN** |
| N7, N8 | LOW | Guards emit no skip reason; `31278a82` bundles two concerns and is an undisclosed revert. | **OPEN** |

## Definition of Done — 7/7 PASS

| # | Bullet | Verdict | Evidence |
|---|---|---|---|
| 1 | `pnpm pack` mcp + clean install boots MCP, no `ERR_MODULE_NOT_FOUND` | PASS | `pack smoke: OK (3 packages, 6 scenarios)` in CI |
| 2 | SDK declares what its published `.d.ts` require | PASS | `dependencies: {"@usetheo/rag":"workspace:*"}` |
| 3 | `contract/index.ts` exports all 9 slices incl. `connector` | PASS | 9 exports; `connector` present |
| 4 | `--no-optional` + import each public barrel, **proven by CI** | PASS *(was FAIL)* | CI green + `runNoOptionalVariant` on the success path |
| 5 | Connector registry single source of truth; `confluence`/`jira` reachable | PASS | `connect-params.ts:25-26` |
| 6 | ADR promoted to `0007`; `0012` superseded bidirectionally | PASS | frontmatter both ways |
| 7 | Wiring triad: CI job packing + clean-installing the 3 publishable packages | PASS *(was PARTIAL)* | both jobs green in CI |

## Hard gates — 5/5 PASS

No failing tests · no secrets · `main` untouched · **no `Co-Authored-By` in any commit**
· CHANGELOG updated.

## Full suite — no regression

`pnpm -r test` exit 0: **core 1051 · sdk 72 · api 1423 · mcp 77**.

## `/code-quality` — real verdict

```
verdict: PASS_WITH_CAVEATS   score_cap: 89
severity_counts: HARD 0, SOFT_CAP 0, SOFT_FLOOR 324, INFO 0
languages_audited: ["typescript"]
```

The gate itself was repaired mid-cycle (`05d83c99`): it previously reported `PASS` with
`languages_audited: []`, auditing nothing, then false-flagged the workspace's own
unpublished packages as fabricated npm packages. Honest caveat: the 324 SOFT_FLOOR are
all *"Could not verify npm package (ambiguous response)"* — the audit failed to disprove
those references rather than positively verifying them.

## What could not be verified

1. The TS 7.0.2 diagnostic — no error text was ever captured, so whether the published
   types are TS-7-clean is unknown (N5).
2. `--no-optional` across *all* 29 public subpaths — the smoke exercises 2. Pre-existing.
3. The `confluence`/`jira` product decision — needs the owner, not a reviewer.
