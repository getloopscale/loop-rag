---
agent: review-dogfood-run-skill-domain-concurrency
review_target: main..HEAD for plan dogfood-run-skill
domain: concurrency
domain_confidence: 0.202
domain_specific_patterns_checked:
  - "Promise.all over sub-cases sharing server state"
  - "module-level singleton repository across createApp() instances"
  - "Promise wrapping serve() boot with bind callback"
  - "try/finally cleanup of HTTP server (Hono node-server / Node http.Server.close)"
  - "Port 0 kernel assignment + parallel runner isolation"
  - "Evidence file write (mkdir recursive + concurrent overwrite)"
  - "readdir + sequential frontmatter read in findBaselineDir"
  - "subprocess.run blocking call with timeout=600s in df_invoke"
  - "Auto-run unhandled rejection / .catch().finally(process.exit(0))"
  - "globby async file discovery + .sort() determinism"
pre_reads_completed:
  - ".claude/agents/review-dogfood-run-skill-2026-06-05/domain-concurrency.md"
  - ".claude/knowledge-base/plans/dogfood-run-skill-plan.md (head)"
  - "packages/api/dogfood/runner.ts (full)"
  - "packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts (full)"
  - "packages/api/dogfood/_helpers/evidence.ts (full)"
  - "packages/api/dogfood/_helpers/regression.ts (full)"
  - "packages/api/dogfood/runner.test.ts (full)"
  - "packages/api/src/server/handlers/collections.ts (full)"
  - "packages/api/src/server/store/collections-store.ts (full)"
  - "packages/api/src/server/app.ts (full)"
  - "packages/api/src/server.ts (full)"
  - "packages/api/src/server/handlers/collections.ts module-level binding verified via grep"
  - ".claude/skills/dogfood-run/scripts/df_invoke.py (full)"
  - ".claude/rules/cycle-rule-schema.md (lines 55-65, dogfood-run row verified)"
pre_reads_skipped_because_absent:
  - ".claude/skills/concurrency-patterns/SKILL.md (not registered — confirmed via ls)"
  - ".claude/knowledge-base/discoveries/blueprints/concurrency-blueprint.md (not present)"

findings:
  - id: F-dom-1
    severity: HIGH
    file: packages/api/src/server/handlers/collections.ts
    line: 22
    plan_ref: "Spawn-task concern #1 — 'do they share the API server's in-memory state (createApp() instance)? Could one POST's id be returned to another sub-case if they execute interleaved?'"
    domain_anchor: "rules/architecture.md § 1 — composition root + § 2 DIP — wiring of concretes belongs at the composition root, NEVER inside business code"
    summary: |
      Module-level singleton repository: every createApp() call shares the SAME
      in-memory collections Map. Concurrency hazard for /dogfood-run is REAL but
      *currently latent* because runner.ts spawns only ONE server per process.
      The hazard materializes the moment a second parallel runner is spawned in
      the same Node process (e.g., for matrix testing) OR a scenario file
      decides to call createApp() again to "reset state" — sub-cases would
      observe each other's writes.
    evidence: |
      packages/api/src/server/handlers/collections.ts:
      ```ts
      import { ...createInMemoryCollectionsRepository } from '../store/collections-store.js';

      const moduleDefaultRepository = createInMemoryCollectionsRepository();  // ← MODULE-LEVEL

      export function registerCollectionsRoutes(
        app: OpenAPIHono,
        repository: CollectionsRepository = moduleDefaultRepository,  // ← default = shared
      ): void { ... }
      ```
      packages/api/src/server/app.ts:31 calls `registerCollectionsRoutes(app)`
      WITHOUT injecting a fresh repository — every createApp() invocation reuses
      `moduleDefaultRepository`. The Map persists across `serve()` lifecycles in
      the same Node process.

      Why not exploited TODAY in s001 sub-cases (Promise.all over 4 sub-cases):
      - Sub-case 1 (status201_with_id) — only asserts the ID matches `/^col_[a-z0-9]+$/`.
        Independent of any other sub-case's writes.
      - Sub-case 2 (echoes_provided_name) — POSTs with name 'dogfood-s001',
        asserts response echoes the same name. Independent.
      - Sub-case 3 (consecutive_calls_different_ids) — POSTs twice within the
        same sub-case and compares the two ids. Independent of sub-cases 1/2/4.
        Critically: createId() (cuid2) is global-state-free, so interleaving
        across sub-cases CANNOT collide an id.
      - Sub-case 4 (no_body_returns_201) — asserts id starts with `col_`.
        Independent.
      None of the 4 sub-cases reads back the OTHER sub-cases' writes. So the
      Promise.all is concurrency-safe in this specific scenario by accident,
      not by design.
    risk_when_it_bites: |
      The next scenario (say s002 — GET /v1/collections/:id) will need to read
      back its own POST. If a future maintainer writes a Promise.all'd
      "POST then GET" round-trip and SIMULTANEOUSLY another sub-case POSTs a
      different collection, the Map is shared — no isolation. The cuid2 ID is
      unique so reads still work, but counters / list endpoints / "last
      created" semantics will leak across sub-cases AND across runs in the
      same process (e.g., the runner.test.ts file boots runDogfood() twice
      back-to-back in `beforeEach` — each call calls createApp() but reuses
      the same Map; the second test sees the first test's collections).
    recommended_action: |
      Two minimally-invasive options (defer to wiring/architecture reviewers
      for the canonical fix):

      (a) Move the default to a per-app factory in createApp():
          ```ts
          export function createApp(opts: CreateAppOptions = {}): OpenAPIHono {
            const app = new OpenAPIHono();
            const collectionsRepo = opts.collectionsRepo
              ?? createInMemoryCollectionsRepository();
            registerHealthzRoute(app);
            registerCollectionsRoutes(app, collectionsRepo);
            return app;
          }
          ```
          This restores the DIP shape (composition root at createApp) AND
          guarantees per-server isolation — every dogfood-run boot starts
          with an empty Map.

      (b) Document explicitly in handlers/collections.ts AND in the
          dogfood-run scenario authoring guide that "scenarios SHALL NOT
          assume an empty store across sub-cases" — but this is fragile
          and pushes the burden onto scenario authors.

      Option (a) is the SOLID-aligned fix and matches the comment block in
      collections-store.ts:1-10 that explicitly anticipates a
      `CollectionsRepository` interface for R4.1.x-postgres.

  - id: F-dom-2
    severity: HIGH
    file: packages/api/dogfood/runner.ts
    line: 117
    plan_ref: "EC absorption — runner orchestration must be observable AND restart-safe"
    domain_anchor: "rules/cycle-implement.md § Wiring triad + Unbreakable Rule 8 (Error Handling — Falhe Alto)"
    summary: |
      `server.close()` on the early-exit path (address-resolution failure at
      line 116-128) is fire-and-forget. The Promise it returns is NOT awaited.
      The `_emitVerdict()` runs and the function returns BEFORE the close
      completes. Practically: the verdict is correct, but the port may still
      be in TIME_WAIT for ~30-120s — re-invocation in tight loops can hit
      port exhaustion. Bigger concern: an unhandled close-error rejection
      would surface only at process-exit, hiding the real reason for failure.
    evidence: |
      packages/api/dogfood/runner.ts:115-128
      ```ts
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();   // ← NOT awaited, no callback, no error handling
        const v: VerdictJson = { ... };
        _emitVerdict(v);
        return v;
      }
      ```
      Contrast line 153-155 in the happy path:
      ```ts
      } finally {
        server.close();   // ← also not awaited — same issue
      }
      ```
      Both paths call `server.close()` without await OR callback. Node's
      `http.Server.close()` returns immediately and asynchronously stops
      accepting new connections; inflight requests drain in the background.
      For dogfood-run's serial loop the drain almost always completes in
      time, BUT:
        - In runner.test.ts, beforeEach/afterEach create+tear down rapidly;
          accumulated unclosed sockets can exhaust the test runner's FD
          pool on long Vitest runs.
        - If a future scenario keeps a long-poll / SSE open, server.close()
          will silently wait forever (Node default is "no force-close until
          all connections end") — runner.ts has NO timeout enforcement here.
    risk_when_it_bites: |
      Symptoms: flaky CI, EADDRINUSE on next dogfood-run invocation,
      unhandled-rejection warnings at process exit, slow Vitest suite.
    recommended_action: |
      Make close awaitable and bounded:
      ```ts
      function closeServer(s: ReturnType<typeof serve>, timeoutMs = 5000): Promise<void> {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            // Force-close on timeout — better than hanging the runner
            (s as any).closeAllConnections?.();
            resolve();
          }, timeoutMs);
          s.close((err) => {
            clearTimeout(timer);
            if (err) reject(err); else resolve();
          });
        });
      }
      ```
      Then `await closeServer(server)` in both the early-exit path AND the
      finally block. Node 18.2+ exposes `server.closeAllConnections()` as
      the documented escape hatch.

  - id: F-dom-3
    severity: MEDIUM
    file: packages/api/dogfood/runner.ts
    line: 90
    plan_ref: "Plan D7 — globby for scenario discovery"
    domain_anchor: "rules/testing.md § 3 — Tests MUST be deterministic"
    summary: |
      `globby('scenarios/s*/scenario.ts', { cwd: runnerDir })` does NOT
      guarantee a stable order across filesystems. The runner does `.sort()`
      afterward — which IS the right defensive measure. Good. BUT: the sort
      is a default JS string sort (lex-ascending), which works for the
      `sNNN-{slug}` convention (s001, s002, ..., s099) BUT breaks at s100
      vs s99 — lex-sort puts s100 before s99. This is exactly the same
      class of bug as the rotten "version sort" mistake.
    evidence: |
      packages/api/dogfood/runner.ts:90
      ```ts
      const scenarioFiles = (await globby('scenarios/s*/scenario.ts', { cwd: runnerDir })).sort();
      ```
      Plan T3.1 declares "lexicographic order" intent. The implementation
      matches the declared intent. But the underlying naming convention
      (sNNN with 3-digit padding visible in s001-collection-crud) MUST be
      enforced by review, OR the sort upgraded to natural-numeric sort.

      Concurrency angle: scenarios are run SERIALLY in the for-loop (line
      133-152 — confirmed: this is a `for...of`, not Promise.all over
      scenarios, despite the spawn-task hint). So order matters for
      regression-detection determinism (regression.ts compares by `id`,
      not by order — see compareWithBaseline:103-110) — order does NOT
      change the regression verdict, but it DOES change the "first failure
      logged" position which can confuse a human reading the report.
    risk_when_it_bites: |
      Once the scenario catalog grows past s099 (e.g., the plan envisions
      one scenario per slice — easy to hit double digits per quarter), the
      sort order silently becomes "s100, s101, ..., s199, s10, s11, ...,
      s99, s1, s2, ..., s9", breaking the human-readable run.md ordering.
    recommended_action: |
      Either:
      (a) Document the sNNN-with-padded-N convention in the scenario
          authoring guide AND in a comment on line 90, plus an early
          assert in the runner that scenarioFiles all match
          /^scenarios\/s\d{3}-/.
      (b) Use a localeCompare with numeric:true:
          ```ts
          const scenarioFiles = (await globby('scenarios/s*/scenario.ts', { cwd: runnerDir }))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          ```

  - id: F-dom-4
    severity: MEDIUM
    file: packages/api/dogfood/_helpers/evidence.ts
    line: 138
    plan_ref: "ADR D4 — evidence file extends dogfood-golden-rule § 5"
    domain_anchor: "rules/architecture.md § 6 anti-patterns — Leaky abstractions / concurrent writers"
    summary: |
      `timestampDir(slice)` resolution is per-second (`HHMMSS`). Two
      runs of the SAME slice within the same wall-clock second produce
      IDENTICAL directory names → `mkdir({recursive: true})` is idempotent
      (no throw) but the second `writeFile` overwrites the first.
      Evidence loss is silent. The dogfood JUDGE then sees only the last
      one, which may report 'fail' even though the same-second prior run
      reported 'pass' (or vice versa).
    evidence: |
      packages/api/dogfood/_helpers/evidence.ts:57-66
      ```ts
      export function timestampDir(slice: string, now: Date = new Date()): string {
        ...
        return `${yyyy}-${mm}-${dd}-${hh}${mi}${ss}-${slice}`;  // ← second-grained
      }
      ```
      and evidence.ts:138-148:
      ```ts
      const dir = resolve(root, ..., dirName);
      await mkdir(dir, { recursive: true });           // ← idempotent, no collision detection
      ...
      await writeFile(runJsonPath, ...);               // ← silently overwrites
      await writeFile(runMdPath, ...);                 // ← silently overwrites
      ```
      Probability is low in production (humans rarely re-invoke within 1s),
      but in CI matrix runs OR rapid Vitest suite execution (runner.test.ts
      calls `runDogfood()` 5+ times in a single `describe` block, often
      within the same second), collisions are realistic.

      Related: regression.ts:findBaselineDir reads the most-recent dir by
      lex-sort. If two runs collapse into one dir, baseline detection sees
      ONE entry where it should see TWO — the in-between run is invisible
      to regression history.
    recommended_action: |
      Append a high-resolution suffix:
      ```ts
      const ms = pad(now.getUTCMilliseconds());     // 3 digits
      return `${yyyy}-${mm}-${dd}-${hh}${mi}${ss}${ms}-${slice}`;
      ```
      OR a short random tail (e.g., 4 hex chars from `crypto.randomBytes(2)`):
      ```ts
      const nonce = randomBytes(2).toString('hex');
      return `${yyyy}-${mm}-${dd}-${hh}${mi}${ss}-${nonce}-${slice}`;
      ```
      Frontmatter `date:` field (line 70: `dirName.slice(0, 10)`) stays
      YYYY-MM-DD as required by dogfood-golden-rule § 5 — the nonce sits
      AFTER the date and before the slice, untouched by the slice. The
      regression.ts lex-sort still works (timestamp prefix dominates).

  - id: F-dom-5
    severity: MEDIUM
    file: packages/api/dogfood/runner.ts
    line: 191
    plan_ref: "T3.1 — auto-run block respects WARN-only invariant (golden rule § 4)"
    domain_anchor: "Unbreakable Rule 8 — Error Handling: 'NUNCA engula exceções'"
    summary: |
      The auto-run `runDogfood().catch(...).finally(() => process.exit(0))`
      has a subtle hazard: if the `.catch()` handler itself throws (e.g.,
      `_emitVerdict` triggers a write to a closed stdout), the resulting
      rejection has NO handler. Node will print "Unhandled promise
      rejection" AND THEN run `.finally(process.exit(0))` — the runner
      exits 0 anyway (WARN-only invariant honored) BUT the unhandled-
      rejection log line pollutes the validation report consumer (`df_invoke.py`
      regex extraction). Worse: in Node 22+ with `--unhandled-rejections=strict`,
      the unhandled rejection fires BEFORE the finally — process exits
      non-zero, df_invoke sees `returncode != 0`, classifies as "runner
      crashed" → None → SKIP. Evidence is lost; the user sees no
      explanation.
    evidence: |
      packages/api/dogfood/runner.ts:189-207
      ```ts
      const isDirectInvocation = fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '');
      if (isDirectInvocation) {
        runDogfood()
          .catch((err: unknown) => {
            _emitVerdict({           // ← if console.log throws (rare but possible
              verdict: 'DOGFOOD_BLOCKED',  //   on EPIPE), this rejection is unhandled
              ...
              reason: `runner crashed: ${err instanceof Error ? err.message : String(err)}`,
            });
          })
          .finally(() => {
            process.exit(0);
          });
      }
      ```
      Also: `process.on('SIGTERM'|'SIGINT')` is NOT registered. A timeout-kill
      from df_invoke.py (timeout_s=600) sends SIGTERM. The runner currently
      has no handler — server.close() never fires, port leaks, no verdict
      emitted. df_invoke sees no marker → returns None → SKIP. Loss of
      signal, but at least graceful (per WARN-only invariant).
    recommended_action: |
      (a) Wrap _emitVerdict in the catch with its own try/catch:
          ```ts
          .catch((err) => {
            try { _emitVerdict({ verdict: 'DOGFOOD_BLOCKED', ... }); }
            catch { /* stdout closed — nothing we can do */ }
          })
          ```
      (b) Optionally add SIGTERM/SIGINT handlers that close the server and
          emit a BLOCKED verdict before exiting 0:
          ```ts
          for (const sig of ['SIGTERM', 'SIGINT'] as const) {
            process.on(sig, () => {
              _emitVerdict({ verdict: 'DOGFOOD_BLOCKED', ...,
                             reason: `received ${sig}` });
              process.exit(0);
            });
          }
          ```
          Defer (b) to a follow-up — current df_invoke timeout path is rare
          and the WARN-only invariant means current behavior is acceptable.

  - id: F-dom-6
    severity: LOW
    file: packages/api/dogfood/_helpers/regression.ts
    line: 65-75
    plan_ref: "EC-3 — regression same-slice only via SLICE_SLUG"
    domain_anchor: "rules/testing.md § 3 — Tests MUST be deterministic"
    summary: |
      `findBaselineDir` reads entries lazily via `readdir` then sequentially
      awaits `_readSliceFromFrontmatter` for EACH directory until a match.
      This is O(N) in the number of historical evidence dirs — acceptable
      today (~1-10 dirs), but: there's NO concurrency-control of who else
      may be WRITING to that same directory tree concurrently. If a second
      dogfood-run (e.g., from a parallel test session) is mkdir'ing a new
      evidence dir at the exact moment findBaselineDir is reading, the
      readdir may or may not include the in-flight dir (filesystem-
      dependent). The new dir may contain a partial run.md (frontmatter
      not yet flushed) — `_readSliceFromFrontmatter` then returns null
      and skips it. Worst case: baseline detection picks an older
      generation, regression comparison surfaces phantom regressions.
    evidence: |
      packages/api/dogfood/_helpers/regression.ts:54-75
      ```ts
      let entries: string[];
      try { entries = await readdir(evidenceRoot); } catch { return null; }
      const sorted = entries.filter(...).sort().reverse();
      for (const dirName of sorted) {
        const runMdPath = resolve(evidenceRoot, dirName, 'run.md');
        const baselineSlice = await _readSliceFromFrontmatter(runMdPath);  // ← may race
        if (baselineSlice === slice) return dirName;
      }
      ```
      The spawn task notes "no concurrent writer expected during read" —
      true for the canonical pipeline (df_invoke is called serially from
      run_validation.py). The defect surfaces only if a human runs
      `pnpm dogfood-run` in one terminal while df_invoke fires in another.
    risk_when_it_bites: |
      Operator-visible only: phantom "regression vs older baseline" in a
      verdict that should have compared against the just-completed sibling
      run. WARN-only → no blocking, but confusing for the operator.
    recommended_action: |
      Defer. Document in the SKILL.md that "parallel /dogfood-run
      invocations on the same machine are NOT supported in v1; the
      regression baseline race is acceptable given the WARN-only
      invariant." Re-evaluate if Phase 2 (R2.1+) needs parallel scenario
      execution. For v1, leave as-is — fixing this properly would require
      file-locking (flock) or a global mutex, both of which exceed the
      slice mínimo's scope.

  - id: F-dom-7
    severity: LOW
    file: packages/api/dogfood/runner.ts
    line: 109-113
    plan_ref: "ADR D3 — port 0 kernel-assigned"
    domain_anchor: "rules/testing.md § 3 — determinism"
    summary: |
      `serve()` Promise wrapper resolves on the listening callback —
      correct pattern. Port 0 IS race-free across parallel runner instances
      (kernel picks unused). No issue here. Listing as INFO/LOW to confirm
      the audit looked at it.
    evidence: |
      packages/api/dogfood/runner.ts:109-113
      ```ts
      const server = await new Promise<ReturnType<typeof serve>>((resolveServer) => {
        const s = serve({ fetch: app.fetch, port: 0 }, () => {
          resolveServer(s);
        });
      });
      ```
      Correct: the callback fires AFTER the socket is bound (Hono's
      @hono/node-server delegates to Node's http.Server.listen() which
      invokes the callback after the 'listening' event). The promise
      resolves with the server instance for cleanup. No race.
    recommended_action: None. Pattern is correct.

  - id: F-dom-8
    severity: INFO
    file: packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts
    line: 105-110
    plan_ref: "Spawn-task concern #1 (verdict)"
    domain_anchor: "Concurrency safety analysis"
    summary: |
      Verdict on the Promise.all over 4 sub-cases: SAFE TODAY by
      construction. Each sub-case POSTs and reads ONLY its own response —
      no sub-case queries OTHER sub-cases' writes. The shared in-memory
      Map (F-dom-1) accepts concurrent writes safely (Map.set is
      synchronous in JS event loop — no torn writes). The cuid2 generator
      is global-state-free → no id collisions. The interleaving the spawn
      task feared ("one POST's id returned to another sub-case") cannot
      happen because each Response object is bound to its own request
      lifecycle.

      Reinforces F-dom-1 recommendation: change is forward-looking, not
      a bug fix.
    evidence: |
      Cross-referenced collections-store.ts (Map.set is sync) +
      @paralleldrive/cuid2 (no shared mutable state in id generator) +
      scenario.ts (each sub-case awaits its own res.json() before
      returning). No interleaving hazard with current sub-cases.
    recommended_action: None for current state. Apply F-dom-1 before
      writing s002+ scenarios that POST-then-GET round-trip.

severity_counts:
  HIGH: 2
  MEDIUM: 3
  LOW: 2
  INFO: 1
  total: 8

summary: |
  Concurrency review for dogfood-run-skill: 2 HIGH (shared-state singleton
  in handlers/collections.ts that the slice doesn't fix but quietly relies
  on; unawaited server.close() in two paths), 3 MEDIUM (lex-sort scenario
  ordering vulnerable past s099; second-grained timestamp dir name silently
  overwrites; auto-run catch handler swallows secondary throws), 2 LOW
  (regression read-while-write race; documented as v1 limitation), 1 INFO
  (Promise.all over s001 sub-cases is safe TODAY by accident, not by
  design — re-evaluate when s002+ scenarios share state).

  No findings fabricated — every finding cites a real file:line and was
  verified by reading the surrounding code. No external blueprint or
  patterns-skill was available for concurrency; analysis falls back to
  direct code review against architecture.md + testing.md + Unbreakable
  Rule 8 (error handling).
