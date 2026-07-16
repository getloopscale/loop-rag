import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LoadedChunk } from '../../../src/domain/loaders/types.js';
import { ChunkerError } from '../../../src/domain/chunkers/types.js';
import { createRecursiveCharacterChunker } from '../../../src/domain/chunkers/recursive-character-chunker.js';
import { createTiktokenTokenizer } from '../../../src/domain/chunkers/tiktoken-tokenizer.js';
import { collect } from '../_helpers/collect.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const fix = (name: string) => join(HERE, 'fixtures', name);

async function* fromString(text: string, sourceUri = 'memory://test'): AsyncIterable<LoadedChunk> {
  yield { text, meta: { sourceUri, chunkIndex: 0 } };
}

async function* multiSource(): AsyncIterable<LoadedChunk> {
  yield { text: 'one', meta: { sourceUri: 'memory://a', chunkIndex: 0 } };
  yield { text: 'two', meta: { sourceUri: 'memory://b', chunkIndex: 0 } };
}

describe('createRecursiveCharacterChunker (T2.1)', () => {
  it('overlap >= size throws ChunkerError at construct time (D7)', () => {
    const tokenizer = createTiktokenTokenizer();
    expect(() =>
      createRecursiveCharacterChunker({ tokenizer, chunkSize: 32, chunkOverlap: 32 }),
    ).toThrowError(ChunkerError);
    expect(() =>
      createRecursiveCharacterChunker({ tokenizer, chunkSize: 32, chunkOverlap: 64 }),
    ).toThrowError(ChunkerError);
    tokenizer.dispose?.();
  });

  it('empty input yields 0 chunks', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const chunks = await collect(chunker.chunk(fromString('')));
    expect(chunks).toHaveLength(0);
    tokenizer.dispose?.();
  });

  it('propagates LoadedChunk.meta.contentType to every fragment (ROADMAP-v2 M0)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer, chunkSize: 8, chunkOverlap: 2 });
    async function* imageInput(): AsyncIterable<LoadedChunk> {
      yield {
        text: 'alpha beta gamma delta epsilon zeta eta theta',
        meta: { sourceUri: 'memory://img', chunkIndex: 0, contentType: 'image' },
      };
    }
    const chunks = await collect(chunker.chunk(imageInput()));
    expect(chunks.length).toBeGreaterThan(1); // proves propagation survives splitting
    for (const c of chunks) expect(c.meta.contentType).toBe('image');
    tokenizer.dispose?.();
  });

  it('omits contentType when the loader did not set one (defaults to text downstream)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const chunks = await collect(chunker.chunk(fromString('plain text chunk')));
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) expect(c.meta.contentType).toBeUndefined();
    tokenizer.dispose?.();
  });

  // #81 — the recursive chunker MUST be track-aware: the video loader emits alternating
  // audio + visual chunks that all carry contentType='video', so segmenting by contentType
  // ALONE merges both tracks into one stored chunk and loses the audio-vs-visual origin.
  // A track change starts a new segment, exactly like a modality change.
  it('#81 does NOT merge across mediaTrack — audio and visual video chunks stay separate', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    async function* videoInput(): AsyncIterable<LoadedChunk> {
      // Same contentType='video' for both — only mediaTrack differs (the loader shape).
      yield { text: 'spoken words from the audio transcript track', meta: { sourceUri: 'memory://vid', chunkIndex: 0, contentType: 'video', mediaTrack: 'audio' } };
      yield { text: 'on-screen caption text read from a sampled frame', meta: { sourceUri: 'memory://vid', chunkIndex: 1, contentType: 'video', mediaTrack: 'visual' } };
    }
    const chunks = await collect(chunker.chunk(videoInput()));
    const audio = chunks.filter((c) => c.meta.mediaTrack === 'audio');
    const visual = chunks.filter((c) => c.meta.mediaTrack === 'visual');
    // Both tracks survive as their own chunk(s) — not merged into one.
    expect(audio.length).toBeGreaterThanOrEqual(1);
    expect(visual.length).toBeGreaterThanOrEqual(1);
    // Every video chunk carries exactly one track (never both texts fused).
    for (const c of audio) expect(c.text).not.toContain('on-screen caption');
    for (const c of visual) expect(c.text).not.toContain('audio transcript');
    // contentType still rides every fragment alongside the track.
    for (const c of [...audio, ...visual]) expect(c.meta.contentType).toBe('video');
    tokenizer.dispose?.();
  });

  it('#81 propagates mediaTrack to every fragment of a split track (survives recursive splitting)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer, chunkSize: 8, chunkOverlap: 2 });
    async function* audioInput(): AsyncIterable<LoadedChunk> {
      yield { text: 'alpha beta gamma delta epsilon zeta eta theta', meta: { sourceUri: 'memory://vid', chunkIndex: 0, contentType: 'video', mediaTrack: 'audio' } };
    }
    const chunks = await collect(chunker.chunk(audioInput()));
    expect(chunks.length).toBeGreaterThan(1); // split into several fragments
    for (const c of chunks) expect(c.meta.mediaTrack).toBe('audio');
    tokenizer.dispose?.();
  });

  it('text below chunkSize emits exactly one chunk (D7 default)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const buf = await readFile(fix('below-size.md'), 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(buf)));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.meta.chunkIndex).toBe(0);
    expect(chunks[0]?.tokenCount).toBeLessThanOrEqual(256);
    tokenizer.dispose?.();
  });

  it('descends separator hierarchy on text with only \\n (no \\n\\n)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({
      tokenizer,
      chunkSize: 40,
      chunkOverlap: 8,
    });
    const text = Array.from({ length: 20 }, (_, i) => `single-line item ${i}`).join('\n');
    const chunks = await collect(chunker.chunk(fromString(text)));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      if (!c.meta.oversize_atomic) {
        expect(c.tokenCount).toBeLessThanOrEqual(40);
      }
    }
    tokenizer.dispose?.();
  });

  it('every non-atomic chunk satisfies tokenCount <= chunkSize on medium.md', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const buf = await readFile(fix('medium.md'), 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(buf)));
    expect(chunks.length).toBeGreaterThan(0);
    let withinBudget = 0;
    let totalNonAtomic = 0;
    for (const c of chunks) {
      if (c.meta.oversize_atomic) continue;
      totalNonAtomic++;
      if (c.tokenCount <= 256) withinBudget++;
    }
    expect(withinBudget).toBe(totalNonAtomic);
    tokenizer.dispose?.();
  });

  it('medium.md chunk_count is between 5 and 15 (R1.2 gate)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const buf = await readFile(fix('medium.md'), 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(buf)));
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunks.length).toBeLessThanOrEqual(15);
    tokenizer.dispose?.();
  });

  it('applies overlap (adjacent chunks share at least one token via direct decode)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({
      tokenizer,
      chunkSize: 30,
      chunkOverlap: 12,
    });
    const text = Array.from({ length: 40 }, (_, i) => `phrase number ${i}`).join(' ');
    const chunks = await collect(chunker.chunk(fromString(text)));
    expect(chunks.length).toBeGreaterThan(1);
    // Adjacent chunks emitted by mergeSplits must share at least one token of
    // overlap. Use token-level comparison via tokenizer.encode to avoid
    // whitespace ambiguity.
    let observed = 0;
    for (let i = 0; i < chunks.length - 1; i++) {
      const a = tokenizer.encode(chunks[i]?.text ?? '');
      const b = tokenizer.encode(chunks[i + 1]?.text ?? '');
      const tail = a.slice(-6);
      const head = b.slice(0, 12);
      if (tail.some((tok) => head.includes(tok))) observed++;
    }
    expect(observed).toBeGreaterThan(0);
    tokenizer.dispose?.();
  });

  it('sourceUri propagates from input first chunk', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const chunks = await collect(
      chunker.chunk(fromString('hello world', 'file:///tmp/x.md')),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('file:///tmp/x.md');
    tokenizer.dispose?.();
  });

  it('opts.sourceUri overrides input first chunk sourceUri', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const chunks = await collect(
      chunker.chunk(fromString('hello world', 'file:///tmp/x.md'), {
        sourceUri: 'override://path',
      }),
    );
    expect(chunks[0]?.meta.sourceUri).toBe('override://path');
    tokenizer.dispose?.();
  });

  it('EC-4: input with multiple distinct sourceUris throws ChunkerError', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    await expect(collect(chunker.chunk(multiSource()))).rejects.toBeInstanceOf(
      ChunkerError,
    );
    await expect(collect(chunker.chunk(multiSource()))).rejects.toMatchObject({
      message: expect.stringContaining('multiple sourceUri'),
      context: { uris: ['memory://a', 'memory://b'] },
    });
    tokenizer.dispose?.();
  });

  it('R1.3 T0.1: fail-fast on second distinct sourceUri (≤ 2 iterations)', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    let iterCount = 0;
    async function* fastFailSource(): AsyncIterable<LoadedChunk> {
      iterCount++;
      yield { text: 'one', meta: { sourceUri: 'memory://a', chunkIndex: 0 } };
      iterCount++;
      yield { text: 'two', meta: { sourceUri: 'memory://b', chunkIndex: 0 } };
      iterCount++;
      yield { text: 'three', meta: { sourceUri: 'memory://b', chunkIndex: 1 } };
      iterCount++;
      yield { text: 'four', meta: { sourceUri: 'memory://b', chunkIndex: 2 } };
    }
    await expect(collect(chunker.chunk(fastFailSource()))).rejects.toBeInstanceOf(
      ChunkerError,
    );
    expect(iterCount).toBeLessThanOrEqual(2);
    tokenizer.dispose?.();
  });

  it('EC-6: leaf split that exceeds budget is flagged oversize_atomic', async () => {
    const tokenizer = createTiktokenTokenizer();
    // Korean chars '안' and '녕' each BPE to 2 tokens in cl100k_base.
    // With chunkSize=1, the leaf separator yields single chars that ALONE
    // tokenize to >1 tokens — the chunker MUST emit them as oversize_atomic
    // rather than fail or drop them.
    const chunker = createRecursiveCharacterChunker({
      tokenizer,
      chunkSize: 1,
      chunkOverlap: 0,
    });
    const text = '안녕'; // 2 chars, each 2 tokens
    const chunks = await collect(chunker.chunk(fromString(text)));
    expect(chunks.length).toBeGreaterThan(0);
    const oversized = chunks.filter((c) => c.meta.oversize_atomic === true);
    expect(oversized.length).toBeGreaterThan(0);
    for (const c of oversized) {
      expect(c.tokenCount).toBeGreaterThan(1);
    }
    tokenizer.dispose?.();
  });

  it('chunkIndex is monotonically increasing across emitted chunks', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer });
    const buf = await readFile(fix('medium.md'), 'utf-8');
    const chunks = await collect(chunker.chunk(fromString(buf)));
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i]?.meta.chunkIndex).toBe(i);
    }
    tokenizer.dispose?.();
  });

  // ROADMAP-v2 M3 (T1.1) — a heterogeneous document (text + table + image) must keep
  // per-segment modality; the chunker segments by contentType instead of flattening.
  it('segments a heterogeneous input by contentType and preserves meta.table', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer, chunkSize: 64, chunkOverlap: 0 });
    async function* heterogeneous(): AsyncIterable<LoadedChunk> {
      yield { text: 'introduction prose', meta: { sourceUri: 'memory://doc', chunkIndex: 0 } };
      yield {
        text: '|a|b|\n|---|---|\n|1|2|',
        meta: {
          sourceUri: 'memory://doc',
          chunkIndex: 1,
          contentType: 'table',
          table: { rows: [['a', 'b'], ['1', '2']], columns: ['a', 'b'] },
        },
      };
      yield {
        text: 'ocr recognized words',
        meta: { sourceUri: 'memory://doc', chunkIndex: 2, contentType: 'image' },
      };
    }
    const chunks = await collect(chunker.chunk(heterogeneous()));
    const table = chunks.filter((c) => c.meta.contentType === 'table');
    const image = chunks.filter((c) => c.meta.contentType === 'image');
    const text = chunks.filter((c) => c.meta.contentType === undefined);
    expect(table).toHaveLength(1);
    expect(table[0]?.meta.table?.rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(table[0]?.text).toContain('|a|b|');
    expect(image).toHaveLength(1);
    expect(image[0]?.text).toContain('ocr recognized words');
    expect(text.length).toBeGreaterThanOrEqual(1);
    expect(text[0]?.text).toContain('introduction prose');
    tokenizer.dispose?.();
  });

  // Backward-compat guard: a homogeneous document (one modality) collapses to exactly the
  // pre-M3 behavior — every fragment carries the single contentType, no segmentation change.
  it('leaves a homogeneous (single-contentType) input unchanged', async () => {
    const tokenizer = createTiktokenTokenizer();
    const chunker = createRecursiveCharacterChunker({ tokenizer, chunkSize: 8, chunkOverlap: 0 });
    async function* audioInput(): AsyncIterable<LoadedChunk> {
      yield {
        text: 'alpha beta gamma delta epsilon zeta',
        meta: { sourceUri: 'memory://a', chunkIndex: 0, contentType: 'audio' },
      };
      yield {
        text: 'eta theta iota kappa lambda',
        meta: { sourceUri: 'memory://a', chunkIndex: 1, contentType: 'audio' },
      };
    }
    const chunks = await collect(chunker.chunk(audioInput()));
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) expect(c.meta.contentType).toBe('audio');
    for (let i = 0; i < chunks.length; i++) expect(chunks[i]?.meta.chunkIndex).toBe(i);
    tokenizer.dispose?.();
  });
});
