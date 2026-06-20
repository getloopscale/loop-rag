# Edge Case Review — r4-api-openapi-public

Date: 2026-06-20
Tasks analyzed: 7 (T0.1, T1.1, T2.1, T2.2, T3.1, T4.1, T5.1, T6.1)
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

This is a spec-registration slice (Pattern A, register-only). Risks live at the OpenAPI-registry boundary, not at runtime data boundaries (handlers are untouched — D1).

## SHOULD TEST

### EC-1: a reused `@usetheo/rag/contract/*` Zod schema fails zod-to-openapi conversion
- **Affected task:** T3.1, T4.1 (reuse contract schemas as response schema)
- **Scenario:** zod-to-openapi (`@asteasolutions/zod-to-openapi`) throws on some constructs (e.g. certain `z.record`, lazy/recursive, refinements without `.openapi()`); a throwing schema makes `GET /v1/openapi.json` 500.
- **Suggested test:** the existing `openapi.contract.test.ts` "returns valid OpenAPI 3.1 JSON" (200) already catches a conversion throw globally; KEEP it running after every phase. If a contract schema throws, fall back to inline `z.object().passthrough()` (D1 says fidelity is cosmetic). Add an explicit assertion that `res.status === 200` remains after all registrations.

### EC-2: `{param}` path-form typo → route registered under a wrong/duplicate path
- **Affected task:** T1.1–T5.1
- **Suggested test:** the P6 `it.each` over the exact 36 `{param}` paths is the catch; ensure it uses the `{param}` form (not `:param`) and asserts `spec.paths[path][method]` is defined (method-level, not just path-level) so a wrong method is caught too.

## DOCUMENT

### EC-3: spec documents a route whose live handler path differs (drift)
- **Accepted risk:** Pattern A registers the route def independently of the live `app.get(':param')`. A future path rename in the handler without updating the createRoute would drift. Acceptable now (both are added together this slice); a future lint could cross-check. The existing runtime contract tests catch a broken live path.

### EC-4: security tag omitted on a new route
- **Accepted risk:** the all-routes `it.each` asserts presence; a representative security assertion (D2) covers the tag. Full per-route security iteration is possible but not required for v1 — documented.

## Summary

| Task | Edges | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------|----------|-------------|----------|
| T3.1/T4.1 | 1 | 0 | 1 | 0 |
| T1.1–T5.1 | 1 | 0 | 1 | 1 |
| T6.1 | 1 | 0 | 0 | 1 |

**Verdict:** PLAN OK (EC-1/EC-2 reinforce existing P6 + openapi tests; EC-3/EC-4 documented).
