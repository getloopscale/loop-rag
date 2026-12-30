/**
 * OpenAI transcription provider (ROADMAP-v2 M1, ADR D2/D5/D6).
 *
 * Mirrors `createOpenAIEmbedder`: a factory returning the `TranscriptionProvider`
 * interface, eager credential validation at construct, an injectable `client`
 * (test seam). Uses the installed `openai ^6.41.0` SDK's native retry
 * (`new OpenAI({ maxRetries })`) — the posture v9-M3 later adopted repo-wide for
 * every metered AI adapter (ADR D5). NOT guarded by the circuit breaker: v9-M3
 * scoped itself to the four `executeWithBackoff` call sites, and this one already
 * carries an explicit per-attempt `timeout`. Converts the loader's
 * `Buffer` to an `Uploadable` via `toFile` (ADR D6). The default model is
 * `gpt-transcribe`, which gives the text without times. OpenAI shuts down the ones that
 * give times, `whisper-1` among them, on 2027-02-26 (#410).
 */

import { OptionalDependencyMissingError, loadOptionalModule } from '../_internal/load-optional-module.js';

import { TranscriptionError } from './types.js';
import type {
  TranscriptionOptions,
  TranscriptionProvider,
  TranscriptionResult,
  TranscriptSegment,
} from './types.js';

/** Minimal structural type of the SDK surface we use — lets tests inject a mock
 * without depending on the full `OpenAI` class. */
export interface TranscriptionClientLike {
  audio: {
    transcriptions: {
      // `signal` is a RequestOptions field (2nd arg), NOT a body param — passing it
      // in the body would serialize it as a form field and never wire cancellation.
      create(
        body: Record<string, unknown>,
        options?: { signal?: AbortSignal },
      ): Promise<unknown>;
    };
  };
}

export interface OpenAITranscriptionOptions {
  /** Injected client (test seam). When omitted, a real `OpenAI` client is built. */
  client?: TranscriptionClientLike;
  /** API key. Defaults to `process.env.OPENAI_API_KEY`. */
  apiKey?: string;
  /** Model id. Defaults to `LOOPRAG_TRANSCRIPTION_MODEL` or `gpt-transcribe`. */
  model?: string;
  /** SDK client retry count (native exponential backoff). Default 2. */
  maxRetries?: number;
  /** Per-request timeout in ms (SECURITY: bounds a hung upstream — the SDK
   * default is 10 min × retries). Defaults to `LOOPRAG_TRANSCRIPTION_TIMEOUT_MS`
   * or 120_000. */
  timeoutMs?: number;
  /** Filename hint for `toFile` (extension helps the API pick the codec).
   * Threaded from the upload MIME so a wav/m4a/flac upload is not sent as mp3 (ADR D6). */
  filename?: string;
  /** Injection seam for the dynamic `openai` import. Internal — exists so the
   * absent-peer path is testable without uninstalling the package. */
  moduleImporter?: (specifier: string) => Promise<unknown>;
  /** MIME type hint passed to `toFile({ type })` (ADR D6). */
  mimeType?: string;
}

/** Only whisper-1 has verbose_json. The others return the text alone. */
function supportsSegments(model: string): boolean {
  return model === 'whisper-1';
}

export function createOpenAITranscriptionProvider(
  opts: OpenAITranscriptionOptions = {},
): TranscriptionProvider {
  const model = opts.model ?? process.env['LOOPRAG_TRANSCRIPTION_MODEL'] ?? 'gpt-transcribe';
  const apiKey = opts.apiKey ?? process.env['OPENAI_API_KEY'] ?? '';

  // Eager validation (ADR D4 / Rule 8): no key AND no injected client → fail at construct.
  if (opts.client === undefined && apiKey.length === 0) {
    throw new TranscriptionError(
      'OpenAI transcription: OPENAI_API_KEY is not set (and no client injected)',
      null,
      { model },
    );
  }

  // The real SDK client's `create` has strict typed params; we call it through the
  // narrow structural port (uniform with the injected test mock). The double
  // assertion is the single documented bridge between the concrete SDK and the seam.
  const timeoutMs =
    opts.timeoutMs ?? (Number(process.env['LOOPRAG_TRANSCRIPTION_TIMEOUT_MS'] ?? '') || 120_000);
  // Lazy module (ADR D4). BOTH values this provider needs — the `OpenAI` constructor
  // and `toFile` — come from the same module object, so one ensureModule() serves both
  // and a transcribe() call imports exactly once per provider instance.
  interface OpenAIModule {
    default: new (o: Record<string, unknown>) => unknown;
    toFile: (data: Buffer, name: string, opts?: { type: string }) => Promise<unknown>;
  }
  let loaded: OpenAIModule | undefined;
  const ensureModule = async (): Promise<OpenAIModule> => {
    loaded ??= await loadOptionalModule<OpenAIModule>(
      'openai',
      'OpenAI transcription provider',
      opts.moduleImporter,
    );
    return loaded;
  };
  let client = opts.client;
  const ensureClient = async (): Promise<TranscriptionClientLike> => {
    if (client !== undefined) return client;
    const mod = await ensureModule();
    client = new mod.default({
      apiKey,
      maxRetries: opts.maxRetries ?? 2,
      timeout: timeoutMs,
    }) as TranscriptionClientLike;
    return client;
  };
  const filename = opts.filename ?? 'audio.mp3';
  const mimeType = opts.mimeType;
  const responseFormat = supportsSegments(model) ? 'verbose_json' : 'json';

  return {
    provider: 'openai' as const,
    model,
    async transcribe(audio: Buffer, tOpts?: TranscriptionOptions): Promise<TranscriptionResult> {
      if (!Buffer.isBuffer(audio) || audio.length === 0) {
        throw new TranscriptionError('OpenAI transcription: empty or non-buffer audio input', null, {
          length: Buffer.isBuffer(audio) ? audio.length : 'not-a-buffer',
        });
      }
      let raw: unknown;
      try {
        const { toFile } = await ensureModule();
        const openai = await ensureClient();
        const file = await toFile(audio, filename, mimeType !== undefined ? { type: mimeType } : undefined);
        const body: Record<string, unknown> = {
          file,
          model,
          response_format: responseFormat,
        };
        if (tOpts?.language !== undefined) {
          if (model === 'gpt-transcribe') body['languages'] = [tOpts.language];
          else body['language'] = tOpts.language;
        }
        // `signal` goes in RequestOptions (2nd arg), matching the SDK + the embedder
        // idiom (openai-embedder.ts) — so mid-flight cancellation actually aborts.
        raw = await openai.audio.transcriptions.create(
          body,
          tOpts?.signal !== undefined ? { signal: tOpts.signal } : undefined,
        );
      } catch (err) {
        // AbortError propagates as-is (not wrapped) so callers can distinguish cancellation.
        if (err instanceof Error && err.name === 'AbortError') throw err;
        // Same reasoning for a missing optional peer: it is a SETUP fault, not a
        // transcription failure (rules/error-handling.md § 2 — never mask the class).
        if (err instanceof OptionalDependencyMissingError) throw err;
        throw new TranscriptionError(
          `OpenAI transcription failed (model=${model})`,
          err,
          { model },
        );
      }
      return mapResponse(raw, model);
    },
  };
}

/** Map the SDK response (json → {text}; verbose_json → {text, segments}) to our result. */
function mapResponse(raw: unknown, model: string): TranscriptionResult {
  if (raw === null || typeof raw !== 'object') {
    throw new TranscriptionError('OpenAI transcription: unexpected response shape', null, {
      model,
      received: typeof raw,
    });
  }
  const obj = raw as Record<string, unknown>;
  const text = typeof obj['text'] === 'string' ? obj['text'] : '';
  const rawSegments = obj['segments'];
  if (!Array.isArray(rawSegments)) return { text };
  const segments: TranscriptSegment[] = [];
  for (const s of rawSegments) {
    if (s !== null && typeof s === 'object') {
      const seg = s as Record<string, unknown>;
      if (
        typeof seg['start'] === 'number' &&
        typeof seg['end'] === 'number' &&
        typeof seg['text'] === 'string'
      ) {
        segments.push({ start: seg['start'], end: seg['end'], text: seg['text'] });
      }
    }
  }
  return segments.length > 0 ? { text, segments } : { text };
}
