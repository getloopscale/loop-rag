/**
 * Replay loader (ROADMAP-v2 M3) — replays a JSON-serialized `LoadedChunk[]`,
 * preserving each chunk's per-chunk modality (`meta.contentType`, `meta.table`).
 *
 * WHY: file uploads run their format loader (office/pdf) at the HTTP boundary,
 * but the async worker re-parses the stored raw text with the plain TXT loader —
 * which would FLATTEN a heterogeneous document (text + table + image) back to a
 * single `text` modality. To keep the office/pdf loader's per-chunk `content_type`
 * end-to-end, the upload persists the structured chunks (JSON) and the worker
 * replays them through this loader instead of re-parsing text. The downstream
 * content-type-aware chunker then segments by modality as usual.
 *
 * All chunks are re-stamped with a single `sourceUri` (the chunker requires one
 * source per invocation) and a fresh monotonic `chunkIndex`.
 */

import { LoaderError } from './types.js';
import type { LoadOptions, LoadedChunk, LoadedChunkMeta, Loader } from './types.js';

interface ReplayEntry {
  text?: unknown;
  meta?: Partial<LoadedChunkMeta>;
  /** An uploaded file has them here, and not in `meta`. */
  contentType?: string;
  table?: LoadedChunkMeta['table'];
}

export function createReplayLoader(): Loader<Buffer> {
  return {
    // async generator is the Loader<Buffer> contract (AsyncIterable); replay parses
    // synchronously with no awaited I/O.
    // eslint-disable-next-line @typescript-eslint/require-await
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input.toString('utf8'));
      } catch (err) {
        throw new LoaderError('replay loader: input is not valid JSON', err, {});
      }
      if (!Array.isArray(parsed)) {
        throw new LoaderError('replay loader: expected a JSON array of LoadedChunk', null, {
          received: typeof parsed,
        });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://replay';
      let chunkIndex = 0;
      for (const entry of parsed as ReplayEntry[]) {
        if (typeof entry.text !== 'string') continue; // defensive: skip malformed entries
        const meta = entry.meta ?? {
          ...(entry.contentType === undefined ? {} : { contentType: entry.contentType }),
          ...(entry.table === undefined ? {} : { table: entry.table }),
        };
        yield {
          text: entry.text,
          meta: {
            ...meta,
            sourceUri, // normalize to a single source (chunker invariant)
            chunkIndex: chunkIndex++,
          },
        };
      }
    },
  };
}
