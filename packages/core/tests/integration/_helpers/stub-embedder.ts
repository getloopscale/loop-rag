/**
 * Backward-compat re-export of the R0.3 helper. The actual implementation
 * moved to `src/embedders/stub-embedder.ts` in R1.3 T2.1 to promote it to
 * the public surface (`looprag-core/embedders`). Existing R0.3 consumers
 * (factories.ts + retrieval.test.ts) keep working without import changes.
 */

export { stubEmbed, STUB_DIM } from '../../../src/domain/embedders/stub-embedder.js';
