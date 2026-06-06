# SEPA — Iteration 9 (resumed) / Task T2.6 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — plan T2.6 unambiguous; closes Phase 2)
**Verdict:** PROCEED

## Locked decisions before RED
1. **API:** `setupGracefulDrain({drainables, timeoutMs, logger, processRef?}): void`
   - `drainables: Array<() => Promise<void>>` — awaited in declared order
   - `timeoutMs: number` — non-zero exit if drain doesn't complete in time
   - `logger: {info: fn, error: fn}` — Pino-shaped (T4.1 caller injects real logger)
   - `processRef?: NodeJS.Process` — default `process`; test seam
2. **Behavior:**
   - `processRef.once('SIGTERM', drain)` + `processRef.once('SIGINT', drain)`
   - `drain()` is async; on entry sets a guard so re-entry from 2nd signal is no-op
   - Timeout: `setTimeout(() => { logger.error(...); processRef.exit(1) }, timeoutMs)`
   - Success path: clearTimeout + `processRef.exit(0)` after all drainables resolve
   - Failure path: drainable throws → `logger.error({err}, ...)` + `processRef.exit(1)`
3. **Tests** (5 verbatim per plan):
   - Use fake processRef with `once` spy + `exit` spy + manual signal trigger
   - vi.useFakeTimers for timeout test (advance past timeoutMs)
   - Order test: drainables = [recordOrder('a'), recordOrder('b')] — assert order ['a', 'b']
4. **JSDoc:** cite ADR D2 v1.2 swap, Rule 9 exception (c), Unbreakable rationale for drain order (boss BEFORE pool — but that ordering is caller's responsibility; this helper is generic).
5. **LoC budget:** ≤60 (plan target ~35; cap 60).
