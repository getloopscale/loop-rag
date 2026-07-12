import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// ROADMAP-v6 M3 (T0.1) — shape guards for the real eval corpus + gold cases.
const datasetPath = fileURLToPath(new URL('./graphrag-v6-real.json', import.meta.url));
const corpusPath = fileURLToPath(new URL('./graphrag-v6-real-corpus.json', import.meta.url));
const readmePath = fileURLToPath(new URL('./graphrag-v6-real-README.md', import.meta.url));

interface Case {
  id: string;
  question: string;
  gold_chunk_ids: string[];
  stratum?: string;
}
const dataset = JSON.parse(readFileSync(datasetPath, 'utf8')) as { k: number; cases: Case[] };
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { documents: { id: string; text: string }[] };

describe('graphrag-v6-real dataset (ROADMAP-v6 M3 T0.1)', () => {
  it('test_real_corpus_has_global_sensemaking_gold', () => {
    const gs = dataset.cases.filter((c) => c.stratum === 'global_sensemaking');
    expect(gs.length).toBeGreaterThanOrEqual(1);
    for (const c of dataset.cases) expect(c.gold_chunk_ids.length).toBeGreaterThan(0);
    // Every gold id resolves to a real corpus document (no dangling gold).
    const docIds = new Set(corpus.documents.map((d) => d.id));
    for (const c of dataset.cases) for (const g of c.gold_chunk_ids) expect(docIds.has(g)).toBe(true);
  });

  it('test_real_corpus_is_entity_rich', () => {
    // A capitalized multi-char token appearing in >= 2 distinct documents = a recurring
    // entity (a proxy for community-formability the degenerate v5 corpus lacked).
    const docCountByToken = new Map<string, Set<string>>();
    for (const doc of corpus.documents) {
      const tokens = new Set(doc.text.match(/\b[A-Z][a-zA-Z]{2,}\b/g) ?? []);
      for (const t of tokens) {
        if (!docCountByToken.has(t)) docCountByToken.set(t, new Set());
        docCountByToken.get(t)!.add(doc.id);
      }
    }
    const recurring = [...docCountByToken.values()].filter((docs) => docs.size >= 2);
    expect(recurring.length).toBeGreaterThanOrEqual(1);
  });

  it('test_readme_documents_provenance', () => {
    const readme = readFileSync(readmePath, 'utf8');
    expect(readme.toLowerCase()).toContain('license');
    expect(readme.toLowerCase()).toContain('provenance');
    expect(readme.length).toBeGreaterThan(500);
  });
});
