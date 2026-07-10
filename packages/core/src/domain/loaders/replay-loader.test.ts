import { describe, expect, it } from 'vitest';

import { createReplayLoader } from './replay-loader.js';
import { LoaderError } from './types.js';
import type { LoadedChunk } from './types.js';

async function collect(loader: { load: (b: Buffer, o?: { sourceUri?: string }) => AsyncIterable<LoadedChunk> }, buf: Buffer, sourceUri?: string) {
  const out: LoadedChunk[] = [];
  for await (const c of loader.load(buf, sourceUri !== undefined ? { sourceUri } : undefined)) out.push(c);
  return out;
}

const serialize = (chunks: LoadedChunk[]) => Buffer.from(JSON.stringify(chunks), 'utf8');

describe('createReplayLoader (M3 — upload-path modality preservation)', () => {
  it('replays serialized LoadedChunks verbatim, preserving contentType and table', async () => {
    const original: LoadedChunk[] = [
      { text: 'intro prose', meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } },
      {
        text: '| a | b |\n| --- | --- |\n| 1 | 2 |',
        meta: { sourceUri: 'memory://buffer', chunkIndex: 1, contentType: 'table', table: { rows: [['a', 'b'], ['1', '2']], columns: ['a', 'b'] } },
      },
      { text: 'ocr words', meta: { sourceUri: 'memory://buffer', chunkIndex: 2, contentType: 'image' } },
    ];
    const out = await collect(createReplayLoader(), serialize(original));
    expect(out).toHaveLength(3);
    expect(out[1]!.meta.contentType).toBe('table');
    expect(out[1]!.meta.table?.rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(out[2]!.meta.contentType).toBe('image');
    expect(out[0]!.meta.contentType).toBeUndefined();
  });

  it('normalizes every chunk to a single sourceUri (chunker requires one source)', async () => {
    const original: LoadedChunk[] = [
      { text: 'a', meta: { sourceUri: 'memory://x', chunkIndex: 0 } },
      { text: 'b', meta: { sourceUri: 'memory://y', chunkIndex: 1, contentType: 'table', table: { rows: [['a', 'b']] } } },
    ];
    const out = await collect(createReplayLoader(), serialize(original), 'inline://doc-1');
    expect(out.every((c) => c.meta.sourceUri === 'inline://doc-1')).toBe(true);
    // chunkIndex re-numbered monotonically
    expect(out.map((c) => c.meta.chunkIndex)).toEqual([0, 1]);
  });

  it('throws LoaderError on non-JSON input', async () => {
    await expect(collect(createReplayLoader(), Buffer.from('not json'))).rejects.toBeInstanceOf(LoaderError);
  });

  it('throws LoaderError when the JSON is not an array', async () => {
    await expect(collect(createReplayLoader(), Buffer.from('{"text":"x"}'))).rejects.toBeInstanceOf(LoaderError);
  });

  it('skips entries without a string text (defensive)', async () => {
    const buf = Buffer.from(JSON.stringify([{ meta: { sourceUri: 'a', chunkIndex: 0 } }, { text: 'ok', meta: { sourceUri: 'a', chunkIndex: 1 } }]));
    const out = await collect(createReplayLoader(), buf);
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toBe('ok');
  });
});
