# SEPA — Iteration 4 (resumed) / Task T2.1 / Phase PRE-RED

**MODE:** TIGHT
**Verdict:** PROCEED to RED with SEPA constraints applied

## Key findings
1. CRITICAL — Lock UTF-8 string encoding (Node default OR explicit `Buffer.from(_, 'utf8')`). JSDoc cite ADR D4. Forbid `'binary'` / `'latin1'` paths.
2. MAJOR — Use NIST FIPS 180-4 published vectors (hardcoded hex, NOT computed inline):
   - `sha256("")` = `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`
   - `sha256("abc")` = `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`
3. MAJOR — Equivalence test: `expect(sha256("abc")).toBe(sha256(Buffer.from("abc", "utf8")))` — explicit `"utf8"` arg; ASCII-only.
4. JSDoc cite `@see ADR D4` in source.
5. CHANGELOG NOT required for T2.1 (internal lib; accumulated entry at T4.2 when consumer-visible idempotency ships).
