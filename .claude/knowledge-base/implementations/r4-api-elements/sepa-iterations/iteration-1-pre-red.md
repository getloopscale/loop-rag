# SEPA pre-RED — T0.1 (iteration 1)
VERDICT: PROCEED_WITH_NOTES
- Interface async: extract(input): Promise<Element[]>; dispatcher async; tests await.
- content: string | Uint8Array (wider than Buffer).
- Injected-impls map dispatch (not switch); UnknownElementFormatError fail-loud mirroring LoaderError (override readonly name + context).
- ESM .js imports; Element from ../../contract/element/index.js; reuse as-is.
- Barrel exports interface+types+factory+error. T0.1 = seam only, zero EC guards.
