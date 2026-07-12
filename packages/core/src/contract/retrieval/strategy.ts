import { z } from 'zod';

/**
 * Retrieval strategy. the upstream API picks implicitly; LoopScaleRag exposes the choice
 * (PRD §RF-011). M22 (#99): 'graph' selects the bounded entity-graph retriever
 * (M19/M20), dispatched with fail-closed-to-vector when the graph store is empty.
 */
export const RetrievalStrategySchema = z.enum(['vector', 'keyword', 'hybrid', 'graph', 'global']);
export type RetrievalStrategy = z.infer<typeof RetrievalStrategySchema>;
