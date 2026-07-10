import { describe, expect, it } from 'vitest';

import { createDoclingConvert, createDoclingLoader } from './docling-loader.js';
import type { DoclingDocument } from './docling-types.js';
import { LoaderError } from './types.js';
import type { LoadedChunk } from './types.js';

async function collect(stream: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

const FIXTURE: DoclingDocument = {
  texts: [{ text: 'a paragraph', label: 'text' }],
  tables: [
    {
      data: {
        num_rows: 1,
        num_cols: 2,
        table_cells: [
          { text: 'H1', column_header: true, start_row_offset_idx: 0, start_col_offset_idx: 0 },
          { text: 'H2', column_header: true, start_row_offset_idx: 0, start_col_offset_idx: 1 },
        ],
      },
    },
  ],
};

describe('createDoclingLoader (M4)', () => {
  it('test_loader_maps_injected_docling_document', async () => {
    const loader = createDoclingLoader({ convert: () => Promise.resolve(FIXTURE) });
    const chunks = await collect(loader.load(Buffer.from('%PDF-stub')));
    expect(chunks.map((c) => c.meta.contentType)).toContain('table');
    expect(chunks.some((c) => c.text === 'a paragraph')).toBe(true);
  });

  it('test_loader_enriches_chunks_with_sourceUri_and_chunkIndex', async () => {
    const loader = createDoclingLoader({ convert: () => Promise.resolve(FIXTURE) });
    const chunks = await collect(loader.load(Buffer.from('%PDF-stub'), { sourceUri: 'file:///t.pdf' }));
    // Every chunk satisfies the LoadedChunk contract: sourceUri + monotonic chunkIndex.
    expect(chunks.every((c) => c.meta.sourceUri === 'file:///t.pdf')).toBe(true);
    expect(chunks.map((c) => c.meta.chunkIndex)).toEqual(chunks.map((_c, i) => i));
  });

  it('test_loader_convert_failure_raises_typed_LoaderError', async () => {
    const loader = createDoclingLoader({ convert: () => Promise.reject(new Error('docling 503')) });
    await expect(collect(loader.load(Buffer.from('%PDF-stub')))).rejects.toBeInstanceOf(LoaderError);
  });
});

describe('createDoclingConvert (M4 async lifecycle)', () => {
  /** A stub fetch driving submit → poll(success) → result, deterministically. */
  function stubFetch(): typeof fetch {
    return ((url: string): Promise<Response> => {
      if (url.includes('/convert/file/async')) {
        return Promise.resolve(new Response(JSON.stringify({ task_id: 'T1' }), { status: 200 }));
      }
      if (url.includes('/status/poll/')) {
        return Promise.resolve(new Response(JSON.stringify({ task_status: 'success' }), { status: 200 }));
      }
      if (url.includes('/result/')) {
        return Promise.resolve(new Response(JSON.stringify({ document: FIXTURE }), { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;
  }

  it('test_docling_convert_drives_submit_poll_result', async () => {
    const convert = createDoclingConvert('http://docling.internal', { fetchImpl: stubFetch(), pollIntervalMs: 0 });
    const doc = await convert(Buffer.from('%PDF-stub'));
    expect(doc.texts?.[0]?.text).toBe('a paragraph');
    expect(doc.tables).toHaveLength(1);
  });

  it('test_docling_convert_raises_on_failure_status', async () => {
    const failFetch = ((url: string): Promise<Response> => {
      if (url.includes('/convert/file/async')) return Promise.resolve(new Response(JSON.stringify({ task_id: 'T1' }), { status: 200 }));
      if (url.includes('/status/poll/')) return Promise.resolve(new Response(JSON.stringify({ task_status: 'failure' }), { status: 200 }));
      return Promise.resolve(new Response('x', { status: 500 }));
    }) as unknown as typeof fetch;
    const convert = createDoclingConvert('http://docling.internal', { fetchImpl: failFetch, pollIntervalMs: 0 });
    await expect(convert(Buffer.from('%PDF-stub'))).rejects.toBeInstanceOf(Error);
  });
});
