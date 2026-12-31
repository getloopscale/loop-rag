import { DEFAULT_EMBEDDING_DIM } from 'looprag-contract/_shared';
import {
  createRecursiveCharacterChunker,
  createTiktokenTokenizer,
} from 'looprag-core/chunkers';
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
import type { Embedder } from 'looprag-core/embedders';
import { createReplayLoader, createTxtLoader } from 'looprag-core/loaders';
import {
  parseStage,
  chunkStage,
  embedStage,
  storeStage,
  embeddedText,
  sectionInCopy,
  isFolderMarker,
  type ChunkedDoc,
  type EmbeddedDoc,
  type ParsedDoc,
} from 'looprag-core/pipeline';
import { withTimeout, type BreakerRegistry } from 'looprag-core/resilience';
import type { Pool } from 'pg';

import { NoTextError } from './server/ingest/ingest-failure.js';
import type { IngestStage } from './server/ingest/ingest-state-machine.js';
import { selectEmbedder } from './server/providers/embedder-selection.js';
import type { DrainLogger } from './server/queue/graceful-drain.js';
import { createSharedTokenBucket } from './server/shared/shared-token-bucket.js';
import { createTokenBucket, type TokenBucket } from './server/shared/token-bucket.js';
import { HAS_SAME_TEXT_SQL } from './server/store/same-text.js';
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
   * v9-M3 T3.1 (ADR D2/D3) — circuit-breaker registry for the ingest embedder.
   *
   * Injected from the worker's composition root (`worker.ts`), never resolved here:
   * `architecture.md § 2` names the service-locator/global-singleton pattern as the
   * anti-pattern this avoids. Absent → the embedder is unguarded, which keeps the
   * dogfood runner and every existing test working with no breaker at all.
   *
   * The registry is deliberately BUILT ONCE per worker process and shared across
   * per-job stage executors, for the same reason the token bucket above is: a
   * per-job registry would give each job its own circuit, so no circuit would ever
   * accumulate enough failures to open — a breaker in name only.
   */
  readonly breakers?: BreakerRegistry;
}

// Token-bucket singleton — shared across all jobs for the worker
// process. Defaults match OpenAI text-embedding-3-small tier-1 (3000 RPM).
// Operators override via env (LOOPRAG_EMBED_RPM, LOOPRAG_EMBED_BURST).
//
// F-inf-4 absorbed (review HIGH): a typo like LOOPRAG_EMBED_RPM=abc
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

/**
 * Absolute ceiling for ONE ingest embedding stage (v9-M3 review F-conc-3).
 *
 * Before this the ingest path had no bound at all on a caller parked behind a hung
 * probe. `cockatiel` parks every caller beyond the single half-open probe on
 * `state.decision.promise` (`dist/CircuitBreakerPolicy.js:194`) and that await is NOT
 * signal-aware — the abort is re-checked only AFTER the decision resolves. So handing
 * the stage an `AbortSignal` is not a ceiling; only abandoning the await is. `/v1/answers`
 * has had that race since T0.2; the worker had nothing, and its effective bound was the
 * OpenAI SDK's own 600 s default multiplied by that SDK's retries.
 *
 * DELIBERATELY GENEROUS, for the same reason T0.2's answer deadline is (plan Q4): a
 * ceiling that bites normal traffic causes the outage it exists to prevent. A real
 * embeddings batch settles in seconds; five minutes is a strict improvement over "none"
 * without pretending to be a calibrated number — no ingest latency distribution has been
 * measured yet, and claiming otherwise would be a Rule 3 violation. Override with
 * `LOOPRAG_INGEST_EMBED_DEADLINE_MS` so a wrong value is a config change, not a redeploy.
 */
const DEFAULT_INGEST_EMBED_DEADLINE_MS = 300_000; // 5 min

/**
 * The ingest embedding stage hit its ceiling, or the job was cancelled while it ran.
 *
 * Carries WHICH cause fired so the log line is specific rather than generic
 * (`error-handling.md § 2-3`), mirroring `RequestAbortedError` on the HTTP path.
 */
export class IngestStageDeadlineError extends Error {
  override readonly name = 'IngestStageDeadlineError';

  constructor(
    readonly stage: IngestStage,
    readonly reason: 'deadline_exceeded' | 'job_cancelled',
    readonly deadlineMs: number,
  ) {
    super(
      `[worker] ${stage} stage ended by ${reason} after a ${deadlineMs}ms deadline; the ` +
        'upstream call was abandoned. Tune with LOOPRAG_INGEST_EMBED_DEADLINE_MS.',
    );
  }
}

/**
 * A promise that REJECTS as soon as `signal` aborts and otherwise never settles.
 *
 * Raced against the stage — not merely passed to it — because a deadline that only
 * cancels cooperatively is not a ceiling when the callee cannot observe the signal.
 */
function rejectOnAbort(signal: AbortSignal, makeError: () => Error): { expired: Promise<never>; clear: () => void } {
  let fail!: (err: unknown) => void;
  const expired = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // The losing branch of the race is never awaited; without this a completed stage
  // surfaces an unhandled rejection.
  expired.catch(() => undefined);
  const onAbort = (): void => fail(makeError());
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return { expired, clear: (): void => signal.removeEventListener('abort', onAbort) };
}

// ROADMAP-v8 M4 — exported so the worker can build ONE shared bucket at boot and inject it into
// every per-job stage executor (keeping the embedding-rate ceiling shared, not multiplied per job).
// With a pool the ceiling is shared by every worker too (#330).
export function defaultBucket(env: NodeJS.ProcessEnv, pool?: Pick<Pool, 'query'>): TokenBucket {
  const ratePerMinute = parsePositiveEnv(env, 'LOOPRAG_EMBED_RPM', 3000);
  const burst = parsePositiveEnv(env, 'LOOPRAG_EMBED_BURST', 100);
  return pool === undefined
    ? createTokenBucket({ ratePerMinute, burst })
    : createSharedTokenBucket({ pool, ratePerMinute, burst });
}

/**
 * The vectors that passages with these texts already have, by what the same model read. They come from the
 * document and from one that is ready with the same text (#546).
 */
async function findStoredVectors(
  pool: Pick<Pool, 'query'>,
  document: { readonly id: string; readonly name: string },
  { provider, model }: Pick<Embedder, 'provider' | 'model'>,
  texts: readonly string[],
): Promise<Map<string, number[]>> {
  const { rows } = await pool.query<{ text: string; section_title: string | null; vector: string; name: string }>(
    `SELECT DISTINCT ON (own, c.text, c.section_title) c.document_id = $1 AS own, c.text, c.section_title, v.vector::text AS vector, s.name
       FROM (SELECT id, name FROM documents WHERE id = $1 UNION ALL
             (SELECT o.id, o.name FROM documents d JOIN documents o ON ${HAS_SAME_TEXT_SQL}
               WHERE d.id = $1 AND o.status = 'ready' ORDER BY o.created_at, o.id LIMIT 1)) s
       JOIN chunks c ON c.document_id = s.id
       JOIN passage_vectors v ON v.workspace_id = c.workspace_id AND v.chunk_id = c.id AND v.provider = $2 AND v.model = $3
      WHERE c.text = ANY ($4::text[])
      ORDER BY own`,
    [document.id, provider, model, texts],
  );
  // The own ones come last, so they stay. A copy keeps the vector that was made with the name of the other one.
  return new Map(
    rows.map((row) => [embeddedText(row.text, sectionInCopy(row.section_title, row.name, document.name)), JSON.parse(row.vector) as number[]]),
  );
}

/** Where the pages start. The upload wrote it, so a value of another shape only means no pages. */
function pagesOf(starts: unknown): { pages?: readonly (readonly [number, number | null])[] } {
  return Array.isArray(starts) && starts.every((start) => Array.isArray(start) && typeof start[0] === 'number')
    ? { pages: starts as [number, number | null][] }
    : {};
}

export function buildDefaultStageExecutor(
  deps: BuildDefaultStageExecutorDeps,
): ExecuteStageFn {
  // ROADMAP-v8 M4 — reuse the injected SHARED bucket when the worker passes one (so per-job
  // executors share one embedding-rate ceiling); otherwise build the default (dogfood/tests).
  const tokenBucket = deps.tokenBucket ?? defaultBucket(deps.env);
  // Validated at BUILD time, not per job: a typo in the env var must stop the worker at
  // boot with a message naming the variable, never mid-ingest (`parsePositiveEnv`).
  const embedDeadlineMs = parsePositiveEnv(
    deps.env,
    'LOOPRAG_INGEST_EMBED_DEADLINE_MS',
    DEFAULT_INGEST_EMBED_DEADLINE_MS,
  );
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
  const embedder =
    deps.embedder ??
    selectEmbedder({
      env: deps.env,
      ...(deps.breakers !== undefined ? { breakers: deps.breakers } : {}),
    });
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
        // The marker of an empty folder becomes `ready` with no passages, so no search finds it (#381).
        const marker = doc.source_type === 'wiki' && isFolderMarker(doc.name);
        const chunked: ChunkedDoc = marker
          ? { fragments: [], sourceUri: parsed.sourceUri }
          : await chunkStage({ chunker }, parsed, doc.name, {
              text: rawContent,
              version: doc.version,
              ...pagesOf(doc.metadata['page_starts']),
            });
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
        if (chunked.fragments.length === 0 && !marker) {
          throw new NoTextError(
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
        if ((ctx.chunked as ChunkedDoc).fragments.length === 0) {
          const embedded: EmbeddedDoc = {
            fragments: [],
            vectors: [],
            provider: embedder.provider,
            model: embedder.model,
          };
          return { outputRef: `embedded:${doc.id}:0`, ctx: { ...ctx, embedded } };
        }
        // v9-M3 review F-conc-3 — the ONE stage that makes a metered external call is
        // the ONE stage that can park behind a half-open probe, so it is the one that
        // gets the ceiling. The merged signal goes DOWN (so a cooperative callee, e.g.
        // the OpenAI SDK, actually cancels its HTTP request rather than being abandoned
        // while still running) and the deadline is ALSO raced, because a callee stuck
        // inside `cockatiel`'s parked await never reads the signal at all.
        const { signal, clear: clearMerged } = withTimeout(opts?.signal, embedDeadlineMs);
        const callerSignal = opts?.signal;
        const deadline = rejectOnAbort(
          signal,
          () =>
            new IngestStageDeadlineError(
              'embedding',
              callerSignal?.aborted === true ? 'job_cancelled' : 'deadline_exceeded',
              embedDeadlineMs,
            ),
        );
        let embedded: EmbeddedDoc;
        try {
          embedded = await Promise.race([
            embedStage(
              {
                embedder,
                tokenBucket,
                embedKey,
                storedVectors: (texts) => findStoredVectors(deps.pool, doc, embedder, texts),
              },
              ctx.chunked as ChunkedDoc,
              { signal },
            ),
            deadline.expired,
          ]);
        } catch (err) {
          // Wiring-triad pillar (c) for the ceiling. NOT the duplicate-log anti-pattern
          // (`error-handling.md § 5`): the worker's own catch logs only a FAILED-TRANSITION
          // error and then re-throws the stage error to pg-boss, so nothing else in the
          // process ever names WHY the stage ended. Without this line an operator sees a
          // document in `failed` and no way to tell a hung provider from a bad payload.
          if (err instanceof IngestStageDeadlineError) {
            deps.logger.error(
              { doc_id: doc.id, stage: 'embedding', reason: err.reason, deadline_ms: err.deadlineMs },
              'ingest_stage_deadline',
            );
          }
          throw err;
        } finally {
          // Timer + listener hygiene on EVERY path: a pending timer per in-flight job
          // keeps the event loop alive and retains the closure until it fires.
          clearMerged();
          deadline.clear();
        }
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
        const okfType = typeof okfObj?.['type'] === 'string' ? (okfObj['type']) : undefined;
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
            version: doc.version,
            ...(typeof docContentType === 'string' && docContentType !== ''
              ? { content_type: docContentType }
              : {}),
            ...(okfType !== undefined ? { okf_type: okfType } : {}),
            ...(okfTags !== undefined && okfTags.length > 0 ? { okf_tags: okfTags } : {}),
          },
        );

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
