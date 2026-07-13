/**
 * ROADMAP-v7 M7 — reopened default-posture gate (evidence-gated relax). A live gate that RE-MEASURES
 * (same-run, fair embeddings) the AUTO-SELECTED router (M2 policy via createRouterRetriever) vs
 * ALWAYS-VECTOR per stratum on the real corpus, then computes the posture verdict:
 *   RELAX iff router_gs > vector_gs AND no local_fact/multi_hop regression (router >= vector on both);
 *   STAY-opt-in otherwise (the posture ceiling holds; the default is NOT flipped; the audit records the
 *   next reopen trigger).
 * Uses the M4/M6-style seed with REAL chunk embeddings (the M2 fix — the M1 seed skipped embeddings, which
 * is why vector read 0 there). One seed (not two like M6). Honest (Rule 3, ADR-M7-3): a STAY is a valid,
 * evidence-backed outcome — the accumulated M2 evidence (vector gs 0.7167 / mh 1.00 beats router 0.60 / 0.50)
 * predicts STAY; M7 measures it fresh same-run and records the verdict. The gate NEVER flips production.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeId } from '../../../src/contract/_shared/index.js';
import type { Pool } from 'pg';
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createOpenAIEmbedder } from '../../../src/domain/embedders/index.js';
import type { EvalDataset } from '../../../src/domain/eval/index.js';
import { runEvaluation } from '../../../src/domain/eval/index.js';
import { createLlmGraphExtractor } from '../../../src/domain/extraction/index.js';
import { createCommunityStore, createGraphStore } from '../../../src/domain/graph-store/index.js';
import { createOpenAILlmProvider } from '../../../src/domain/llm-providers/index.js';
import { communitiesStage, communityReportsStage, extractStage } from '../../../src/domain/pipeline/index.js';
import { createHeuristicQueryClassifier } from '../../../src/domain/query-classifier/index.js';
import { createGlobalRetriever, createGraphRetriever, createHybridRetriever, createVectorRetriever } from '../../../src/domain/retrievers/index.js';
import { createLiveConfig } from '../../../eval/run-live.js';
import { createRouterRetriever } from '../../../eval/router-retriever.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';
import { makeChunkRow, makeCollectionRow } from '../_helpers/factories.js';

const AUDIT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md',
);
const EVIDENCE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../.claude/knowledge-base/dogfood/evidence/v7-m7-posture-gate-2026-07-12.md',
);
const CORPUS_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real-corpus.json', import.meta.url));
const DATASET_PATH = fileURLToPath(new URL('../../../eval/datasets/graphrag-v6-real.json', import.meta.url));
const hasOpenAI = (process.env['OPENAI_API_KEY'] ?? '') !== '';

interface CorpusDoc {
  readonly id: string;
  readonly text: string;
}
function loadRealCorpus(): readonly CorpusDoc[] {
  return (JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as { documents: CorpusDoc[] }).documents;
}
function loadV6RealDataset(): EvalDataset {
  return JSON.parse(readFileSync(DATASET_PATH, 'utf8')) as EvalDataset;
}

// M4/M6-style seed WITH real chunk embeddings (fair vector/hybrid — the M2 fix).
async function seedRealCorpusWithLlm(pool: Pool, embedder: ReturnType<typeof createOpenAIEmbedder>): Promise<void> {
  const collection = makeCollectionRow();
  const collectionId = collection.id as string;
  await pool.query('INSERT INTO workspaces (id, name) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING', ['default', 'Default']);
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [collection.id, collection.name, collection.description, collection.is_default, collection.context_aware, collection.metadata_schema, collection.pages_hosted_limit_monthly, collection.pages_processed_limit_monthly, collection.pages_hosted_limit_max, collection.pages_processed_limit_max, collection.limit_exceeded_at],
  );
  const graphStore = createGraphStore(pool);
  const communityStore = createCommunityStore(pool);
  const llmProvider = createOpenAILlmProvider({ apiKey: process.env['OPENAI_API_KEY']! });
  const extractor = createLlmGraphExtractor({ llmProvider });
  const corpus = loadRealCorpus();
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
    const vec = await embedder.embed(doc.text);
    await pool.query(
      `INSERT INTO embeddings (id, chunk_id, provider, model, dimensions, vector) VALUES ($1,$2,'openai','text-embedding-3-small',$3,$4::vector)`,
      [makeId('emb'), chunk.id, vec.length, `[${vec.join(',')}]`],
    );
    await extractStage({ extractor, graphStore, pool }, { doc_id: doc.id, collection_id: collectionId });
    await communitiesStage({ communityStore, pool, seed: '42' }, { doc_id: doc.id, collection_id: collectionId });
  }
  await communityReportsStage(
    { communityStore, llmProvider, embedder: createOpenAIEmbedder(), pool },
    { doc_id: corpus[0]!.id, collection_id: collectionId },
  );
}

describeIntegration('GraphRAG v7 M7 posture gate (auto-selected router vs always-vector) — LIVE', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.skipIf(!hasOpenAI)(
    'measures the router vs always-vector per stratum + records the RELAX/STAY posture verdict',
    async () => {
      const pool = await getPool();
      const embedder = createOpenAIEmbedder();
      await seedRealCorpusWithLlm(pool, embedder);
      expect(Number((await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM embeddings')).rows[0]?.n ?? '0')).toBeGreaterThan(0);

      const dataset = loadV6RealDataset();
      const k = dataset.k ?? 5;
      const global = createGlobalRetriever({ pool, embedder });
      const vector = createVectorRetriever({ pool, embedder });
      const router = createRouterRetriever(createHeuristicQueryClassifier(), {
        global,
        vector,
        graph: createGraphRetriever({ pool }),
        hybrid: createHybridRetriever({ pool, embedder }),
      });
      const report = await runEvaluation(
        dataset,
        [createLiveConfig(router, k, 'router'), createLiveConfig(vector, k, 'vector')],
        { matchOn: 'document_id' },
      );

      const strat = (name: string, s: string): number => report.configs[name]?.by_stratum?.[s]?.recall_at_k ?? Number.NaN;
      const routerGs = strat('router', 'global_sensemaking');
      const vectorGs = strat('vector', 'global_sensemaking');
      const routerLf = strat('router', 'local_fact');
      const vectorLf = strat('vector', 'local_fact');
      const routerMh = strat('router', 'multi_hop');
      const vectorMh = strat('vector', 'multi_hop');
      // RELAX only if the router BEATS vector on gs AND does not regress lf/mh (a genuine conjunction —
      // yields RELAX only when auto-selection is a strict win; else STAY, the posture ceiling holds).
      const relaxConditionMet =
        Number.isFinite(routerGs) && Number.isFinite(vectorGs) &&
        routerGs > vectorGs + 1e-9 &&
        routerLf >= vectorLf - 1e-9 &&
        routerMh >= vectorMh - 1e-9;
      const postureVerdict = relaxConditionMet ? 'RELAX' : 'STAY';
      const fmt = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : 'NaN');

      const machineLine = `<!-- machine-readable: router_gs=${fmt(routerGs)} vector_gs=${fmt(vectorGs)} router_lf=${fmt(routerLf)} vector_lf=${fmt(vectorLf)} router_mh=${fmt(routerMh)} vector_mh=${fmt(vectorMh)} relax_condition_met=${relaxConditionMet} posture_verdict=${postureVerdict} -->`;
      const reopenTrigger =
        `Next reopen trigger: a LARGER corpus where community reports beat vector for corpus-level questions, ` +
        `OR a per-collection signal (M6) identifying collections where auto-selected global measurably beats vector. ` +
        `Until then the router stays OPT-IN (fail-closing to vector); the production strategy:'global' default is unchanged.`;

      mkdirSync(dirname(AUDIT_PATH), { recursive: true });
      const body =
        `## Per-stratum recall_at_k (auto-selected router vs always-vector, same run, real embeddings)\n` +
        `| stratum | router (auto-selected) | vector (default) |\n` +
        `|---|---|---|\n` +
        `| global_sensemaking | ${fmt(routerGs)} | ${fmt(vectorGs)} |\n` +
        `| local_fact | ${fmt(routerLf)} | ${fmt(vectorLf)} |\n` +
        `| multi_hop | ${fmt(routerMh)} | ${fmt(vectorMh)} |\n\n` +
        `## Posture verdict: ${postureVerdict}\n` +
        (relaxConditionMet
          ? `- The auto-selected router BEATS always-vector on global_sensemaking (${fmt(routerGs)} > ${fmt(vectorGs)}) ` +
            `with no local_fact/multi_hop regression → the RELAX condition is MET. Surfacing global more is justified ` +
            `UNDER the measured conditions. NOTE: the actual production default flip is a SEPARATE human-gated change ` +
            `(Rule 4 + ROADMAP-v7 out-of-scope #4) — this gate records the verdict; it does NOT auto-flip production.\n`
          : `- The auto-selected router does NOT beat always-vector on global_sensemaking (router ${fmt(routerGs)} vs ` +
            `vector ${fmt(vectorGs)})${routerLf < vectorLf - 1e-9 || routerMh < vectorMh - 1e-9 ? ' AND/OR regresses local_fact/multi_hop' : ''} → ` +
            `the RELAX condition is NOT met. **STAY-opt-in**: the posture ceiling holds. This is a valid, evidence-backed ` +
            `outcome (Rule 3, ADR-M7-3) — on this small entity-rich corpus a strong generalist retriever (vector) already ` +
            `covers the corpus, so relaxing the opt-in would REGRESS quality vs the vector default. The production ` +
            `strategy:'global' default is UNCHANGED.\n` +
            `- ${reopenTrigger}\n`);
      const header =
        `---\n` +
        `scenario: v7-m7-posture-gate\n` +
        `date: 2026-07-12\n` +
        `verdict: ${postureVerdict}\n` +
        `---\n\n` +
        `# ROADMAP-v7 M7 — reopened default-posture gate (auto-selected router vs always-vector)\n\n` +
        `${machineLine}\n\n` +
        `Consumes the router (M2 policy) + recall (M3/M4) + per-collection selection (M6). Same-run fair-embedding ` +
        `comparison (ADR-M7-1) over the real 8-doc corpus (small-N caveat: 3 gs / 2 lf / 2 mh gold cases).\n\n`;
      writeFileSync(AUDIT_PATH, header + body, 'utf8');
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(
        EVIDENCE_PATH,
        `---\n` +
          `scenario: v7-m7-posture-gate\n` +
          `date: 2026-07-12\n` +
          `operator: v7-m7-posture-gate-driver\n` +
          `outcome: ${postureVerdict === 'RELAX' ? 'pass' : 'partial'}\n` +
          `summary: posture verdict ${postureVerdict} — router gs ${fmt(routerGs)} vs vector gs ${fmt(vectorGs)} (lf ${fmt(routerLf)}/${fmt(vectorLf)}, mh ${fmt(routerMh)}/${fmt(vectorMh)}); relax_condition_met=${relaxConditionMet}; production default unchanged\n` +
          `---\n\n` +
          `# ROADMAP-v7 M7 — posture gate evidence\n\n` +
          `${machineLine}\n\n` +
          `See the full audit: \`.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md\`.\n`,
        'utf8',
      );

      expect(Number.isFinite(routerGs)).toBe(true);
      expect(Number.isFinite(vectorGs)).toBe(true);
      expect(Number.isFinite(routerLf)).toBe(true);
      expect(Number.isFinite(vectorLf)).toBe(true);
      expect(Number.isFinite(routerMh)).toBe(true);
      expect(Number.isFinite(vectorMh)).toBe(true);
      const auditWritten = readFileSync(AUDIT_PATH, 'utf8');
      expect(auditWritten).toContain(`posture_verdict=${postureVerdict}`);
      expect(auditWritten).toMatch(/relax_condition_met=(true|false)/);
      if (postureVerdict === 'STAY') expect(auditWritten).toContain('Next reopen trigger');
      const evidenceWritten = readFileSync(EVIDENCE_PATH, 'utf8');
      expect(evidenceWritten).toContain(`router_gs=${fmt(routerGs)}`);
      expect(evidenceWritten).toContain(`vector_gs=${fmt(vectorGs)}`);
    },
    3_600_000,
  );
});
