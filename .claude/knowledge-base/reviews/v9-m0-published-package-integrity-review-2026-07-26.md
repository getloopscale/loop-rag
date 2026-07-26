# Review — v9-m0-published-package-integrity (M0, ROADMAP-v9.md)

**Date:** 2026-07-26
**Branch:** `develop` · **Range reviewed:** `88a36502^..e0302ddb` (12 commits)
**Verdict:** `NEEDS_FIXES`

## Severity matrix

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 2 |
| MEDIUM | 8 |
| LOW | 7 |
| INFO | 6 |

No hard gate (per `cycle-review.md`) fired. The verdict is driven by one failed DoD bullet (H1) and one public-surface defect in the milestone's own subject matter (H2).

## Correction to the stated scope

The handoff gave the range as `4180be66^..e0302ddb` ("10 atomic commits"). That range holds **9** commits and **excludes T0.1, T0.2 and T1.1** (`88a36502`, `9a714b98`, `8eb181cc`) — the dependency linter, its CI job, and the SDK topology change that actually closes BND-1. The true span is `88a36502^..e0302ddb` = **12 commits**. This review used the corrected range.

`6185d887` (size-budget gate fix) and `b0387a71`/`86aff124` (cycle artifacts) sit **after** `e0302ddb`; `6185d887` is judged below (M7).

## Gates — real output

```
$ pnpm test:deps
dependency check: OK (3 publishable package(s) audited)
exit 0

$ pnpm test:pack        # run twice, both clean
pack smoke: OK (3 packages, 6 scenarios)
exit 0

$ pnpm -r test
core 1033 | sdk 72 | api 1420 (+3 todo) | mcp 77   →  2602 passed, exit 0
```

### Falsifiability — proven, not asserted

Because CI never ran (H1), I proved the gates fire by injecting real defects rather than trusting commit bodies.

**Dependency linter.** Moved `@usetheo/rag` from `dependencies` back to `devDependencies` in `packages/sdk/package.json`:

```
dependency check: 1 finding(s) across 3 publishable package(s)
DevOnly     @usetheo/rag-sdk  @usetheo/rag (type)
    packages/sdk/src/index.ts:5 / :7
    packages/sdk/src/resources/{answers,chunks,collections,connectors,documents,elements,webhooks}.ts
    packages/sdk/src/types.ts:9 / :10 / :11
Exit status 1
```
Restored via `git restore`; tree verified clean. *(Disclosure: this injection was witnessed by a concurrently-running reviewer as an unexplained tree mutation — see I6.)*

**Drift gate (reproduced).** A fake 15th enum member yields, at exactly the line:col recorded in `d1f03945`:

```
src/worker.ts(1063,52): error TS2741: Property '"FAKE-15TH"' is missing in type
'{...}' but required in type 'Readonly<Record<"FAKE-15TH" | "box" | "confluence" | ... >>'
```
The runtime companion (`connector-registry-parity.contract.test.ts`) also failed unprompted. Reverted by inverse edit; `sha256sum` matches baseline.

**Historical replay.** The gates were additionally replayed against the *pre-fix* sources: the linter's three claimed findings (BND-1, the SDK `.d.ts` leak, SIS-3) were all real defects at `88a36502`, and the parity test's derivations reproduce the exact `enum 12 vs builders 14` drift with `orphans=["confluence","jira"]`. The `MEASURED RED BASELINE` in the commit body is accurate.

**Publish guard.** Executed: `pnpm publish --dry-run --no-git-checks` in `packages/sdk` → guard fires, **exit 1**.

## Definition of Done — ROADMAP-v9.md § M0

| # | DoD bullet | Verdict | Evidence |
|---|---|---|---|
| 1 | `pnpm pack` mcp + clean install outside workspace boots MCP, no `ERR_MODULE_NOT_FOUND`; output committed | **PASS (caveat)** | `pack-smoke.ts:235-245` spawns the real bin from a scratch install under `os.tmpdir()`, asserts `connected over stdio`. Re-run by me: OK. "Output committado" satisfied via commit bodies, not an artifact file (L4). |
| 2 | SDK declares what its published `.d.ts` require | **PASS** | `dependencies: {"@usetheo/rag":"workspace:*"}`; description corrected from "zero runtime dependencies" → "depends only on @usetheo/rag for its published type contracts". 10-file/8-subpath claim corroborated by my injection (12 sites). |
| 3 | `contract/index.ts` exports all 9 slices incl. `connector` | **PASS** | All 9 exported; disk-derived parity test fails on a 10th unexported slice. |
| 4 | `--no-optional` + import each public barrel does not throw, **proven by CI** | **FAIL** | Mechanism exists and passes locally (real `npx tsx` run of `/llm-providers` + `/embedders`). **CI has never executed it** — H1. The bullet's words are "provado por job de CI, não por inspeção". |
| 5 | Connector registry single source of truth; `confluence`/`jira` reachable from SDK and MCP | **PASS** | Enum 14 = builder keys 14, sorted-identical, compiler-enforced both directions. Reachable from SDK (`CONNECTOR_PROVIDERS`) and MCP (`z.enum(...)`, `tools.ts:197`). |
| 6 | ADR promoted to `adrs/0007-*`; `0012` superseded (bidirectional) | **PASS** | `0007` has **5** rejected alternatives (≥2 required). `0012` frontmatter `status: superseded` + `superseded-by: …0007`; `0007` line 6 `Supersedes: …0012`. Bidirectional confirmed. |
| 7 | Wiring triad: CI job packing + clean-installing the **3** publishable packages | **PARTIAL** | Jobs `dependencies` (ci.yml:64) and `packaging` (ci.yml:96) exist, neither `continue-on-error`, `packages/api` correctly `private`. Two gaps: never executed (H1), and pillar (c) runtime metric is absent across all 10 tasks (M5). |

Amendment block honoured: `pnpm pack` used exclusively (no `npm pack` **invocation**); 3 publishable packages; the new SDK `.d.ts` criterion present and closed.

## The 35 human-evidence acceptance criteria

Nine are boilerplate "All tasks completed and validated" plus one "All phases completed"; 25 are substantive. Every row below was verified against files/commands, not against the plan's prose.

| # | Criterion (short) | Verdict | Evidence |
|---|---|---|---|
| 1 | Linter writes no file, makes no network call | EVIDENCED | Imports exactly `node:fs` (`readFileSync`/`readdirSync`/`statSync` — all read), `node:path`, `typescript`. The `child_process`/`http` hits at :124-125 are a **string list of builtin module names** used for classification, not calls. |
| 2 | No new dependency in any manifest (T0.1) | EVIDENCED | `git show 88a36502 -- '**/package.json'` touches only `scripts` (`test:deps`, `lint`). |
| 3 | T0.1 complete | EVIDENCED | Linter + 25 tests committed; gate runs. |
| 4 | Existing `packages` CI job unchanged | EVIDENCED | `git show 9a714b98 -- .github/` is pure addition; no `-` line touches `packages`. |
| 5 | `dependencies` job observed **red** in CI; run URL in commit body | **FINDING (H1)** | No run URL in any commit body; no CI run exists for these SHAs. Unfalsifiable as written. Substituted by my local injection proof. |
| 6 | T0.2 complete | EVIDENCED | Job present, not `continue-on-error`. |
| 7 | SDK `description` no longer claims zero runtime deps | EVIDENCED | Before/after diffed above. |
| 8 | T1.1 complete | EVIDENCED | SDK owns registry; MCP repointed via SDK. |
| 9 | `pnpm-lock.yaml` regenerated and committed | EVIDENCED | Committed in `8eb181cc` and `988ebfc7`. |
| 10 | T1.2 complete | EVIDENCED | 9th slice exported. |
| 11 | `openai` in `peerDependencies` + `peerDependenciesMeta.optional`, in neither `dependencies` nor `optionalDependencies` | EVIDENCED | `peerDependencies.openai: ^6.41.0`; `peerDependenciesMeta.openai: {optional: true}`; absent from both other blocks. |
| 12 | T1.3 complete | EVIDENCED | Zero top-level `import … from 'openai'` remain in `packages/core/src`. |
| 13 | `CONNECTOR_PROVIDERS.length === 14`; builder keys identical | EVIDENCED | Sorted comparison IDENTICAL; both directions compiler-enforced. |
| 14 | `worker.ts` LoC < 1165 | EVIDENCED | 1165 → **1159** (−6); `--stat` 20 insertions / 26 deletions. Claim exact. |
| 15 | Intent comment naming the drift gate | EVIDENCED | `worker.ts:618-637`, incl. "Do NOT relax it to `Record<string, …>`". |
| 16 | Fake 15th member ⇒ tsc error naming the missing key | **EVIDENCED (reproduced)** | TS2741 at `worker.ts(1063,52)`; reverted, hash-verified. |
| 17 | T2.1 complete | EVIDENCED | typecheck 0 errors; parity suite 8/8. |
| 18 | T2.2 complete | EVIDENCED | MCP contract suite 18/18. |
| 19 | Scratch under `os.tmpdir()`, asserted outside repo | EVIDENCED | `pack-smoke.ts:304-305`; assertion uses `relative()` not `startsWith`, plus a Windows drive check. |
| 20 | `--no-optional` variant imports both barrels without throwing | EVIDENCED (caveat) | Real `npx tsx` run. Flag is `npm install --omit=optional`, not literally `--no-optional` (L5). |
| 21 | No MCP entry import; every scenario has a timeout; tier-2 sees banner **and exits within budget** | **PARTIAL (L1)** | First two clauses evidenced. "Exits within budget" is asserted by nothing — `spawnSync`'s `error`/`status` are never inspected, so a hung-but-banner-printing bin passes. |
| 22 | No `@usetheo/rag` scenario under bare `node` | EVIDENCED | Harnesses are `tsc`/`tsx` only. |
| 23 | `pnpm pack` used; string `npm pack` appears nowhere | **PARTIAL (I1)** | `pnpm pack` used exclusively. The literal string appears 4× — all prose warning *against* npm. Criterion over-stated; enforceable invariant holds. |
| 24 | T3.1 complete | EVIDENCED | Gate runs; `pack-smoke.test.ts` 16/16. |
| 25 | All 3 publishable manifests have `prepublishOnly` exiting non-zero | EVIDENCED | Identical guard in all three; **executed** — exit 1. |
| 26 | No publishable manifest invokes `npm pack`/`npm publish` | EVIDENCED (caveat) | Only `pnpm publish --dry-run`. See L2. |
| 27 | T3.2 complete | EVIDENCED | Both jobs wired, neither `continue-on-error` — and that fact is itself contract-tested. |
| 28 | ADR 0007 exists, MADR frontmatter, ≥2 rejected alternatives | EVIDENCED (caveat) | Exists; **5** rejected alternatives. Metadata is bold-key header style, not YAML frontmatter (I5). |
| 29 | ADR states the decision as executed; no "escolher A ou B" | EVIDENCED | Non-zero grep count; no indecisive wording; `0012` explicitly records that the open A/B choice was resolved to B. |
| 30 | `0012` superseded and points at 0007 (bidirectional) | EVIDENCED | Both directions confirmed. |
| 31 | T4.1 complete | EVIDENCED | ADR promoted and revised. |
| 32 | All phases complete | EVIDENCED | Phases 0–4 all have committed work. |
| 33 | Backward compat preserved; additive except deliberately-narrowed embedder option types, recorded under § Changed | **EVIDENCED** | Additive parts confirmed. The narrowing (`client?: OpenAI` → `OpenAIEmbedClient`, `clientOptions?: ClientOptions` → `OpenAIClientOptions`) **is** recorded under `### Changed`, and the entry describes the residual break accurately ("a restrição só alcança quem lia campos específicos do SDK de volta do objeto de opções"). The JSDoc was updated in the same diff — no stale `@default` remains. |
| 34 | 0007 exists; 0012 superseded | EVIDENCED | Consistent with #28/#30. |
| 35 | Plan archived after READY_TO_MERGE + merge | DEFERRED BY DESIGN | Conditional on this review; correctly not yet done. Not a finding. |

**Tally:** 31 EVIDENCED · 2 PARTIAL · 1 FINDING · 1 DEFERRED.

## Hard gates (cycle-review.md)

| # | Gate | Result |
|---|---|---|
| G1 | Failing tests on branch | **PASS** — 2602 passed (+3 todo), `pnpm -r test` exit 0; typecheck 0 errors; lint exit 0 |
| G2 | New secrets committed | **PASS** — no `.env`/`credentials*`/`*.pem`/`*.key` in the diff |
| G3 | Direct commit to `main` | **PASS** — all work on `develop`; `main` untouched |
| G4 | Co-Authored-By trailer in any commit | **PASS** — scanned all 12; zero occurrences |
| G5 | CHANGELOG not updated | **PASS** — extensive `[Unreleased]` entries under Changed / Fixed / Added, including the honest correction that BND-1 was "latente na publicação", not an active break |

## Findings

### HIGH

**H1 — The DoD's "proven by CI" is unproven; the branch was never pushed.**
`origin/develop` is `78bfcf48`; **21 local commits are unpushed**, including all 12 milestone commits. Therefore no CI run exists for any of these SHAs, criterion 5's "observed red … run URL recorded in the commit body" has neither URL nor run, and DoD bullets 4 and 7 — which explicitly demand proof "by CI, not by inspection" — have none.
Compounding: the most recent CI run on `develop` (`29851006283`, 2026-07-21) **failed** — `packages/api typecheck` OOM (`FATAL ERROR: Ineffective mark-compacts near heap limit`, exit 134) on the self-hosted runner. The `packages` job is red *before* M0, and M0 adds type-level machinery to that same package. The new jobs are separate and pass locally, but runner behaviour is unobserved.
*Fix:* push `develop`; record the three job conclusions and the run URL. If the OOM recurs, raise `NODE_OPTIONS=--max-old-space-size` for that job.
*Note:* the gates themselves are **not** in doubt — I proved both falsifiable locally, and replayed them against the historical defects. What is missing is the CI observation the DoD demands.

**H2 — The typed error and the new structural types are unreachable from any public entry point.**
`OptionalDependencyMissingError` — the entire point of ADR 0007, replacing a raw `ERR_MODULE_NOT_FOUND` — is exported from no barrel, and `_internal` is absent from `packages/core/package.json` `exports` (29 subpaths listed, none exposing it). A consumer hitting the documented failure on `./embedders`, `./llm-providers` or `./transcription` **cannot import it or `instanceof`-check it** — only string-match the message.
Same gap for the structural types: `CohereEmbedClient` **is** exported from `embedders/index.ts:28`, but `OpenAIEmbedClient`/`OpenAIClientOptions` are not — inconsistent with the sibling pattern, in a milestone whose subject is published-package integrity. It also weakens criterion 33: consumers cannot name the types they are being asked to migrate to.
*Fix:* export all three from their barrels.

### MEDIUM

**M1 — A deterministic, unrecoverable error is retried with backoff.**
`ensureClient()` is called *inside* `executeWithBackoff` in the embedder (`openai-embedder.ts:260`) and in `generate` (`openai-llm-provider.ts:171`), but *outside* it in `generateStream` (`:200`) — same file, same error, two behaviours. `execute-with-backoff.ts:55` skips retry **only** for `AbortError`, so a missing `openai` peer, which can never succeed on retry, is retried at the production default `maxRetries: 3` (`openai-embedder.ts:235`) with jittered sleeps before the actionable message surfaces. Violates `error-handling.md` § 2.
Telling detail: the absent-peer tests pin `maxRetries: 1, initialBackoff: 1, maxBackoff: 2` (`optional-peer-providers.test.ts:71,149`) — dodging the retry rather than asserting fail-fast.
*Fix:* hoist `ensureClient()` outside backoff (matching `generateStream`), or skip retry for `OptionalDependencyMissingError`.

**M2 — The pack smoke's scenario list is hard-coded while packing is dynamic.**
`discoverPublishablePackages(root)` (`pack-smoke.ts:299`) discovers packages by `private !== true`, but `scenarios()` names `@usetheo/rag`, `-sdk`, `-mcp` as literals (`:133-171`). A future fourth publishable package would be packed and installed but receive **zero import assertions**, and the run would still print `OK` — the gate silently under-covering exactly the case it exists for.

**M3 — A contract test rebuilds a shared build artifact as a side effect.**
`packages/sdk/tests/contract/connector-providers.contract.test.ts:68` runs `execFileSync('npx', ['tsc','-p','tsconfig.build.json'])`, mutating `packages/sdk/dist` — which the MCP contract test *reads*. Shared mutable state across suites, order- and concurrency-sensitive, contrary to `testing.md` § 3. Observed empirically as a transient 2/72 SDK failure under concurrent access that did not reproduce in four subsequent runs.

**M4 — A mislabeled test leaves the gate's worst failure mode untested.**
`pack-smoke.test.ts:171-175` is named `it('fails loudly when zero packages were discovered')` and cites `testing.md § 4.1`, but its body asserts `assertNoWorkspaceSpecifier('/definitely/not/a/manifest.json')` — a different function and a different failure mode. The real zero-package guard (`pack-smoke.ts:300-302`) has **no test**. The failure mode this milestone exists to kill — "installs nothing, reports PASSED" — is the one whose test doesn't test it.

**M5 — Pillar (c) of the wiring triad is absent across all 10 tasks.**
`git diff 88a36502^ e0302ddb -- 'packages/*/src/**'` adds **zero** counters, histograms or log lines. For the four CI-gate tasks (T0.1/T0.2/T3.1/T3.2), "caller = CI job, metric = job visibility" is a legitimate mapping — and unusually strong here, because the jobs' existence *and* their non-`continue-on-error` status are themselves contract-tested. For **T1.3** the excuse does not apply: `loadOptionalModule` is live production code on three provider paths, and when the typed error fires in a consumer there is no structured signal. `cycle-implement.md` says a task is not complete until all three pillars are present — this bears directly on DoD bullet 7.

**M6 — The wiring claim's arithmetic is unaccounted for.**
The validation report states 228 symbols derived, 191 independently resolved, 0 pillar-(a) fails. The 37 unresolved symbols (16%) are reported as neither pass nor fail; "0 fails" reads as "all pass" when it means "191 pass + 37 unknown". Spot-checks (`loadOptionalModule` → 3 real callers; `packSmoke` → `:336`; `runCli`/`checkDependencies` → CLI entry; SDK `CONNECTOR_PROVIDERS` → `mcp/src/tools.ts`) all landed in the resolved set, so no defect is demonstrated — but the residual should be stated, not inferred away.

**M7 — The gate that grades the work was modified by the cycle it graded, without an ADR.**
`6185d887` redefines the file-size budget from an absolute ceiling to a **regression ratchet** (flag only if the slice grew the file) and exempts generated/append-only files by name (`CHANGELOG.md`, `pnpm-lock.yaml`, and 7 sibling lockfiles). I verified the change is **substantively correct and correctly scoped**: it does *not* blanket-excuse `worker.ts` — that file passes because it shrank (−6), which I confirmed independently — and it ships a complement test (`test_oversized_file_that_grew_is_still_flagged`) proving growth past budget still fails, plus RED→GREEN ×3. The commit body also honestly discloses 6 pre-existing unrelated failures. So the conflict of interest did **not** produce a weakened gate. But redefining a quality gate's semantics is a contract change that warrants an ADR, and it landed inside the milestone it unblocked.

**M8 — `confluence`/`jira`: additive-vs-withdraw is an unconfirmed product decision.**
`d1f03945`'s body explicitly defers this to human review. The implementer verified both routes are registered and both builders exist, and chose the additive path per ADR D5; the evidence supports it. This review has no mandate to confirm a product call — **it needs the owner's sign-off.**

### LOW

- **L1 —** MCP tier-2 never inspects `spawnSync`'s `error`/`status`; a hung-but-banner-printing bin passes. Two-line fix.
- **L2 —** `packages/core`'s `publish:check` is dead by construction: T3.2's `prepublishOnly` unconditionally exits 1, and pnpm runs it on `--dry-run`. Delete it or document its new purpose.
- **L3 —** `*.tgz` is not in `.gitignore`. Cleanup at `pack-smoke.ts:323` is correct and unconditional across pass/fail — a completed run leaves the tree clean (verified twice) — but it is not in a `try/finally`, so a thrown exception leaks tarballs with nothing ignoring them.
- **L4 —** DoD bullet 1's "output committado" is met by commit bodies, not a committed artifact. Acceptable; unmet if a reproducible artifact was intended.
- **L5 —** Criterion 20's flag is `--omit=optional`, not the literal `--no-optional`. Equivalent; wording drift.
- **L6 —** The T2.1 type gate's durability rests on a comment ("Do NOT relax it to `Record<string, …>`"). No test asserts the type shape and there is no `.test-d.ts` in `packages/api`. **Mitigated**: `builderSetProviders()` derives from the runtime dispatch chain independently of the type, so the parity test still catches drift. Defense in depth holds; the commit body's framing of the type gate as *the* gate overstates it.
- **L7 —** `packages/core/scripts/check-dependencies.ts` contains **359 NUL bytes** (raw `0x00` inside a composite map key), so `file` reports `data`, plain `grep` silently returns nothing, and `rg` says "binary file matches". Only `grep -a` reads it. `git diff` is unaffected (NULs sit beyond git's 8 KB sniff window), so the introducing commit reviews as normal text. Not a milestone regression — the same idiom predates it — but the project's most important gate is unreadable to grep-based tooling. Switch to the ` ` escape.

### INFO

- **I1 —** Criterion 23's second clause is literally false (4 prose occurrences of `npm pack`, all warnings). Restate as "no `npm pack` **invocation**".
- **I2 —** `pack-smoke.ts:327` reports "6 scenarios" but a 7th check (`runNoOptionalVariant`) also executes — the SIS-3 proof is invisible in the verdict line.
- **I3 —** T2.2's SDK↔MCP-schema assertion is near-tautological in isolation (the schema is built via `z.enum(CONNECTOR_PROVIDERS)` from that same array). This is **not** a weakness of the suite overall: the meaningful edge (core↔SDK) reads core's enum as **text from disk** to avoid reintroducing the `mcp→core` import, `dependency-integrity.contract.test.ts:182-188` is an explicit mutation test proving the comparator can fail, and both derivations are fail-closed. Noted only so nobody over-reads that single assertion.
- **I4 —** The uncommitted `.claude/settings.json` change removes two `Write(...)` deny rules for `knowledge-base/references/**` and `tools/**`. Out of M0 scope per instruction and contains no secrets, but it loosens a deny-list that `audit-trail-rotation.md` describes as read-only enforced. Flagged for the owner, not judged here.
- **I5 —** ADR `0007` uses bold-key header metadata rather than YAML frontmatter, while the superseded `0012` uses real YAML. Criterion 28 says "MADR frontmatter"; harmonising the two would help tooling.
- **I6 —** Unit-RED is **asserted, not proven**: each task's test and implementation land in the same commit (the repo's one-commit-per-task convention, which `cycle-implement.md` accepts). Gate-RED *is* proven — replayed against the historical tree. Separately, this review ran partly against a tree being mutated by a concurrent reviewer; my own falsifiability injection is what that reviewer witnessed at 03:44. No finding is invalidated (the deps gate was re-run on a verified-clean tree), but `cycle-review.md` expects a stable tree, and parallel reviewers mutating shared files can produce contradictory findings.

## Architectural note — the topology risk was handled correctly

The plan's top risk was that fixing BND-1 would create an `mcp→core` edge. The implementation took the **recommended** path: `@usetheo/rag` is a `dependency` of the **SDK**, MCP imports `CONNECTOR_PROVIDERS` from `@usetheo/rag-sdk`, and `mcp→sdk` remains MCP's only edge. The T2.2 contract test even reads the core enum as **text from disk** specifically to avoid reintroducing the import it just removed, and a meta-assertion polices that the parity tests derive both sides rather than restating provider lists. That is disciplined work, and it is the strongest part of this milestone.

## What I could not verify — honest gaps

1. **Anything requiring CI.** The branch is unpushed; DoD bullets 4 and 7 and criterion 5 are unverifiable until it is. My local injections substitute for *the gates working*, not for *the CI observation* the DoD demands.
2. **Whether the new jobs pass on the self-hosted runner.** The `packages` job OOMs there today; `dependencies`/`packaging` pass locally but runner behaviour is unobserved.
3. **The `confluence`/`jira` product decision (M8).** Requires the owner.
4. **The 37 unresolved wiring symbols (M6).** Not shown to hide a defect; not shown to be clean either.
5. **End-to-end falsifiability of the pack smoke.** Unit-level negative cases exist, but there is no "break a real package → smoke goes red" test; the three defects it caught in its first runs are self-reported in commit bodies.
6. **Unit-RED ordering (I6).** Not reconstructible from history.

## Path to READY_TO_MERGE

Blocking:
1. **H1** — push `develop`; record the three job conclusions and the run URL. If the `packages` OOM recurs, fix the heap ceiling (pre-existing, but it will mask this milestone).
2. **H2** — export `OptionalDependencyMissingError`, `OpenAIEmbedClient`, `OpenAIClientOptions` from their barrels.
3. **M8** — owner's sign-off on adding vs withdrawing `confluence`/`jira`.

Should be fixed in this milestone (cheap, in-scope):
4. **M1** — stop retrying the missing-peer error.
5. **M2** — derive scenarios from the discovered package set.
6. **M4** — test the real zero-package guard and rename the mislabeled test.
7. **L1**, **L2**, **L3** — one- to two-line fixes each.

Defer with a note: **M3** (test isolation), **M5** (observability for T1.3), **M6** (report the residual), **M7** (ADR for the gate change), **L6**, **L7**.
