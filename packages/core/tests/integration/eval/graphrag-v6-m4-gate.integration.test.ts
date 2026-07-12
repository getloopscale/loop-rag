/**
 * ROADMAP-v6 M4 — THE REOPENED LIVE GATE. Reopens the v5 M2 NO-GO
 * (`.claude/knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt`, whose documented reopen trigger was
 * exactly "an LLM-based extractor OR an entity-rich corpus") with BOTH fixes at once: the M0–M2 **LLM
 * extractor** over the **real M3 corpus**.
 *
 * Mirrors the v5 M2 live gate driver (`graphrag-global-gate.integration.test.ts`) EXACTLY, swapping only
 * two inputs (Rule 9 — the gate mechanism `runGlobalGate` + `computeGateVerdict` is shipped, not
 * reinvented): the extractor (`createHeuristicExtractor` → `createLlmGraphExtractor`) and the corpus +
 * dataset (synthetic stage-1 → the real M3 `graphrag-v6-real-corpus.json` / `graphrag-v6-real.json`).
 *
 * Gated on LOOPKNOWLEDGE_PG_URI AND OPENAI_API_KEY — a stub embedder makes cosine meaningless, so a live run is
 * the ONLY honest gate (the v5 M2 discipline, ADR-M4-2). NO-GO is a valid, documented completion
 * (ADR-M4-3): the gate's job is to PRODUCE an evidence-backed verdict, not force a GO.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import { computeGateVerdict } from '../../../src/domain/eval/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import {
  createGlobalRetriever,
  createGraphRetriever,
  createHybridRetriever,
} from '../../../src/domain/retrievers/index.js';
import { runGlobalGate } from '../../../eval/run-graphrag-global-gate.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const AUDIT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md',
);
const CORPUS_PATH = fileURLToPath(
  new URL('../../../eval/datasets/graphrag-v6-real-corpus.json', import.meta.url),
);
const DATASET_PATH = fileURLToPath(
  new URL('../../../eval/datasets/graphrag-v6-real.json', import.meta.url),
);
const hasOpenAI = (process.env['OPENAI_API_KEY'] ?? '') !== '';
// ADR-M4-4: gleaning is the configurable quality knob; the local ~120s/call throttle bounds the run.
// Default 0 (single-pass, a valid M0→M2 LLM extraction) so the 8-doc run lands under the throttle; an
// operator can raise it via LOOPKNOWLEDGE_GRAPH_EXTRACTION_GLEANINGS. The audit records the value used.
const MAX_GLEANINGS = Number.parseInt(process.env['LOOPKNOWLEDGE_GRAPH_EXTRACTION_GLEANINGS'] ?? '0', 10);
const PROVIDER = (process.env['LOOPKNOWLEDGE_LLM_PROVIDER'] ?? 'openai').toLowerCase();

interface CorpusDoc {
  readonly id: string;
  readonly text: string;
}

function loadRealCorpus(): readonly CorpusDoc[] {
  return (JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as { documents: CorpusDoc[] }).documents;
}

/** The M3 dataset carries an extra `corpus` key; the EvalDataset structural type reads only `k`/`cases`. */
function loadV6RealDataset(): EvalDataset {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as EvalDataset;
}

async function seedExtractDetectReport(pool: Pool): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  // ADR-M4-1/M4-2: the M0–M2 LLM extractor over REAL OpenAI — the exact swap that reopens the v5 M2 NO-GO.
  const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
  const extractor = createLlmGraphExtractor({
    llmProvider,
    maxGleanings: Number.isInteger(MAX_GLEANINGS) && MAX_GLEANINGS >= 0 ? MAX_GLEANINGS : 0,
  });
  const embedder = createOpenAIEmbedder();

  const corpus = loadRealCorpus();
  // Phase A — extract (LLM, real OpenAI) + detect communities (deterministic Louvain over the whole graph)
  // for EVERY doc first. communitiesStage does DELETE+INSERT (replaceCommunities), so a per-doc report pass
  // would generate reports that the NEXT doc's community-replace deletes — pure wasted LLM cost. Detect once
  // per doc is cheap (no LLM); reports run ONCE at the end over the FINAL community set.
  for (const doc of corpus) {
    await pool.query(
      `INSERT INTO documents (id, collection_id, workspace_id, status, current_step, name, source_type, source_uri, size_bytes, chunk_count, metadata, errors) VALUES ($1,$2,'default','ready','done',$3,'raw','inline://x',0,1,'{}',ARRAY[]::text[]) ON CONFLICT (id) DO NOTHING`,
      [doc.id, collectionId, `${doc.id}.txt`],
    );
    const chunk = makeChunkRow(doc.id, collectionId, 0, doc.text);
    await pool.query(
      `INSERT INTO chunks (id, document_id, workspace_id, collection_id, index, text, metadata, token_count) VALUES ($1,$2,'default',$3,0,$4,$5,$6)`,
      [chunk.id, doc.id, collectionId, doc.text, JSON.stringify(chunk.metadata), chunk.token_count],
    );
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
  }
  // Phase B — M1 reports (real OpenAI + real embeddings) ONCE over the FINAL communities (any doc_id resolves
  // the same collection scope; communityReportsStage processes the whole scope, not just that doc).
  await communityReportsStage(
    { communityStore, llmProvider, embedder, pool },
    { doc_id: corpus[0]!.id, collection_id: collectionId },
  );
}

describeIntegration('GraphRAG v6 M4 gate (strategy:global, LLM extractor + real corpus) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'reopens the v5 M2 gate with the LLM extractor over the real corpus and writes the GO/NO-GO verdict',
    async () => {
      const pool = await getPool();
      await seedExtractDetectReport(pool);

      const embedder = createOpenAIEmbedder();
      const report = await runGlobalGate(
        {
          global: createGlobalRetriever({ pool, embedder }),
          // rerank is not implemented in this codebase (vector throws on rerank=true), so the
          // hybrid comparison runs without a reranker — documented in the audit (v5 M2 caveat).
          hybridRerank: createHybridRetriever({ pool, embedder }),
          graphBounded: createGraphRetriever({ pool }),
        },
        loadV6RealDataset(),
      );

      const verdict = computeGateVerdict(report, '2026-07-12');
      const gs = (name: string): number =>
        report.configs[name]?.by_stratum?.['global_sensemaking']?.recall_at_k ?? Number.NaN;
      // Honesty completeness (M4 review caveat): record errored/evaluated per config so a future reader
      // can distinguish a genuine miss (mean([0,0,0])=0) from a crashed baseline (mean([])=0) directly
      // from the artifact — without needing the cross-config-consistency inference.
      const health = (name: string): string => {
        const c = report.configs[name];
        return c === undefined ? 'missing' : `evaluated=${c.evaluated}, errored=${c.errored}, cases=${c.cases}`;
      };
      mkdirSync(dirname(AUDIT_PATH), { recursive: true });
      writeFileSync(
        AUDIT_PATH,
        `# ROADMAP-v6 M4 gate — reopened with the LLM extractor over the real corpus\n\n` +
          `**Verdict:** ${verdict.verdict}\n` +
          `**Date:** 2026-07-12\n` +
          `**Extractor config (reproducibility):** provider=${PROVIDER}, extractor=llm (createLlmGraphExtractor), maxGleanings=${MAX_GLEANINGS}\n` +
          `**Corpus:** graphrag-v6-real-corpus.json (${loadRealCorpus().length} docs); dataset: graphrag-v6-real.json\n\n` +
          `## global_sensemaking recall_at_k per config\n` +
          `- global:        ${gs('global').toFixed(4)}   (${health('global')})\n` +
          `- hybrid_rerank: ${gs('hybrid_rerank').toFixed(4)}   (${health('hybrid_rerank')})\n` +
          `- graph_bounded: ${gs('graph_bounded').toFixed(4)}   (${health('graph_bounded')})\n\n` +
          `> A baseline recall of 0.00 with errored=0 is a GENUINE structural miss (chunk/entity-level\n` +
          `> retrieval cannot surface corpus-level community reports), NOT a crash — the honesty distinction\n` +
          `> the M4 review flagged. errored>0 would instead mean a crashed config (an invalid comparison).\n\n` +
          // The shared computeGateVerdict (reused per Rule 9) hardcodes a v5-M2 title in its report body;
          // relabel that one line so the M4 audit is not mislabelled while keeping the shipped fn unforked.
          `${verdict.report.replace(/^# GraphRAG v5 M2 gate .*$/m, '## Gate verdict detail (shared computeGateVerdict — reused from v5 M2)')}\n\n` +
          `## Notes\n` +
          `- 'hybrid_rerank' config ran WITHOUT a reranker (rerank not implemented in this codebase).\n` +
          `- strategy:'global' is opt-in + fail-closes to vector; on NO-GO the code is retained, flag off (default).\n` +
          `- Reopens the v5 M2 NO-GO (graphrag-v5-m2-gate-2026-07-12.txt) — that NO-GO's reopen trigger was an LLM extractor OR an entity-rich corpus; M4 applies both.\n` +
          (verdict.verdict === 'NO-GO'
            ? `\n## WHY (NO-GO diagnosis)\n` +
              `The LLM extractor + real corpus did not make strategy:'global' strictly beat the best baseline on\n` +
              `global_sensemaking recall. Candidate causes (for M5 / a v7 reopen): (1) extraction quality — too few\n` +
              `communities / thin reports (raise maxGleanings, inspect graph_communities count); (2) retrieval — the\n` +
              `community-report embeddings do not cosine-match the global queries (inspect the global retriever's\n` +
              `top-k); (3) corpus — 8 docs may be too small for a decisive community signal. Next reopen trigger:\n` +
              `re-run with higher gleaning + more docs, OR inspect per-query global-retrieval hits.\n`
            : `\n## GO — strategy:'global' strictly beat the best baseline on global_sensemaking. Proceed to M5\n` +
              `(prove GQSR 0→>0 on the real corpus + document the default-posture recommendation).\n`),
        'utf8',
      );

      // ADR-M4-3: the gate PRODUCES a verdict, it does not force a GO. Assert a valid verdict was computed
      // + recorded (GO or NO-GO are both valid completions), all 3 configs ran, and the audit landed.
      expect(['GO', 'NO-GO']).toContain(verdict.verdict);
      expect(report.configs['global']).toBeDefined();
      expect(report.configs['hybrid_rerank']).toBeDefined();
      expect(report.configs['graph_bounded']).toBeDefined();
      expect(readFileSync(AUDIT_PATH, 'utf8')).toContain(verdict.verdict);
    },
    // ADR-M4-4: the local real-OpenAI throttle is ~4 min/doc-extraction; 8 docs + a final report pass
    // needs a generous ceiling. 60 min is the "generous timeout" the Drawbacks #2 mitigation calls for.
    3_600_000,
  );
});
