/**
 * ROADMAP.md M19 T4.1 — evidence guard for the GraphRAG Stage 1 deliverables.
 * Fails first (RED) until T1.1 (migration) and T3.2 (recorded baseline) land, and
 * guards against a Neo4j/AGE/NER dependency creeping into the store (ADR D1/D2).
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = (rel: string): string => fileURLToPath(new URL(`../${rel}`, import.meta.url));

describe('GraphRAG Stage 1 evidence bundle (M19 T4.1)', () => {
  it('graph_store_migration_exists', () => {
    expect(existsSync(root('src/infrastructure/db/migrations/0018_graph_store.sql'))).toBe(true);
  });

  it('recorded_baseline_has_all_three_strata', () => {
    const path = root('eval/baselines/graphrag-stage1-baseline.json');
    expect(existsSync(path)).toBe(true);
    const report = JSON.parse(readFileSync(path, 'utf8')) as {
      configs: Record<string, { by_stratum?: Record<string, { recall_at_k: number }> }>;
    };
    const byStratum = report.configs['vector_live']?.by_stratum ?? {};
    for (const s of ['local_fact', 'global_sensemaking', 'multi_hop']) {
      expect(byStratum[s], `stratum ${s} in baseline`).toBeDefined();
      expect(typeof byStratum[s]!.recall_at_k).toBe('number');
    }
  });

  it('no_neo4j_or_ner_dependency_was_added', () => {
    const pkg = JSON.parse(readFileSync(root('package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const deps = Object.keys(pkg.dependencies ?? {});
    // ADR D1/D2: no Neo4j driver, no Apache AGE client, no heavy NER model dep.
    for (const forbidden of ['neo4j-driver', 'apache-age', 'age-client', 'spacy', 'compromise', 'wink-ner']) {
      expect(deps).not.toContain(forbidden);
    }
  });
});
