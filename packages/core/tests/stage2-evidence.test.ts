/**
 * ROADMAP.md M20 T2.1 — evidence guard for GraphRAG Stage 2. Fails until the graph
 * retriever exists and the gate recorded a GO/NO-GO verdict.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const fromCore = (rel: string): string => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const fromRepo = (rel: string): string => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));

describe('GraphRAG Stage 2 evidence (M20 T2.1)', () => {
  it('graph_retriever_exists_and_is_exported', () => {
    expect(existsSync(fromCore('src/domain/retrievers/graph-retriever.ts'))).toBe(true);
    const barrel = readFileSync(fromCore('src/domain/retrievers/index.ts'), 'utf8');
    expect(barrel).toContain('createGraphRetriever');
  });

  it('gate_record_exists_with_a_verdict_token', () => {
    const path = fromRepo('.claude/knowledge-base/audits/graphrag-stage2-gate-2026-07-10.txt');
    expect(existsSync(path)).toBe(true);
    const record = readFileSync(path, 'utf8');
    expect(/VERDICT:\s*(GO|NO-GO)/.test(record)).toBe(true);
  });
});
