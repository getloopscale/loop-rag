import {
  createRecursiveCharacterChunker,
  createTiktokenTokenizer,
} from 'looprag/chunkers';
import { DEFAULT_EMBEDDING_DIM } from 'looprag/contract/_shared';
/**
 * Composition root helper — wires real lib stage closures (R1.1 loader +
 * R1.2 chunker + R1.3 embedder + R1.4 storage) into a single
 * `ExecuteStageFn` consumed by `createIngestJobHandler` (worker.ts T3.1).
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1 T4.1 + Q3:
 *   - Default loader: createTxtLoader (TXT/plain content via POST /raw)
 *   - Default chunker: createRecursiveCharacterChunker (R1.2 tier-1)
 *   - Default embedder: createOpenAIEmbedder if OPENAI_API_KEY present;
 *     createStubEmbedder otherwise (deterministic CI / dev path)
 *   - Token-bucket per-(provider,model) singleton — 1 RPM tick per
 *     OpenAI HTTP call (Q3)
 *
 * Operators with custom needs (PDF/MD/HTML loaders, custom chunker
 * tuning, alternative embedders) override `loadModules` in
 * `BootWorkerDeps` to supply their own executor.
 */
import type { Embedder } from 'looprag/embedders';
import { createReplayLoader, createTxtLoader } from 'looprag/loaders';
import {
  parseStage,
  chunkStage,
  embedStage,
  storeStage,
  extractStage,
  wikiLinkStage,
  communitiesStage,
  communityReportsStage,
  type ChunkedDoc,
  type CommunitiesStageDeps,
  type CommunityReportsStageDeps,
  type EmbeddedDoc,
  type ExtractStageDeps,
  type ParsedDoc,
} from 'looprag/pipeline';
import type { Pool } from 'pg';

import { selectEmbedder } from './server/providers/embedder-selection.js';
import type { DrainLogger } from './server/queue/graceful-drain.js';
import { createTokenBucket, type TokenBucket } from './server/shared/token-bucket.js';
import type { ExecuteStageFn, PipelineCtx } from './worker-types.js';

export interface BuildDefaultStageExecutorDeps {
  readonly pool: Pool;
  readonly env: NodeJS.ProcessEnv;
  readonly logger: DrainLogger;
  /**
   * ROADMAP-v8 M4 — an optional SHARED token bucket. The worker now builds a per-job stage executor
   * (fresh extraction usage sink per job); the embedding-rate token bucket MUST stay shared across
   * those per-job executors, else N jobs get N independent full-burst buckets (rate ceiling × N).
   * When absent (dogfood / tests), each executor builds its own default bucket (back-compat).
   */
  readonly tokenBucket?: TokenBucket;
  /**
   * r4-api-dogfood-live-foundation: optional explicit embedder (DIP seam). When
   * provided, used instead of `selectEmbedder({env})` — lets the dogfood runner
   * inject a metering embedder so ingest + query token usage flow through one
   * meter. When absent (production worker), falls back to `selectEmbedder` so the
   * `OPENAI_API_KEY`-based rule is unchanged (back-compat).
   */
  readonly embedder?: Embedder;
  /**
   * M22 (#99, D2) — cheap graph extraction (M19), flag-gated + best-effort. When
   * `graphExtraction` is true AND both `extractor` + `graphStore` are present, the
   * 'storing' stage extracts entities/edges into the graph store AFTER chunks commit,
   * so `strategy:'graph'` has data. A failure NEVER aborts ingest (the graph is a
   * derived index). Off by default → ingest byte-identical.
   */
  readonly extractor?: ExtractStageDeps['extractor'];
  /** ROADMAP-v6 M0: true when `extractor` is the LLM extractor — gates the
   * `graph_extraction_llm_*` runtime metric. Purely observational. */
  readonly graphExtractionLlm?: boolean;
  /** ROADMAP-v6 M1: the extraction cache key + fail-closed ceiling + usage ref
   * (all present only on the LLM path — the stage caches + meters when they are). */
  readonly extractionCacheKey?: ExtractStageDeps['cacheKey'];
  readonly extractionTokenCap?: ExtractStageDeps['tokenCap'];
  readonly extractionLastUsage?: ExtractStageDeps['lastUsage'];
  readonly graphStore?: ExtractStageDeps['graphStore'];
  readonly graphExtraction?: boolean;
  /**
   * ROADMAP-v5.md M0 — community detection (Louvain over the entity graph), flag-gated
   * + best-effort. When `graphCommunities` is true AND `communityStore` is present, the
   * 'storing' stage clusters the (workspace, collection) graph into `graph_communities`
   * AFTER extraction, so M1/M2 (global-sensemaking) have community structure. A failure
   * NEVER aborts ingest (communities are a derived index). Off by default. Requires graph
   * extraction to be on (there is nothing to cluster otherwise).
   */
  readonly communityStore?: CommunitiesStageDeps['communityStore'];
  readonly graphCommunities?: boolean;
  readonly communitySeed?: string;
  /**
   * ROADMAP-v5.md M1 — metered LLM community-report generation, flag-gated + best-effort.
   * When `graphCommunityReports` is true AND `llmProvider` + `embedder` are present, the
   * 'storing' stage generates (or sha-reuses) a report + embedding per community AFTER
   * detection. First ingest-path LLM caller (relaxes the worker-never-LLM convention). A
   * failure NEVER aborts ingest. `reportsTokenCap` halts generation fail-closed.
   */
  readonly llmProvider?: CommunityReportsStageDeps['llmProvider'];
  readonly reportEmbedder?: CommunityReportsStageDeps['embedder'];
  readonly graphCommunityReports?: boolean;
  readonly reportsTokenCap?: number;
}

// Token-bucket singleton — shared across all jobs for the worker
// process. Defaults match OpenAI text-embedding-3-small tier-1 (3000 RPM).
// Operators override via env (LOOPKNOWLEDGE_EMBED_RPM, LOOPKNOWLEDGE_EMBED_BURST).
//
// F-inf-4 absorbed (review HIGH): a typo like LOOPKNOWLEDGE_EMBED_RPM=abc
// previously produced NaN silently → token-bucket math breaks (no
// rate limiting, OpenAI 429 storm). We now fail-fast at boot with a
// precise error so operators fix the env before the worker accepts
// jobs, per Unbreakable Rule 8 § Falhe Alto, Falhe Cedo, Falhe Claro.
function parsePositiveEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  defaultValue: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return defaultValue;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `[worker] invalid ${key}='${raw}': must be a finite positive number ` +
        `(parsed: ${parsed}). Default is ${defaultValue}.`,
    );
  }
  return parsed;
}

// ROADMAP-v8 M4 — exported so the worker can build ONE shared bucket at boot and inject it into
// every per-job stage executor (keeping the embedding-rate ceiling shared, not multiplied per job).
export function defaultBucket(env: NodeJS.ProcessEnv): TokenBucket {
  const ratePerMinute = parsePositiveEnv(env, 'LOOPKNOWLEDGE_EMBED_RPM', 3000);
  const burst = parsePositiveEnv(env, 'LOOPKNOWLEDGE_EMBED_BURST', 100);
  return createTokenBucket({ ratePerMinute, burst });
}

export function buildDefaultStageExecutor(
  deps: BuildDefaultStageExecutorDeps,
): ExecuteStageFn {
  // ROADMAP-v8 M4 — reuse the injected SHARED bucket when the worker passes one (so per-job
  // executors share one embedding-rate ceiling); otherwise build the default (dogfood/tests).
  const tokenBucket = deps.tokenBucket ?? defaultBucket(deps.env);
  const loader = createTxtLoader();
  // ROADMAP-v2 M3 — replays structured chunks persisted at upload for hi-res
  // (office/pdf) docs, preserving per-chunk content_type (table/image).
  const replayLoader = createReplayLoader();
  const tokenizer = createTiktokenTokenizer();
  const chunker = createRecursiveCharacterChunker({ tokenizer });

  // Embedder selection delegated to shared helper (R4.1.4 /review F-xval-2
  // absorption — selectEmbedder honors the same `OPENAI_API_KEY`-based rule
  // used by `createApp`, guaranteeing ingest + query use the SAME embedder
  // so schema R0.2 unique idx `(chunk_id, provider, model)` semantics hold.
  const embedder = deps.embedder ?? selectEmbedder({ env: deps.env });
  const embedKey = `${embedder.provider}:${embedder.model}`;
  deps.logger.info(
    { provider: embedder.provider, model: embedder.model, embedKey },
    `[worker] embedder wired (${embedder.provider})`,
  );

  // The closure routes by stage name; threads PipelineCtx between calls.
  // EC-5 absorbed: unknown stage name throws loud.
  return async (stage, doc, ctx, opts) => {
    switch (stage) {
      case 'parsing': {
        // parsing aggregates parseStage + chunkStage; checkpoint after
        // produces a ChunkedDoc envelope in ctx.chunked.
        //
        // Content resolution (F#2, code review 2026-06-13): the api handler
        // (POST/PUT /v1/documents/url) pre-fetches URL content through the
        // SSRF-guarded fetcher and persists it as metadata.raw_content — the
        // worker NEVER fetches URLs itself. So the default executor processes
        // ANY doc that carries raw_content, regardless of source_type. A
        // non-raw doc WITHOUT pre-fetched raw_content remains unsupported
        // (an in-worker URL loader is backlog
        // r4-api-documents-source-type-url-loader); we throw loud for it.
        const rawContent = doc.metadata['raw_content'];
        if (typeof rawContent !== 'string') {
          if (doc.source_type !== 'raw') {
            throw new Error(
              `[worker] parsing: source_type='${doc.source_type}' requires pre-fetched ` +
                `metadata.raw_content (the handler fetches URL content before enqueue). ` +
                `Backlog: r4-api-documents-source-type-url-loader.`,
            );
          }
          throw new Error(
            `[worker] parsing: doc.metadata.raw_content is missing or non-string for doc=${doc.id}`,
          );
        }
        const sourceUri = doc.source_uri ?? `inline://${doc.id}`;
        // ROADMAP-v2 M3 — a hi-res upload (office/pdf) persisted its structured
        // chunks in metadata.loaded_chunks; replay them so per-chunk content_type
        // (table/image) survives instead of re-parsing the flattened raw_content
        // as plain text. Non-hi-res docs (raw/url/text/image/audio/video) fall
        // back to the TXT loader over raw_content (unchanged).
        const loadedChunks = doc.metadata['loaded_chunks'];
        const useReplay = typeof loadedChunks === 'string' && loadedChunks !== '';
        // F-dom-pipe-4 absorbed (review HIGH): createTxtLoader() returns
        // Loader<Buffer> per R1.1; passing a string worked via JS
        // coincidence (Buffer.toString existing on String prototype as
        // String.toString) but violated the type contract. Buffer.from
        // makes the call site honest at the type level.
        const parsed: ParsedDoc = await parseStage(
          { loader: useReplay ? replayLoader : loader },
          {
            source: Buffer.from(useReplay ? loadedChunks : rawContent, 'utf8'),
            sourceUri,
          },
        );
        const chunked: ChunkedDoc = await chunkStage({ chunker }, parsed);
        // F-dom-pipe-NEW-1 absorbed (re-review HIGH): defense-in-depth
        // zero-fragment guard. The handler validates empty body.content
        // at the boundary (handlers/documents.ts), but the chunker
        // contract per packages/rag/src/pipeline/stages/chunk-stage.ts:9-11
        // says: "zero chunks is an error" semantics live in the
        // orchestrator. This worker IS the orchestrator for the api
        // path, so we throw loud here too — preventing the silent
        // fake-ready failure mode (status='ready' with 0 chunks/0
        // embeddings) that plan Risk 7 exists to eliminate. The catch
        // block in worker.ts transitions to 'failed' honestly.
        if (chunked.fragments.length === 0) {
          throw new Error(
            `[worker] parsing produced zero fragments for doc=${doc.id} ` +
              `(input may be empty or whitespace-only); refusing to ` +
              `transition to 'ready' with no content`,
          );
        }
        return {
          outputRef: `parsed:${doc.id}:${chunked.fragments.length}`,
          ctx: { ...ctx, parsed, chunked },
        };
      }
      case 'embedding': {
        if (ctx.chunked === undefined) {
          throw new Error(
            `[worker] embedding stage requires ctx.chunked (run parsing first)`,
          );
        }
        const embedded: EmbeddedDoc = await embedStage(
          { embedder, tokenBucket, embedKey },
          ctx.chunked as ChunkedDoc,
          opts,
        );
        // F-dom-pipe-NEW-2 absorbed (re-review MEDIUM): EMBEDDINGS_DIM
        // parity guard. Mirrors ingest.ts orchestrator behavior. If a
        // future embedder swap produces wrong-dim vectors, fail fast
        // here instead of leaking to pgvector's CHECK constraint (late,
        // expensive: storeStage already opened a transaction).
        if (embedded.vectors.length > 0 && embedded.vectors[0]?.length !== DEFAULT_EMBEDDING_DIM) {
          throw new Error(
            `[worker] embedder produced unexpected vector dim ` +
              `${embedded.vectors[0]?.length ?? 'undefined'} for doc=${doc.id}; ` +
              `expected ${DEFAULT_EMBEDDING_DIM} (pgvector schema R0.2)`,
          );
        }
        return {
          outputRef: `embedded:${doc.id}:${embedded.vectors.length}`,
          ctx: { ...ctx, embedded },
        };
      }
      case 'storing': {
        if (ctx.embedded === undefined) {
          throw new Error(
            `[worker] storing stage requires ctx.embedded (run embedding first)`,
          );
        }
        // ROADMAP-v2 M0 — thread the document's modality (persisted at upload
        // from the file MIME, e.g. `image`) so the worker tags chunks. Absent ⇒
        // insert defaults to 'text' (raw / url / text uploads).
        const docContentType = doc.metadata['content_type'];
        // M24 — thread the page's OKF type/tags (persisted at wiki-create) onto chunk
        // metadata so retrieval is filterable by okf type/tags. Absent ⇒ omitted.
        const okfMeta = doc.metadata['okf'];
        const okfObj =
          okfMeta !== null && typeof okfMeta === 'object' ? (okfMeta as Record<string, unknown>) : undefined;
        const okfType = typeof okfObj?.['type'] === 'string' ? (okfObj['type'] as string) : undefined;
        const okfTagsRaw = okfObj?.['tags'];
        const okfTags = Array.isArray(okfTagsRaw)
          ? okfTagsRaw.filter((t): t is string => typeof t === 'string')
          : undefined;
        const stored = await storeStage(
          { pool: deps.pool },
          ctx.embedded as EmbeddedDoc,
          {
            doc_id: doc.id,
            collection_id: doc.collection_id,
            ...(typeof docContentType === 'string' && docContentType !== ''
              ? { content_type: docContentType }
              : {}),
            ...(okfType !== undefined ? { okf_type: okfType } : {}),
            ...(okfTags !== undefined && okfTags.length > 0 ? { okf_tags: okfTags } : {}),
          },
        );

        // Open Wiki / OKF (2026) — deterministic wiki LINK-graph feed. ALWAYS-ON for
        // wiki pages (NOT gated on graphExtraction): parses the page's wikilinks into
        // `wiki_page` nodes + `wiki_link` edges in the SAME graph store, complementary
        // to the LLM entity-graph. Zero LLM, best-effort — a failure NEVER aborts ingest
        // (the chunks are committed; the graph is a derived index). Sidesteps #121.
        if (stored.aborted !== true && doc.source_type === 'wiki' && deps.graphStore !== undefined) {
          try {
            const wikiRes = await wikiLinkStage(
              { pool: deps.pool, graphStore: deps.graphStore },
              { doc_id: doc.id },
            );
            deps.logger.info(
              { docId: doc.id, wiki_graph_nodes: wikiRes.node_count, wiki_graph_edges: wikiRes.edge_count },
              '[wiki-link] fed graph',
            );
          } catch (err) {
            deps.logger.error({ docId: doc.id, err }, '[wiki-link] feed failed (non-fatal)');
          }
        }

        // M22 (#99, D2) — cheap graph extraction AFTER store (needs persisted chunk ids),
        // flag-gated + best-effort. A failure NEVER aborts ingest: the chunks are committed;
        // the graph is a derived index. Mirrors pipeline/ingest.ts:133.
        if (
          stored.aborted !== true &&
          deps.graphExtraction === true &&
          deps.extractor !== undefined &&
          deps.graphStore !== undefined
        ) {
          try {
            const extractResult = await extractStage(
              {
                extractor: deps.extractor,
                graphStore: deps.graphStore,
                pool: deps.pool,
                ...(deps.extractionCacheKey !== undefined ? { cacheKey: deps.extractionCacheKey } : {}),
                ...(deps.extractionTokenCap !== undefined ? { tokenCap: deps.extractionTokenCap } : {}),
                ...(deps.extractionLastUsage !== undefined ? { lastUsage: deps.extractionLastUsage } : {}),
              },
              { doc_id: doc.id, collection_id: doc.collection_id },
            );
            // ROADMAP-v6 M0/M1 — when the LLM extractor is active, emit its counts +
            // cache/token metrics (wiring pillar c). Off/heuristic path is unaffected.
            if (deps.graphExtractionLlm === true) {
              deps.logger.info(
                {
                  docId: doc.id,
                  graph_extraction_llm_entities: extractResult.entity_count,
                  graph_extraction_llm_edges: extractResult.edge_count,
                  graph_extraction_llm_generated: extractResult.generated ?? 0,
                  graph_extraction_llm_reused: extractResult.reused ?? 0,
                  // ROADMAP-v8 M4 (review XV-1): the sha-cache hit-rate as a production-observable
                  // runtime metric (null when 0 chunks) — closes DoD-3 "reported" at runtime.
                  graph_extraction_llm_cache_hit_rate: extractResult.cache_hit_rate ?? null,
                  graph_extraction_llm_tokens: extractResult.tokensUsed ?? 0,
                  graph_extraction_llm_halted: extractResult.halted ?? false,
                },
                '[graph-extract-llm] extracted',
              );
            }
            // ROADMAP-v5.md M0 — cluster the graph into communities AFTER extraction,
            // flag-gated + best-effort. Emits `graph_communities_detected` (wiring pillar c).
            if (deps.graphCommunities === true && deps.communityStore !== undefined) {
              const { community_count } = await communitiesStage(
                {
                  communityStore: deps.communityStore,
                  pool: deps.pool,
                  ...(deps.communitySeed !== undefined ? { seed: deps.communitySeed } : {}),
                },
                { doc_id: doc.id, collection_id: doc.collection_id },
              );
              deps.logger.info(
                { docId: doc.id, graph_communities_detected: community_count },
                '[graph-communities] detected',
              );
              // ROADMAP-v5.md M1 — generate (or sha-reuse) a metered report + embedding
              // per community AFTER detection. Best-effort; a failure never aborts ingest.
              if (
                deps.graphCommunityReports === true &&
                deps.communityStore !== undefined &&
                deps.llmProvider !== undefined &&
                deps.reportEmbedder !== undefined
              ) {
                const rep = await communityReportsStage(
                  {
                    communityStore: deps.communityStore,
                    llmProvider: deps.llmProvider,
                    embedder: deps.reportEmbedder,
                    pool: deps.pool,
                    ...(deps.reportsTokenCap !== undefined ? { tokenCap: deps.reportsTokenCap } : {}),
                  },
                  { doc_id: doc.id, collection_id: doc.collection_id },
                );
                deps.logger.info(
                  {
                    docId: doc.id,
                    graph_community_reports_generated: rep.generated,
                    graph_community_reports_reused: rep.reused,
                    graph_community_reports_tokens: rep.tokensUsed,
                    graph_community_reports_halted: rep.halted,
                  },
                  '[graph-community-reports] generated',
                );
              }
            }
          } catch (err) {
            deps.logger.error({ err, docId: doc.id }, '[graph-extract] failed; chunks stored, graph skipped');
          }
        }
        const nextCtx: PipelineCtx = {
          ...ctx,
          stored,
          ...(stored.aborted === true ? { aborted: true } : {}),
        };
        return {
          outputRef: stored.aborted === true ? `aborted:${doc.id}` : `stored:${doc.id}:${stored.chunk_count}`,
          ctx: nextCtx,
        };
      }
      case 'pending': {
        // 'pending' is the initial status, not an executable stage.
        // STAGES iteration starts from nextStage('pending') = 'parsing',
        // so this branch is unreachable in practice; included for
        // exhaustiveness and to satisfy EC-5 absorbed shape.
        throw new Error(`[worker] unexpected stage='pending' in executeStage`);
      }
      default: {
        // EC-5 absorbed: fail-fast on unknown stage name.
        const exhaustive: never = stage;
        throw new Error(`[worker] executeStage: unknown stage ${String(exhaustive)}`);
      }
    }
  };
}
