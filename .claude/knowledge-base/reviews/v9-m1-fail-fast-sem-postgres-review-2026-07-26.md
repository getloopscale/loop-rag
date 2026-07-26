# Review — `v9-m1-fail-fast-sem-postgres` (M1, ROADMAP-v9)

- **Date:** 2026-07-26
- **Cycle:** `cycle-review` · SoT `.claude/rules/cycle-review.md`
- **Span:** `5508e5a2~1..HEAD` (15 commits: 7 task, 3 cycle-tooling, 5 docs/audit)
- **Branch:** `develop`
- **Verdict:** **`NEEDS_FIXES`**

---

## Verdict

**`NEEDS_FIXES`** — no BLOCKER, but **3 HIGH** findings, of which only one carries
adequate documented mitigation. `cycle-review.md § Verdicts` allows `READY_TO_MERGE`
with "≤ 2 HIGH findings with documented mitigation"; this slice is over that line.

**The fixes are small, targeted and local** — three test/wiring corrections, no
re-scoping. This is explicitly **not** `NEEDS_DEEPER`: the design is sound, the
milestone's core promise is fully delivered, and I reproduced every headline claim
myself against a real spawned process and a real Postgres.

**The `app.ts` finding is NOT the reason for this verdict.** See the ruling below —
it is an accepted caveat. The verdict is driven by H-2 and H-3, both of which are
cases where *a test asserts something it cannot fail on*.

### Severity matrix

| Severity | Count | IDs |
|---|---|---|
| BLOCKER | 0 | — |
| HIGH | 3 | H-1 (accepted caveat), H-2, H-3 |
| MEDIUM | 5 | M-1 … M-5 |
| LOW | 4 | L-1 … L-4 |
| INFO | 2 | I-1, I-2 |

---

## Ruling 1 — the `app.ts` finding: **ACCEPTED CAVEAT, does not block**

`run_validation.py` exits **1** on a single check:

```
FAIL acceptance_criteria
HIGH file_size_exceeded  `packages/api/src/server/app.ts` has 725 lines,
                         exceeding the plan's <= 500-line acceptance criterion.
```

I re-verified every fact rather than inheriting it:

| Fact | Verified |
|---|---|
| `git show 5508e5a2~1:…/app.ts \| wc -l` | **720** — 220 lines over budget *before* M1 |
| `wc -l …/app.ts` at HEAD | **725** |
| M1 delta | **+6 / −1 = net +5** (full diff read) |
| Content of the delta | 4-line JSDoc + `readonly ephemeral?: boolean` + one changed argument |
| Plan pre-declared the cap | Yes — twice (Baseline table, Risk register), at "~10 lines, no new responsibility" |
| Filed | `api-app-ts-size` in `backlog.md:19`, owner **M9**, with the measured 720→725 evidence |

**Ruling: accepted caveat. HIGH severity, fully mitigated, does not block merge.**

Reasoning:

1. **It is inherited debt, not a regression.** M1 owns 5 of the 225 lines of overrun
   (2%). The gate fires on a ceiling the file already violated by 44%.
2. **The plan's own constraint was met.** +5 ≤ the pre-declared ~10, and the
   independent architecture review confirmed the delta adds **no new
   responsibility**: no new import, no new branch inside `createApp`, no new
   collaborator, no new reason to change. Forwarding a boot decision to a route
   registrar is precisely the composition root's job (`architecture.md § 1`).
3. **The only path to exit 0 was gaming a number.** Shrinking the JSDoc trades
   documentation for a ceiling — forbidden by
   `parsimony-ladder.md § Never on the chopping block`. Exempting the file would
   have been trivial and was not done.
4. **Decisive good-faith evidence:** the tooling fix in `70766aef` *left the slice
   still failing on `app.ts`*. An agent optimizing to clear the gate would have
   keyed an exemption off the plan's own "grew by ≤ 6 lines" bullet. It didn't.

The implementer's refusal to reach exit 0 was **correct** and I am upholding it.
Per `cycle-implement.md`, though, the exit token used
(`IMPLEMENTATION_COMPLETE_WITH_RECORDED_CAVEAT`) appears in no verdict matrix in
`cycle-rule-schema.md` — see M-5.

---

## Ruling 2 — the two tool fixes: **both SOUND and correctly scoped**

Neither is an over-reach. Both were verified by reverting the script and
re-running the current tests (RED reproduced), and by re-running the gates.

### `70766aef` — file-scoped size budget — **SOUND + SCOPED**

The old code was a **bug, not a policy**: `_file_size_limit` returned on the *first*
matching criterion, so with 17 `file_size` criteria in the M1 plan (120/500/100/200)
the effective repo-wide ceiling was whichever bullet was listed first. A global
threshold decided by markdown ordering is broken by construction.

- Global fallback **preserved** — `global_limit` seeds at the 500 default and is
  overwritten only by criteria that name no file. Verified on the real plan:
  `GLOBAL: 500`, `PER-FILE: {env-guard.ts: 120, server.ts: 500, healthz.ts: 100, …}`.
- Both branches tested; **TDD RED reproduced** — reverting to `70766aef~1` fails
  exactly one new test with the exact bug message. 12/12 green after.
- **The fix did not make the slice pass** (see Ruling 1, point 4).
- Follow-up filed as M-1 below (over-broad filename regex), not a reason to reject.

### `c8855293` — `wiring.a = 'n/a'` — **SOUND + SCOPED, gate NOT weakened**

The claim was verified against the actual diffs, not accepted:

| Task | SHA | Content | Production symbols |
|---|---|---|---|
| T1.2 | `8565ff42` | ADR markdown, +235 | **zero** |
| T3.1 | `61ced913` | integration test only, +230 | **zero** |
| T3.2 | `2d559624` | deletes `smoke.sh`, removes npm script, +test assertion | **zero** |

`pass` would assert a caller that does not exist; `defer` would promise wiring that
never arrives. `n/a` is the only honest token, and `b`/`c` already accepted it.

**The gate still re-derives independently — confirmed at `run_validation.py:210-217`:**

```python
# Self-reported claims (audited below, never trusted as the verdict source).
self_reported_a_pass = sum(...)
# Independent verification: derive symbols from the real diff, re-run the checker.
symbols = added_symbols_from_shas(project_root, shas)
recheck = recheck_pillar_a(project_root, symbols)
```

The FAIL verdict comes solely from `recheck.pillar_a_fails > 0`; the self-reported
field only decorates a discrepancy with `fabricated_wiring_evidence`. Re-running the
recheck on the three `n/a` SHAs derived **3 / 23 / 1** symbols respectively — i.e. a
production symbol smuggled into an `n/a` task would still be derived from the diff
and checked. **The `n/a` value buys the task nothing.** Enum remains closed
(`"probably"` still emits `wiring_invalid_value`). Not a BLOCKER.

**Honesty signal:** the same commit filed `implement-dogfood-run-gate-not-wired`
(issue #133) *against its own harness* — two LOCKED rule files assert a gate that
`grep` proves absent. That is the opposite of gate-shopping.

> **Note for the record:** a **third** tooling fix of the same class exists in the span
> and was not named for adjudication — `d4086a82` (`mini_review.py` wrote into a new
> root-level `knowledge-base/`). It is declared in CHANGELOG + summary with +25 test
> lines. Flagged as L-4 so it is not silently exempt from the same scrutiny.

---

## The four proofs — re-run by me, real output

All four were executed against a real spawned process; proof 4 against the live
`therag_pgvector` container (127.0.0.1:5433).

### Proof 1 + 2 — refusal, typed, never the value, and it **survives a pipe**

```
$ env -i PATH=$PATH NODE_ENV=test PORT=0 node --import tsx src/server.ts 2>&1 | cat
{"level":"error","msg":"LOOPKNOWLEDGE_PG_URI is not set. looprag-api refuses to start
without a database because the in-memory store loses every write on restart. Set
LOOPKNOWLEDGE_PG_URI to a postgres:// or postgresql:// connection string. To run WITHOUT
persistence for local development only, set LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true
— that mode reports not_ready on /v1/healthz/ready and must never receive production
traffic.","variable":"LOOPKNOWLEDGE_PG_URI"}

$ ...; echo "exit=$?"
exit=1
```

**PASS.** Typed error, names the variable as a structured field, never a value,
exit 1, and the record survives the pipe.

I went further than the suite and split the streams:

```
refusal on STDOUT ONLY (stderr discarded):  stdout bytes=466   <full JSON record>
refusal on STDERR ONLY (stdout discarded):  stderr bytes=0
```

**The refusal lands on stdout specifically** — the exact EST-1 / SIS-2 claim. Note
this is *my* proof, not the suite's: see H-3/M-2, the shipped test merges both
streams and cannot make this assertion.

`grep -c "process.exit(" packages/api/src/server.ts` → **0**.
`process.exitCode = 1` at `server.ts:267`. **No eager exit remains.**

### Proof 3 — opt-in set: boots, 200 liveness, 503 `not_ready` / `db:'ephemeral'`

```
port=37835
--- /v1/healthz ---        HTTP 200   {"status":"ok"}
--- /v1/healthz/ready ---  HTTP 503   {"status":"not_ready","checks":{"db":"ephemeral"}}
{"level":"warn","msg":"[looprag-api] EPHEMERAL MODE — ...","mode":"ephemeral","persistence":false}
```

**PASS**, exactly as specified, banner emitted as a structured record.

### Proof 4 — real Postgres: `/ready` → 200 `db:'ok'`

```
port=42389
--- /v1/healthz ---        HTTP 200   {"status":"ok"}
--- /v1/healthz/ready ---  HTTP 200   {"status":"ready","checks":{"db":"ok"}}
EC-12: password never appears in output (len=6)  -> CLEAN
SIGTERM drain -> exit=0
```

**PASS.** Plus graceful drain confirmed.

---

## Adversarial results — what I tried and what happened

### Exact-match opt-in parsing — **I could NOT defeat it**

26 accident shapes through `validateBootEnvironment`:

```
TRUE · True · tRue · yes · YES · y · on · enabled · 0 · false · '' ·
' true' · 'true ' · '\ttrue' · 'true\n' · '"true"' · "'true'" · '1 ' · ' 1' ·
'01' · '1.0' · truthy · 'true;' · 'TRUE=1' · '2' · '-1'
   → ALL 26 REFUSED (BootConfigError)

ACCIDENTAL-ENABLE COUNT: 0
intended positives: 'true' -> ephemeral   '1' -> ephemeral
```

**Airtight.** Fails closed on every casing, whitespace, quoting and truthy-synonym
variant. This is the strongest single element of the milestone.

### Credential redaction — **I DID defeat it, 6/10** (finding H-3)

`redactUri = text.replace(/(postgres(?:ql)?:\/\/)[^@\s]*@/gi, '$1***@')` — `server.ts:51`

| Input shape | Result |
|---|---|
| `postgresql://u:hunter2@db/x` | redacted ✓ |
| `POSTGRESQL://…` (uppercase) | redacted ✓ |
| `jdbc:postgresql://…` | redacted ✓ |
| `postgresql://u:p%40ss@db/x` (spec-compliant %-encoded) | redacted ✓ |
| **`postgresql://u:p@ssw0rd@db/x`** (unencoded `@` in password) | **LEAK — `ssw0rd` survives** |
| **`postgresql://u:hun ter@db/x`** (space in password) | **LEAK — whole URI unredacted** (`\s` in the class kills the match) |
| **`postgresql://db/x?password=hunter2`** (query form) | **LEAK — no `@`, no match** |
| **`host=db user=u password=hunter2`** (libpq DSN) | **LEAK — no scheme** |
| **`PGPASSWORD=hunter2`** | **LEAK** |
| password with embedded newline before `@` | **LEAK** |

**Honest scoping of the impact** — this is HIGH, not BLOCKER:

- The **primary** refusal path (`BootConfigError`) never echoes the value at all.
  Proven above. The milestone's headline credential claim holds.
- `redactUri` is a **defense-in-depth secondary net on one branch only** — the
  `else` of the boot catch (`server.ts:260`).
- The **spec-compliant** form (percent-encoded `@`) redacts correctly.
- But EC-12 is a declared MUST-FIX, and its guarantee as written — "a URI carrying
  a password must never appear in any log" — is demonstrably narrower than claimed.
  The unencoded-`@` password is a realistic operator mistake.
- Aggravating: `console.error` at `server.ts:205 / 224 / 233` and the reconciler's
  `logger: console` at `:181` print raw error objects to the same durable sink with
  **no redaction and no test**.

---

## Findings

### H-1 · HIGH — `app.ts` 725 > 500-line budget — **ACCEPTED CAVEAT (mitigated)**

See Ruling 1. Inherited debt (720 pre-M1), +5 with no new responsibility, plan cap
met, filed as `api-app-ts-size` owned by M9. **Does not block.**

### H-2 · HIGH — EC-3's trim is dead code, and a green test pins the defect

`validateBootEnvironment` trims before validating and returns
`{mode:'persistent', pgUri: <trimmed>}` (`env-guard.ts:109`). **`bootEnv.pgUri` is
never consumed.** Verified: `grep -n "bootEnv\|pgUri" src/server.ts` returns only
lines 105, 106, 127 — the *mode*, never the value. `server.ts:120` passes raw
`process.env` to `resolvePool`, which re-reads `deps.env['LOOPKNOWLEDGE_PG_URI']`
(`:75`) and hands the **untrimmed** string to `new Pool({connectionString})` (`:84`).
`resolveQueue` does the same.

Measured end-to-end against the live Postgres:

| `LOOPKNOWLEDGE_PG_URI` shape | Guard | Real outcome |
|---|---|---|
| clean | persistent | boots, `/ready` 200 `db:ok` |
| **trailing `\n`** (k8s ConfigMap block scalar — the case EC-3 names) | persistent | **boots fine, `/ready` 200 `db:ok`** — but by pg's tolerance, not the guard's trim |
| **trailing space** | persistent | **fails closed**: `database "therag " does not exist`, no boot |
| **leading spaces** | persistent | **fails closed**: `getaddrinfo EAI_AGAIN base`, no boot |

**Honest downgrade from the sub-agent's "BLOCKER / phantom DB" framing: I could not
produce a fail-OPEN.** Every whitespace shape either works or refuses to serve.
There is no demonstrated data-loss or silent-wrong-DB vector.

It remains HIGH because a declared **MUST-FIX** edge case ships open while the suite
says it is closed:
- `env-guard.test.ts:115-120` asserts the trimmed value is *returned* → full
  confidence EC-3 is handled.
- `server.test.ts:53-67` asserts `config?.connectionString` **equals the raw env
  value** — the suite actively locks in the untrimmed path.
- No test at any level asserts what string reaches `new Pool` / pg-boss.

**Fix (small):** either consume `bootEnv.pgUri` on the boot path (one line) or delete
the dead trim and adjust the tests. Add a case asserting the string that actually
reaches `new Pool`; it must be RED against HEAD.

### H-3 · HIGH — EC-12 redaction has real bypasses and is tested only on inputs that cannot leak

See the adversarial table above. Compounding: `boot-guard.integration.test.ts:187`
spawns with `postgresql://loopknowledge:hunter2@127.0.0.1:59999/…` and asserts `hunter2` is
absent — but the resulting error is `ECONNREFUSED 127.0.0.1:59999`, which **never
contained the URI**. That assertion passes identically with `redactUri` deleted.
Same for the persistent case at `:204-208` (a successful boot logs no URI at all).

**Fix (small):** table-drive `redactUri` over the leaking shapes; route the
unredacted `console.error` sinks (`server.ts:205/224/233`) through it.

### M-1 · MEDIUM — `check_acceptance_criteria.py` filename regex is over-broad — **filed as [#135](https://github.com/getloopscale/loop-rag/issues/135)**

`_SCOPED_FILE_RE` treats *any* backticked dotted token as a scoping filename,
including a cited **rule file**. Demonstrated:

```
"size — every changed file <= 300 lines, per `.claude/rules/architecture.md`"
  → (500, {'architecture.md': 300})   # intended GLOBAL tightening silently dropped
"size — every changed file <= 300 lines"
  → (300, {})                          # correct
```

The old code returned `300` for the first form, so this shape is a genuine loosening —
and the shape is **already live**: the real M1 bullet produces a spurious
`architecture.md: 120` entry. Fix: skip the scoping branch when the criterion carries
a quantifier ("every changed file"), and/or exclude `.claude/rules/**`.

### M-2 · MEDIUM — the integration harness merges stdout and stderr, so its headline claim is unprovable

`boot-guard.integration.test.ts:67-68` concatenate both streams into one `buffer`.
The file's own docstring claims it proves "the refusal record reaches STDOUT rather
than the stderr container platforms discard". **It cannot distinguish them.** Swap
the logger's sink to `console.error` and every assertion still passes.

The *behavior* is correct — I proved it independently above (466 bytes stdout, 0
stderr). This is a test-quality gap, not a product defect. **Fix: two buffers, assert
against `stdoutBuf`.** One-line change that closes the claim the file exists to make.

### M-3 · MEDIUM — the worker has a narrower version of the same hole, undeclared — **filed as [#134](https://github.com/getloopscale/loop-rag/issues/134)**

`worker.ts:795-801` gates only on `pool === undefined || queue === undefined`.
`resolvePool`/`resolveQueue` return `undefined` **only** when the variable is absent
or `''` — neither validates shape. So `LOOPKNOWLEDGE_PG_URI=mysql://x` → both resolve
truthy → **the worker boots** → pg falls back to libpq localhost defaults. That is
verbatim the justification ADR 0008 **D2** gives for adding shape validation, applied
to the HTTP entrypoint and not to the worker. `grep -c "env-guard" worker.ts` → **0**.

Also: `worker.ts:759` uses `process.exit(code)` — the exact mechanism ADR **D3**
rejects by name for the buffered-stdout hazard, live in the sibling process
(`:1156` too).

**Scope ruling: legitimately OUT of M1.** ROADMAP § M1's objective cites
`server.ts`/`app.ts`/`healthz.ts`, the DoD says "**o processo** recusa subir"
(singular), and the defect is **pre-existing** — M1 did not introduce it.

**But the omission was never declared.** The plan never mentions it, and ADR 0008's
Context asserts *"The worker entrypoint already refuses to boot without a database"* —
true for the *absent* case, **false for the malformed case**, leaving a reader with a
false impression of parity. Fix: one sentence in the ADR's Non-goal section + a
backlog item. No code change in M1.

### M-4 · MEDIUM — three static assertions are satisfied by comments alone (vacuous)

- `server.test.ts:106` — `expect(SERVER_SOURCE).toContain('stack')` is satisfied by
  the *comment* at `server.ts:255-256`. Delete the `stack:` field entirely and it
  still passes. (EC-15 is genuinely covered behaviorally at `boot-guard:186`.)
- `server.test.ts:97` — `toContain('process.exitCode')` likewise satisfied by the
  comment block at `server.ts:262-266`.
- `server.test.ts:105` — `not.toContain('String(error)')` is bypassed by
  `` `${error}` `` or `error + ''`.

The plan's EC-18 structure-test exception is defensible only for invariants with no
behavioral counterpart. These have one — delete them rather than keep brittle greps.

### M-5 · MEDIUM — four Final-Phase acceptance criteria were never exercised, and are not listed as unmet

1. **Coverage never measured.** Plan AC: "≥ 90% on every changed file; **100% on
   `env-guard.ts`**". No coverage block in `vitest.contract.config.ts`, no
   `test:coverage` script; the gate reports `coverage — SKIP`. The summary repeats
   the SKIP without stating a plan AC is therefore unsatisfied — on the file the plan
   calls "the critical path of this milestone".
2. **`dogfood-run` never ran** — an explicit Final-Phase step. Compounded by the gate
   not being wired at all (issue #133, honestly self-filed).
3. **`scripts/deploy-dev.sh` manual confirmation** — required by AC; the readiness
   change is precisely what could break it (M1's own declared top risk 2).
4. **EC-2 `pnpm start` manual check not recorded.** Every recorded proof uses direct
   `node --import tsx src/server.ts`. The static test pins the *script string*; nobody
   recorded running it — and EC-2's whole point was that `pnpm start` keeps working.

Also: `run_validation.py` exits 1, and `cycle-implement § Validation halt-loop`
mandates either `VALIDATION_GATE_PASSED` or an honest BLOCKED report. The summary
uses `IMPLEMENTATION_COMPLETE_WITH_RECORDED_CAVEAT` — a token in **no** verdict matrix
in `cycle-rule-schema.md`. The substance is defensible; the token is invented.

### L-1 · LOW — ADR 0008 D1's headline measurement does not reproduce

ADR claims "**211 of 221** `createApp(` call sites pass no `pool`". Independently
measured at `5508e5a2~1`: **~212 of 282**. The numerator is right; the denominator is
off ~27%, making the implied "only 10 pass a pool" wrong by ~7×. **The decision is
sound and I am not disputing it** — the direction is in fact *more* strongly supported
(75% pass no pool; CI's `packages` job has no `services:` block, verified). But a
precise-looking figure that does not reproduce is the exact evidence class
`plan-confidence-golden-rule.md` calls corrosive. "144 inject zero repositories, 0
inject all eight" could not be verified — treat as unverified.

### L-2 · LOW — dangling citation in a file that never rotates

ADR `0008-…md:186` cites `packages/api/scripts/smoke.sh`, deleted by **T3.2 in the
same milestone**. The plan's own VERIFY command prints `MISSING`. Per
`audit-trail-rotation.md`, ADRs are kept indefinitely. T3.2's grep invariant also
misses `.claude/skills/dogfood-run/SKILL.md:62` (now a stale reference in a live skill).

### L-3 · LOW — exact-match parsing: `'0'` and `''` untested; other test gaps

`'0'` is the highest-value miss — the natural "off" pair for the accepted `'1'`. Any
refactor to a truthiness form silently flips it **on** (`Boolean('0') === true`),
producing exactly the silent-data-loss state this milestone eliminates. `''` is the
`docker-compose` `- VAR=` shape. Both are one-string additions to the existing
`it.each`. (My own 26-shape sweep confirms current behavior is correct — this is
regression armor, not a live defect.)

Also: `env-guard.test.ts:83-90` asserts only `.toThrow(BootConfigError)` without the
message, contrary to `testing.md § 4.1`. And EC-13's lane gating is a convention with
nothing pinning it; the EC-7 case leaks a live child to `afterEach`'s SIGKILL.

### L-4 · LOW — a third cycle-tooling fix in the span was not submitted for adjudication

`d4086a82` (`mini_review.py` root-level `knowledge-base/` path bug). Declared in
CHANGELOG + summary with +25 test lines, same class as the two adjudicated fixes.
Flagged so it is not silently exempt.

### I-1 · INFO — test determinism and env hygiene are exemplary

**Zero** `process.env` mutation across all five test files (one hit: a *read* of
`PATH`). Both guards take an injected env object, so the unit lane needs no
save/restore. The child env is built **explicitly** rather than spreading
`process.env`, with a comment naming that as "the likeliest false green" — correct
and rare. `PORT: '0'` everywhere. Fake timers restored. No real network beyond
loopback, no randomness, no clock reads in unit tests.

### I-2 · INFO — ADR 0008 is genuinely high quality; D6 is sound

Six `Rejected` sections, each with a real alternative and a measured refutation —
including **two that went against the milestone's own DoD** (queue-in-readiness,
`NODE_ENV` gating). Recording a refutation of your own acceptance criterion is a
strong honesty signal.

**On D6 specifically — sound reasoning, not a rationalization.** The load-bearing
argument is that a new `LOOPKNOWLEDGE_ENV=production` marker is *circular*: "exactly as
forgettable as `LOOPKNOWLEDGE_PG_URI`, and forgetting it fails **open** — a guard that
silently does nothing when its input is absent is worse than no guard, because it
manufactures confidence." That is a real, non-obvious insight. What disqualifies it
as a rationalization: it **names** the residual instead of asserting it away, states
a **falsifiable reopen trigger**, and answers a question the blueprint left open
rather than dodging it. A rationalization prices the risk at zero; this one prices it
and sets a tripwire.

One overstatement: D6 reason 2 says "the silent-stall risk does not materialize",
true **for orchestrated deployments**. The plan's own Drawbacks table rates the bare
`docker run` case **Medium** (Docker's `HEALTHCHECK` targets liveness). The plan is
more honest than the ADR here.

---

## Definition of Done — verified independently

`ROADMAP-v9.md § M1`, 6 bullets, **bullet 3 struck through**.

| # | Bullet | Verdict | My evidence |
|---|---|---|---|
| 1 | Refuses to boot without `LOOPKNOWLEDGE_PG_URI`; typed error naming the variable; opt-in escape | **PASS** | Proof 1+2 above — JSON record on stdout, `variable` field, exit 1, value never echoed. Opt-in exact-match, 0/26 accidental enables |
| 2 | Opt-in ⇒ `/ready` **503** `not_ready`/`db:'ephemeral'`; `/v1/healthz` stays unconditional 200 | **PASS** | Proof 3 — 200 + 503 with the exact body. `healthz.ts:81-83` checks ephemeral *before* the probe branch and the race. Liveness route byte-identical in the T2.1 diff |
| 3 | ~~Readiness also probes the queue~~ | **N/A — correctly NOT implemented** | `healthz.ts` contains no queue reference. Refutation recorded at ADR `:133` with the 0-of-18 measurement + pointer to the existing breaker at `queue.ts:134-147` |
| 4 | Negative tests over all three states, each asserting the **specific typed message** | **PASS** | `boot-guard.integration.test.ts` run twice: without DB → `4 passed, 2 skipped` (EC-13 gating proven); with live Postgres → **`6 passed`**. Message asserted by *importing* `MISSING_PG_URI_MESSAGE`, an equality not a substring |
| 5 | ADR promoted from the draft | **PASS** (with L-2) | `adrs/0008-…md`, 235 LoC, supersedes the draft by full path ×3, 6 Rejected sections. Caveat: dangling `smoke.sh` citation |
| 6 | Wiring triad: boot path is caller; integration test across three configs; refusal + ephemeral observable in structured log **and in metric**, not `console.warn` | **PARTIAL** | Caller ✓ (`server.ts:105`, first statement of `bootServer()`). Integration across all three ✓ (6/6). `console.warn` eliminated ✓ (grep = 0). **But "em métrica" is NOT delivered — no counter or gauge exists.** The plan converts it to "two runtime-observable signals rather than a counter", arguing `packages/api` has no counter facility and a refusing process has no scrape endpoint. Sound and pre-declared — but it is a **scope reduction against the roadmap's literal DoD text**, and unlike bullet 3 the roadmap was never amended for it |

**DoD bullet 6 requires an explicit human disposition** — either amend `ROADMAP-v9.md`
the way bullet 3 was amended, or deliver the metric. It must not be inherited silently.

---

## Hard gates (`cycle-review.md`) — all 5

| Gate | Result | Evidence |
|---|---|---|
| Failing tests on the working branch | **PASS** | `pnpm --filter looprag-api test` → **145 files, 1457 passed, 3 todo, 0 failed** (24.4s). Matches the claimed count exactly |
| New secrets committed | **PASS** | No `.env` / `credentials*` / `*.pem` / `*.key` in the changed-file list. Additionally: password never appears in any proof output |
| Direct commit to `main` | **PASS** | `git branch --show-current` → `develop`; every commit in the span is on `develop` |
| `Co-Authored-By` in ANY commit of the span | **PASS** | `git log 5508e5a2~1..HEAD --format='%H%n%B' \| grep -i co-authored` → **no match** |
| `CHANGELOG.md` updated | **PASS** (with M-5 caveats) | `[Unreleased] § Added` + `§ Removed` both carry M1 entries. The two product entries are **exemplary and consumer-facing** — behavior change, old behavior, operator-visible symptom, migration path. Caveats: zero `(#NNN)` ticket refs across the whole `[Unreleased]` block (Rule 6 requires them; released sections do have them), and `c8855293` introduced a **duplicate `### Fixed` heading** |

---

## Required to reach `READY_TO_MERGE`

Three small, local fixes. None requires re-planning.

1. **H-2** — consume `bootEnv.pgUri` on the boot path (one line), or delete the dead
   trim; add a test asserting the string that actually reaches `new Pool`, RED against
   HEAD; unpin `server.test.ts:53-67`.
2. **H-3** — table-drive `redactUri` over the leaking shapes (unencoded `@`,
   whitespace, `?password=`, libpq DSN); route `server.ts:205/224/233` through it.
3. **M-2** — split `stdout`/`stderr` buffers in the integration harness and assert the
   refusal against `stdoutBuf`.

Recommended in the same pass (cheap): **M-3** ADR Non-goal sentence + backlog item for
the worker; **M-4** delete the three vacuous static assertions; **M-1** narrow the
filename regex.

**Explicitly NOT required:** shrinking the `app.ts` JSDoc, or any change that reaches
`run_validation.py` exit 0 by adjusting a number rather than the code.

---

## What I could NOT verify, and why

- **`pnpm --filter looprag-api dogfood-run`** — the gate is not wired into
  `run_validation.py` at all (issue #133, self-filed and independently confirmed:
  `grep -c "check_dogfood_run\|df_invoke"` → 0). The E2E lane was neither auto-run nor
  manually run. Not fixable inside this review.
- **`scripts/deploy-dev.sh`** — requires a dev cluster I did not exercise. Its
  liveness+readiness gate is exactly what M1's readiness change could break.
- **Coverage on `env-guard.ts`** — no coverage tooling is configured in the package, so
  the plan's "100% on env-guard.ts" AC cannot be evaluated at all, by me or the gate.
- **ADR D1's "144 inject zero repositories, 0 inject all eight"** — the sampled claim
  from the same sentence was off by 27% (L-1), so I am not treating the unsampled ones
  as verified.
- **A fail-OPEN for H-2** — I constructed leading-space, trailing-space and
  trailing-newline URIs and got fail-closed or correct behavior in every case. A
  padded shape that lands on libpq localhost defaults *and* finds a live local
  database is plausible in principle but I did not demonstrate one. I am reporting
  what I proved, not what I suspect.
- **RED-before-GREEN order for any product task** — git cannot prove it: every code
  task commits test and implementation together. Permitted by
  `cycle-implement` ("atomic commit referencing the task ID"), but the ordering is
  asserted rather than evidenced. `T3.2` is the sharpest case — its
  `existsSync(smoke.sh) === false` assertion was committed in the same commit that
  deleted the file, so it was never red in repository history. A process note for the
  cycle, not a defect unique to M1.

---

## Sources

- Plan — `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md`
- Blueprint — `.claude/knowledge-base/discoveries/blueprints/v9-m1-fail-fast-sem-postgres-blueprint.md` (§ Addendum 2026-07-26)
- Implementation summary (treated as a claim, verified) — `.claude/knowledge-base/implementations/v9-m1-fail-fast-sem-postgres-implementation.md`
- ADR — `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md`
- Roadmap — `ROADMAP-v9.md § M1`
- Backlog — `.claude/knowledge-base/backlog.md` (`api-app-ts-size`, `implement-dogfood-run-gate-not-wired` / #133)
- Rules — `cycle-review.md`, `cycle-implement.md`, `testing.md`, `architecture.md`, `error-handling.md`, `parsimony-ladder.md`, `cycle-rule-schema.md`
