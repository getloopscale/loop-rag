/**
 * docling `hi_res` PDF loader (ROADMAP-v3 M4). Weak-coupled (blueprint ADR D1):
 * `createDoclingLoader({ convert })` runs an INJECTABLE `convert` then the pure
 * `mapDoclingToChunks` — the domain never imports docling. The default
 * `createDoclingConvert(url)` drives the docling-serve async lifecycle
 * (submit → poll → result, blueprint D2) over stdlib `fetch` (zero npm dep); its
 * `fetch` is injectable so the lifecycle is unit-tested deterministically without
 * a live service. A convert failure is a typed `LoaderError` (the ingest wiring
 * degrades to the fast path — blueprint D4).
 */
import { mapDoclingToChunks } from './docling-map.js';
import type { DoclingDocument } from './docling-types.js';
import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

/** Extract a DoclingDocument from a PDF buffer. Injected into the loader (default: docling-serve client). */
export type DoclingConvert = (input: Buffer, mime?: string) => Promise<DoclingDocument>;

export interface DoclingLoaderOptions {
  readonly convert: DoclingConvert;
}

/** A `Loader` that maps the injected `convert` output to `LoadedChunk[]`; failures are typed `LoaderError`. */
export function createDoclingLoader(options: DoclingLoaderOptions): Loader<Buffer> {
  return {
    async *load(input: Buffer, opts?: LoadOptions): AsyncIterable<LoadedChunk> {
      let doc: DoclingDocument;
      try {
        doc = await options.convert(input, 'application/pdf');
      } catch (err) {
        throw new LoaderError('docling convert failed', err, { byteLength: input.length });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      let chunkIndex = 0;
      // The mapping is loader-agnostic; the loader adds sourceUri/chunkIndex (LoadedChunk contract).
      for (const c of mapDoclingToChunks(doc)) {
        yield {
          text: c.text,
          meta: {
            sourceUri,
            chunkIndex,
            ...(c.contentType !== undefined ? { contentType: c.contentType } : {}),
            ...(c.table !== undefined ? { table: c.table } : {}),
          },
        };
        chunkIndex += 1;
      }
    },
  };
}

export interface DoclingConvertOptions {
  /** Injectable fetch (default: global `fetch`) — lets the async lifecycle be unit-tested. */
  readonly fetchImpl?: typeof fetch;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
}

/** Default `convert`: docling-serve async submit → poll → result (fetch the result once). */
export function createDoclingConvert(baseUrl: string, opts: DoclingConvertOptions = {}): DoclingConvert {
  const doFetch = opts.fetchImpl ?? fetch;
  const pollIntervalMs = opts.pollIntervalMs ?? 1000;
  const maxPolls = opts.maxPolls ?? 120;

  return async (input: Buffer): Promise<DoclingDocument> => {
    // 1. Submit (multipart) → { task_id }.
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(input)], { type: 'application/pdf' }), 'doc.pdf');
    form.append('to_formats', 'json');
    form.append('do_table_structure', 'true');
    const submitRes = await doFetch(`${baseUrl}/v1/convert/file/async`, { method: 'POST', body: form });
    if (!submitRes.ok) throw new Error(`docling submit failed: ${submitRes.status}`);
    const submitBody = (await submitRes.json()) as { task_id?: string };
    const taskId = submitBody.task_id;
    if (!taskId) throw new Error('docling submit returned no task_id');

    // 2. Poll until success/failure (our worker owns the retry/timeout — D2).
    for (let i = 0; i < maxPolls; i++) {
      const pollRes = await doFetch(`${baseUrl}/v1/status/poll/${taskId}`);
      if (!pollRes.ok) throw new Error(`docling poll failed: ${pollRes.status}`);
      const pollBody = (await pollRes.json()) as { task_status?: string };
      if (pollBody.task_status === 'success') break;
      if (pollBody.task_status === 'failure') throw new Error('docling conversion failed');
      if (i === maxPolls - 1) throw new Error('docling poll timed out');
      if (pollIntervalMs > 0) await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    // 3. Result (single-use — fetch exactly once, D2).
    const resultRes = await doFetch(`${baseUrl}/v1/result/${taskId}`);
    if (!resultRes.ok) throw new Error(`docling result failed: ${resultRes.status}`);
    const resultBody = (await resultRes.json()) as { document?: DoclingDocument } & DoclingDocument;
    return resultBody.document ?? resultBody;
  };
}
