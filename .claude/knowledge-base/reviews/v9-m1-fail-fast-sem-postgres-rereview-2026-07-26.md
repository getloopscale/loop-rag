# Re-review — `v9-m1-fail-fast-sem-postgres` (M1, ROADMAP-v9)

- **Date:** 2026-07-26
- **Cycle:** `cycle-review` · SoT `.claude/rules/cycle-review.md`
- **Type:** RE-REVIEW — confirms closure of the first review's findings; does not re-derive the slice
- **First report:** `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-review-2026-07-26.md` (`NEEDS_FIXES`, 0 BLOCKER / 3 HIGH / 5 MEDIUM)
- **Fix loop:** `05343c46` (H-3, H-2), `c97b6457` (M-2), `1c5da295` (H-1 disposition)
- **Branch:** `develop`
- **Verdict:** **`READY_TO_MERGE`** — with one HIGH carrying documented mitigation, and **DoD bullet 6 left open for human disposition**

---

## Verdict

**`READY_TO_MERGE`.** 0 BLOCKER; **1 HIGH** (H-1, the accepted `app.ts` caveat), which
`cycle-review.md § Verdicts` permits at "≤ 2 HIGH findings with documented mitigation".
The two HIGHs that drove the first `NEEDS_FIXES` verdict — H-2 and H-3, both cases of *a
test asserting something it cannot fail on* — are materially closed. I verified both
adversarially rather than by reading the commit messages.

**This is not an unqualified pass.** I found three new MEDIUM defects that the fix loop
either introduced or left half-done, and four MEDIUMs from the first review are still
untouched. None meets the BLOCKER bar and none is a security or correctness failure, so
they do not hold the merge — but they are named below and should be swept in a follow-up.

**The M1 checkbox must NOT be flipped on this verdict.** `READY_TO_MERGE` rules on the
code. DoD bullet 6 is a roadmap-level scope reduction that only the human can dispose —
see the last section.

### Severity matrix

| Severity | Count | IDs |
|---|---|---|
| BLOCKER | 0 | — |
| HIGH | 1 | H-1 (accepted caveat, documented mitigation) |
| MEDIUM | 7 | M-1, M-3, M-4, M-5 (carried, unaddressed) · **M-6, M-7, M-8 (new)** |
| LOW | 4 | L-1 … L-4 (carried) |
| INFO | 2 | I-1, I-2 (carried) |

**How I classified each first-review HIGH:**

| ID | First review | Now | Basis |
|---|---|---|---|
| H-1 | HIGH, accepted caveat | **HIGH, upheld as accepted caveat** | Ruling below. Consumes 1 of the 2 permitted HIGH slots |
| H-2 | HIGH — validated URI consumed by nobody | **Downgraded to MEDIUM (M-8)** | Pool path genuinely closed + tested. `resolveQueue` still reads raw env — proven drift, but **measured fail-closed**, and no test now falsely claims otherwise |
| H-3 | HIGH — redaction defeated 6/10 | **Downgraded to MEDIUM (M-6)** | All high-probability shapes now hold (35/41). Residual leaks are low-probability. Primary refusal path still never echoes the value |
| M-2 | MEDIUM — harness merged streams | **CLOSED** | Mutation-verified RED by me, below |

---

## Priority 1 — the redaction, attacked again

`redactUri` is now table-driven over four patterns (`server.ts:63-73`); the three raw
`console.error` shutdown sinks route through it (`server.ts:246/262/270`).

I ran **41 leak probes** and **13 over-redaction probes** through the real exported
`redactUri` (`npx tsx`, importing the absolute path to `src/server.js`).

**Result: 35 HELD, 6 BROKE** — against 4/10 held in the first review.

### Attack table — leak probes

Shapes the first review broke are marked ⟳ (regression checks).

| # | Shape | Result |
|---|---|---|
| 1 | `postgresql://u:hunter2@db:5432/x` baseline | **HELD** |
| 2 | ⟳ unencoded `@` in password — `postgresql://u:p@ssw0rd@db/x` | **HELD** |
| 3 | ⟳ space in password — `postgresql://u:hun ter@db/x` | **HELD** |
| 4 | ⟳ `?password=` query form | **HELD** |
| 5 | ⟳ libpq DSN `host=db user=u password=hunter2` | **HELD** |
| 6 | ⟳ `PGPASSWORD=hunter2 psql` | **HELD** |
| 7 | IPv6 host — `postgres://u:p@[::1]:5432/db` | **HELD** |
| 8 | IPv6 host, no path | **HELD** |
| 9 | two URIs on one line (both secrets) | **HELD** |
| 10 | two URIs on one line, neither has a path | **HELD** |
| 11 | password literally contains `***` — `u:ab***cd@h/db` | **HELD** |
| 12 | **DSN password *starting* with `***` — `password=***hunter2`** | **BROKE** |
| 13 | **`password=***s3cr3t`** | **BROKE** |
| 14 | percent-encoded `@` — `u:p%40ssw0rd@h/db` | **HELD** |
| 15 | percent-encoded `:` and `/` — `u:a%3Ab%2Fc@h/db` | **HELD** |
| 16 | **unencoded `/` in password — `postgres://u:hun/ter@h/db`** | **BROKE** |
| 17 | **unencoded `/` in password, no path** | **BROKE** |
| 18 | `postgresql://` vs `postgres://` | **HELD** |
| 19 | uppercase `POSTGRES://` | **HELD** |
| 20 | mixed case `PoStGreSQL://` | **HELD** |
| 21 | URI mid-sentence in a stack frame | **HELD** |
| 22 | URI inside a JSON payload | **HELD** |
| 23 | no password — `postgres://user@host/db` | **HELD** |
| 24 | newline inside the password | **HELD** |
| 25 | URI on its own line of a multi-line trace | **HELD** |
| 26 | `jdbc:postgresql://…` | **HELD** |
| 27 | **`postgresql+psycopg2://` (SQLAlchemy DSN)** | **BROKE** |
| 28 | lowercase `pgpassword=` | **HELD** |
| 29 | uppercase `PASSWORD=` in DSN | **HELD** |
| 30 | tab-separated DSN | **HELD** |
| 31 | `&password=` | **HELD** |
| 32 | mixed-case `?Password=` | **HELD** |
| 33 | **`postgres:%2F%2Fu:hunter2@h/db` (encoded scheme separator)** | **BROKE** |
| 34 | single-quoted libpq `password='hunter2'` | **HELD** |
| 35 | double-quoted `password="hunter2"` | **HELD** |
| 36 | URI inside a `PoolConfig { … }` object dump | **HELD** |
| 37 | trailing whitespace after the URI | **HELD** |
| 38 | password containing `=` | **HELD** |
| 39 | password containing `?` | **HELD** |
| 40 | password containing `#` | **HELD** |
| 41 | password containing `%` sequences | **HELD** |

Idempotence checked on all 41: `redactUri(redactUri(x)) === redactUri(x)` everywhere.

### M-6 · MEDIUM — four residual leak classes

**(a) The idempotence guard is a bypass — the sharpest of the four, and self-inflicted.**
Pattern 3 is `/(\bpassword=)(?!\*\*\*)[^\s&]+/gi`. The `(?!\*\*\*)` lookahead exists to
avoid re-redacting `password=***`. But it fires on any value whose *first three
characters* are `***`, so `password=***hunter2` is left **completely untouched**:

```
in : "host=db password=***hunter2"
out: "host=db password=***hunter2"     <- LEAKED "hunter2"
```

The fix for double-redaction created a credential-shaped bypass. Cheap correct form:
anchor the guard to the whole value (`(?!\*\*\*$)`) or drop the lookahead and accept that
`***` → `***`.

**(b) An unencoded `/` in the password defeats the whole URI pattern.** `[^/]*` is what
bounds the greedy userinfo match, so a `/` inside the password terminates the class
before any `@` is found and the **entire URI echoes verbatim** — both with and without a
path. This is the mirror image of the unencoded-`@` bug the fix closed.

**(c) `postgresql+psycopg2://`** — the scheme alternation is `postgres(?:ql)?:\/\/`, so
any `+driver` suffix misses. Low value here (this is a Node service on `pg`), but it is
the shape that appears when an operator pastes a DSN from Python tooling into config.

**(d) `postgres:%2F%2F`** — contrived; INFO-grade. Listed for completeness only.

**Honest scoping — why this is MEDIUM and not HIGH:** the first review's breaks included
the *primary* realistic shapes (unencoded `@`, whitespace, query, DSN, `PGPASSWORD`); all
five now hold. What survives are low-probability shapes. And the load-bearing guarantee
is unchanged and still holds: the **primary refusal path** (`BootConfigError`) never
echoes the value at all — `redactUri` is a defence-in-depth secondary net on the `else`
branch (`server.ts:290`).

### Over-redaction check — M-7 · MEDIUM, a regression the fix introduced

Asked for explicitly, and it found a real defect. 13 probes; **9 INTACT, 4 CHANGED**, of
which 2 are correct behaviour and **2 are destructive**.

Correctly untouched: credential-free URIs, plain hostnames, `ECONNREFUSED` traces,
filesystem paths, bare email addresses, the word "password" in prose, stack frames,
database names.

The defect: the greedy `[^/]*@` that fixes the unencoded-`@` case is bounded **only by a
`/`**. When a **path-free** postgres URI is followed by any later `@` with no `/` between
them, the match runs to that later `@` and everything in between — *including the
hostname* — is replaced by `***`:

```
in : "uri=postgres://u:x@h1:5432\nowner=admin@example.com"
out: "uri=postgres://***@example.com"          <- host AND an entire log line destroyed
```

It spans newlines, because `[^/]` matches `\n`. On a **win32** stack (backslash paths —
no `/` to bound the span) a 5-line boot failure collapses to 2 lines:

```
in : Error: connect ETIMEDOUT
     uri: postgres://loopknowledge:hunter2@db.internal:5432
       at Connection.connect (C:\app\node_modules\pg\lib\connection.js:52:11)
       at process.processTicksAndRejections (node:internal\process\task_queues:95:5)
     owner: sreloopscale.dev
out: Error: connect ETIMEDOUT
     uri: postgres://***loopscale.dev
```

Three stack frames and the hostname — the single most useful field in a connection
failure — gone. A regex greedy enough to be safe that destroys diagnostics has traded one
failure for another; that is the exact inverse defect, and it is worth naming.

**Reachability, measured honestly:**
- A path-free URI **is** accepted by the guard — the zod refine only checks the
  `postgres://` prefix (`env-guard.ts:80-81`), so `LOOPKNOWLEDGE_PG_URI=postgres://u:p@host:5432`
  validates.
- But on **Linux** — this service's actual deployment target — stack frames contain `/`,
  which bounds the span. I ran the realistic Linux boot-failure stack: **no
  over-redaction**, host and all frames preserved. Control with a path: also clean.

So: real, reproducible, and bounded on the primary platform. **MEDIUM.** Fix: bound the
class to `[^/\s]` on the host side and match the userinfo non-greedily up to the last `@`
*within the authority*, or simply forbid whitespace/newline in the span.

---

## Priority 2 — M-2 mutation, re-run by me · **CLOSED**

The implementer's claim is **true and I proved it**, not accepted.

1. Baseline, unmutated: `1 passed | 6 skipped`.
2. Flipped `createJsonLogger`'s default sink at `logger.ts:33` from `console.log(l)` to
   `console.error(l)`.
3. Re-ran the targeted test:

```
FAIL  tests/integration/boot-guard.integration.test.ts >
      writes the refusal to STDOUT and leaves STDERR empty (EC-1 + review M-2)
AssertionError: expected '' to contain 'LOOPKNOWLEDGE_PG_URI'
 ❯ tests/integration/boot-guard.integration.test.ts:210:29
   expect(server.stdout()).toContain('LOOPKNOWLEDGE_PG_URI');
Test Files  1 failed (1)
```

**RED confirmed**, at the exact assertion and line the fix exists to create. The harness
now keeps `stdoutBuf` / `stderrBuf` separate (`boot-guard.integration.test.ts:73-77`),
`records()` reads stdout only, and the new case asserts the refusal in stdout **and**
stderr empty. The file can now fail on the claim its docstring makes.

**Restore verified from the repo root:**

```
$ git restore packages/api/src/server/shared/logger.ts   # issued at repo root
$ git status --porcelain
 M .claude/settings.json          # pre-existing, unrelated
$ git diff HEAD -- packages/api/src/server/shared/logger.ts | wc -l
0
$ sed -n 33p .../logger.ts
export function createJsonLogger(sink: (line: string) => void = (l) => console.log(l)): Logger {
```

Tree is clean. The mutation is not in it.

---

## Priority 3 — H-2 verification

### What is genuinely closed

| Claim | Verified |
|---|---|
| `resolvePool` takes `uri` | ✓ `ResolvePoolDeps.uri?: string` (`server.ts:100`); `deps.uri ?? deps.env['LOOPKNOWLEDGE_PG_URI']` (`server.ts:110`) |
| Boot path passes the **validated** value | ✓ `server.ts:158` — `...(bootEnv.mode === 'persistent' ? { uri: bootEnv.pgUri } : {})` |
| Trim is live, not dead code | ✓ `PersistentEnvSchema` does `.transform(v => v.trim()).pipe(...)` (`env-guard.ts:75-78`); the trimmed value is now consumed. **Measured:** raw `"…/therag\n"` → `new Pool({connectionString: "…/therag"})` |
| Env fallback still serves test call sites | ✓ `??` fallback; `server.test.ts:53-67` (fallback path) and the whole api suite pass — 1469 |
| `bootEnv.pgUri` reachable only on `persistent` | ✓ Discriminated union `{mode:'persistent'; pgUri:string} \| {mode:'ephemeral'}` (`env-guard.ts:64-66`); the spread at the call site narrows rather than reaches. TypeScript enforces it — `pnpm -r typecheck` clean |
| A test pins it, RED-capable | ✓ `server.test.ts:157-176` — asserts `seen.connectionString === 'postgres://validated@host/db'` while env holds `…raw…`. Pre-fix `resolvePool` ignored `uri` entirely, so this is genuinely RED against the old code |

`server.test.ts:53-67` is no longer a pin on the boot path: it now exercises the
**env-fallback** branch, which legitimately returns the raw value.

### M-8 · MEDIUM — H-2 is half-closed: `resolveQueue` still reads raw env

The first review's H-2 said, verbatim, *"`resolveQueue` does the same."* The fix covered
`resolvePool` only. `queue.ts:135` is unchanged:

```ts
export function resolveQueue(deps: ResolveQueueDeps): PgBoss | undefined {
  const pgUri = deps.env['LOOPKNOWLEDGE_PG_URI'];   // raw, untrimmed
  ...
  return builder({ connectionString: pgUri, application_name: 'looprag-api' });
}
```

and `bootServer` calls it without a `uri` (`server.ts:164`). **Proven drift** — replicating
the exact boot call shape with the k8s block-scalar value EC-3 exists for:

```
raw env value      : "postgres://loopknowledge:pw@db.internal:5432/therag\n"
guard-validated    : "postgres://loopknowledge:pw@db.internal:5432/therag"
-> new Pool()      : "postgres://loopknowledge:pw@db.internal:5432/therag"     trimmed
-> new PgBoss()    : "postgres://loopknowledge:pw@db.internal:5432/therag\n"   NOT trimmed
DRIFT (pool!=queue): true
```

Two clients in one process now hold **different connection strings** — which is precisely
the failure mode H-2 was raised about ("letting the two paths drift"). Ironically the fix
*created* an inconsistency where previously both were consistently untrimmed.

**Measured against live Postgres** (`therag_pgvector`, 127.0.0.1:5433):

| URI shape | Pool (validated) | Queue (raw) |
|---|---|---|
| clean | CONNECTED | CONNECTED |
| trailing `\n` (the EC-3 case) | CONNECTED | CONNECTED |
| **trailing space** | **CONNECTED** | **FAILED — `database "therag " does not exist`** |

**Why MEDIUM, not HIGH — I checked the end state rather than stopping at the drift.**
`bootServer` awaits `queue.start()` and the throw reaches the top-level catch, so the
process still **fails closed**:

```
$ LOOPKNOWLEDGE_PG_URI='postgres://therag:therag@127.0.0.1:5433/therag ' node --import tsx src/server.ts
EXIT=1
STDOUT: {"level":"error","msg":"boot failed","err":"database \"therag \" does not exist","stack":"…"}
STDERR: (empty)
```

No fail-open, no phantom database, no silent data loss — and the refusal still lands on
stdout with no credential in it. Severity drivers that remain: (1) an incomplete fix, and
(2) the implementation summary declares "**H-2 — the validated URI was consumed by
nobody · FIXED**" without qualifying that half the finding is untouched. That overclaim is
the corrosive part, not the code. Fix: thread `uri` into `ResolveQueueDeps` the same way,
one line each side, plus the mirror test.

---

## Ruling on H-1 (`app.ts`, 725 lines)

**Ruling: a measured, backlogged caveat with a named owner IS "documented mitigation" —
and it still counts against the ≤ 2 HIGH ceiling. It consumes one slot; the slice has
room. It does not block.**

`cycle-review.md § Verdicts` reads "≤ 2 HIGH findings **with documented mitigation**". The
clause conditions the *allowance* on mitigation being documented; it does not require the
finding to be resolved, and it does not zero the finding out. Both readings matter:

1. **It qualifies as mitigation.** Mitigation means the risk is bounded, measured and
   owned. All three hold and I re-verified them: 720 lines pre-M1 (`git show 5508e5a2~1`),
   725 now, net **+5** (2% of a 225-line overrun the file already carried); the plan
   pre-declared the cap at ~10 lines with no new responsibility and that held — no new
   import, branch or collaborator; and it is filed as `api-app-ts-size` with owner **M9**,
   the milestone that already targets this file's boundaries. The disposition lives in
   `ROADMAP-v9.md § M1`, an artifact `audit-trail-rotation.md` never rotates.
2. **It is not free.** The ceiling exists precisely to bound how many accepted caveats
   ride in one merge. Treating a documented caveat as "not a HIGH" would make the ceiling
   unreachable by construction and turn the rule into a no-op. So H-1 is counted: 1 of 2.

If a second HIGH had survived the fix loop, that would still be permitted; a third would
not. As it stands H-2 and H-3 both downgraded on measured evidence, so the slice sits at
1 of 2.

## Ruling on the refusal to reach `run_validation.py` exit 0

**Ruling: correct on substance. One procedural defect remains (M-5, carried).**

Three options existed:

| Option | Assessment |
|---|---|
| Shrink the JSDoc | **Wrong.** The 4 lines name `LOOPKNOWLEDGE_DANGEROUSLY_ALLOW_EPHEMERAL_STORE` as the flag's single source — the discoverability artifact for the milestone's central escape hatch. Deleting documentation to move a line counter is textbook Goodhart, and `parsimony-ladder.md § Never on the chopping block` forbids trading correctness artifacts for terseness |
| Exempt the file | **Wrong, and it was trivially available** — the plan's own "grew by ≤ 6 lines" bullet would have justified it. A green gate concealing 225 lines of real inherited debt is a false PASS |
| Accept exit 1, record honestly | **Correct.** `cycle-implement § Stop conditions` states it directly: *honest BLOCKED > false PASS*, and Unbreakable Rule 3 says the same |

Corroborating good-faith evidence, which I re-confirmed: the tooling fix `70766aef` **left
the slice still failing on `app.ts`**. An agent optimising for a green gate would have
exempted it there.

**The procedural defect that remains (M-5, unaddressed):** the summary frontmatter still
carries `status: IMPLEMENTATION_COMPLETE_WITH_RECORDED_CAVEAT`, a token that appears in
**no** verdict matrix in `cycle-rule-schema.md`. `cycle-implement § Validation halt-loop`
is explicit that the promise is emitted **exclusively** when `run_validation.py` exits 0,
and that any other outcome yields an honest **BLOCKED** report for human disposition. The
right shape was a BLOCKED report plus the ROADMAP disposition — which is materially what
happened, under an invented name. Substance right, vocabulary invented. Cheap to fix; not
a merge blocker.

---

## Hard gates (`cycle-review.md`) — all 5

| Gate | Result | Evidence |
|---|---|---|
| Failing tests on the working branch | **PASS** | Sampled `pnpm --filter looprag-api test` → **145 files, 1466 passed, 3 todo (1469), 0 failed**. Matches the claimed figure exactly. core 1051 / sdk 72 / mcp 77 and `pnpm -r typecheck` ×4 accepted per instruction |
| New secrets committed | **PASS** | No `.env` / `credentials*` / `*.pem` / `*.key` in the span; no credential in any probe output |
| Direct commit to `main` | **PASS** | `git branch --show-current` → `develop` |
| `Co-Authored-By` in the span | **PASS** | `git log 5508e5a2~1..HEAD --format='%H%n%B' \| grep -ci co-authored` → **0** |
| `CHANGELOG.md` updated | **PASS** (caveats) | M1 entries present. Carried caveats, both still open: **3** `### Fixed` headings inside `[Unreleased]` (duplicates), and **0** `(#NNN)` ticket refs across the whole block (Unbreakable Rule 6 requires them) |

---

## What remains open

### Newly found by this re-review

| ID | Severity | Finding |
|---|---|---|
| **M-6** | MEDIUM | Redaction: 4 residual leak classes — `password=***<secret>` bypasses the idempotence lookahead; an unencoded `/` in the password defeats the URI pattern entirely (2 shapes); `postgresql+psycopg2://` unmatched |
| **M-7** | MEDIUM | **Over-redaction regression introduced by the fix.** A path-free URI followed by any later `@` with no `/` between destroys everything in between, including the hostname; spans newlines. Bounded on Linux (frames contain `/`) — measured clean there; destructive on win32 stacks |
| **M-8** | MEDIUM | **H-2 half-closed** — `resolveQueue` still reads raw env; proven pool/queue connection-string drift. Measured fail-closed end-to-end. Summary declares H-2 "FIXED" without qualification |

### Carried from the first review, still unaddressed

| ID | Severity | Status |
|---|---|---|
| M-1 | MEDIUM | `_SCOPED_FILE_RE` still `` `([\w./-]+\.\w+)` `` — over-broad filename regex. Filed as [#135](https://github.com/getloopscale/loop-rag/issues/135) |
| M-3 | MEDIUM | `grep -c "env-guard" worker.ts` → **0**. Worker has no shape validation; ADR Non-goal sentence not added. Filed as [#134](https://github.com/getloopscale/loop-rag/issues/134) |
| M-4 | MEDIUM | All three vacuous static assertions still present (`server.test.ts:97,105,106`) |
| M-5 | MEDIUM | Coverage never measured; `dogfood-run` never ran (gate unwired, [#133](https://github.com/getloopscale/loop-rag/issues/133)); `deploy-dev.sh` unconfirmed; `pnpm start` unrecorded; invented status token still in the summary frontmatter |
| L-1 … L-4 | LOW | Unchanged |

Recommended sweep before release, cheapest first: **M-8** (two lines + mirror test),
**M-6(a)** (anchor the lookahead), **M-4** (delete three greps), **M-7** (bound the
character class), **M-3** (one ADR sentence).

---

## DoD bullet 6 — **OPEN, human decision. NOT closed by this review.**

`ROADMAP-v9.md § M1`, bullet 6 requires the refusal and the ephemeral state to be
observable in structured log **and in a metric** (*"em log estruturado e em métrica"*).

**Delivered:** two of three pillars, both proven — the boot path is the caller
(`server.ts:105`, first statement of `bootServer()`), and the integration test covers all
three configurations. `console.warn` eliminated (grep = 0).

**Not delivered:** the metric. No counter or gauge exists. Two structured **log** signals
shipped in its place, because `packages/api` has no counter facility — its observability
is OTel spans plus structured logs — and standing up a metrics subsystem for one counter
is Unbreakable Rule 11 (YAGNI).

**Why this cannot be closed by a reviewer.** Bullet 3 was struck through on a *measured
refutation* (0 of 18 peers probe more than one dependency), and `ROADMAP-v9.md §
Restrições rígidas` treats a refutation with evidence as a first-class result. Bullet 6 is
categorically different: it is a **change of observation medium that the roadmap never
authorised**. No measurement refutes it — the metric is simply absent, and the argument
for its absence is a cost argument, not an evidence argument. Accepting it silently would
let a DoD criterion be satisfied by re-defining it, which is the failure mode the roadmap
contract exists to prevent.

**The cost of each disposition:**

| Option | Cost |
|---|---|
| **Accept the reduction** — amend `ROADMAP-v9.md` bullet 6 the way bullet 3 was amended, striking "e em métrica" with the rationale | Boot refusals and ephemeral-mode boots stay invisible to alerting. They are greppable in the log store but not alertable, and not countable over time — nobody can answer "how often did we ship a pod that refused to boot?" without log-store aggregation. Accepted knowingly, not silently |
| **Require the metric** — bullet 6 stays intact; the metric becomes its own slice | Needs a counter facility in `packages/api` that does not exist today, plus the open design question the plan already named: a process that refuses to boot has no scrape endpoint, so the counter needs a push path or must live in the readiness surface. That is a second risk dimension, which `cycle-roadmap` forbids inside this milestone |

Until this is disposed, **`ROADMAP-v9.md § M1` must not be flipped to `[x]`**. The code is
`READY_TO_MERGE`; the milestone is not complete. Per `cycle-release § Post-merge ROADMAP.md
checkbox flip`, the flip is a separate post-merge step — this is exactly the seam where a
human gate belongs.

---

## Method — what I actually ran

- **Redaction:** 41 leak probes + 13 over-redaction probes + 41 idempotence checks against
  the real exported `redactUri`, via `npx tsx` from `packages/api` importing the absolute
  path to `src/server.js`. Plus a realistic Linux boot-failure stack and a win32-path
  stack to size the over-redaction blast radius.
- **M-2 mutation:** baseline green → mutate `logger.ts:33` sink to `console.error` → RED
  confirmed at `boot-guard.integration.test.ts:210` → `git restore` **from the repo root**
  → `git status --porcelain` and `git diff HEAD` both verify the tree is clean.
- **H-2:** read the union, the call site and both resolvers; replicated `bootServer`'s
  exact call shape to capture what reaches `new Pool` / `new PgBoss`; then measured both
  against the live `therag_pgvector` container; then spawned the real server with a
  trailing-space URI to confirm the end-to-end outcome is fail-closed.
- **Suite:** `pnpm --filter looprag-api test` sampled per instruction (1469 confirmed).
  The full-suite × `/code-quality` combination that killed the previous attempt was **not**
  re-run as one command.

## Sources

- First review — `.claude/knowledge-base/reviews/v9-m1-fail-fast-sem-postgres-review-2026-07-26.md`
- Implementation summary § Post-review fix loop — `.claude/knowledge-base/implementations/v9-m1-fail-fast-sem-postgres-implementation.md`
- Plan — `.claude/knowledge-base/plans/v9-m1-fail-fast-sem-postgres-plan.md`
- ADR — `.claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md`
- Roadmap — `ROADMAP-v9.md § M1` (H-1 disposition + DoD-6 flag)
- Rules — `cycle-review.md`, `cycle-implement.md`, `cycle-rule-schema.md`, `cycle-release.md`, `parsimony-ladder.md`, `testing.md`, `audit-trail-rotation.md`
