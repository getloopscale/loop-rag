import { describe, expect, it } from 'vitest';

import { createAudioLoader } from './audio-loader.js';
import { TranscriptionError } from '../transcription/index.js';
import type { LoadedChunk } from './types.js';

async function collect(loader: { load: (b: Buffer) => AsyncIterable<LoadedChunk> }, buf: Buffer) {
  const out: LoadedChunk[] = [];
  for await (const c of loader.load(buf)) out.push(c);
  return out;
}

describe('createAudioLoader (M1 T2.1)', () => {
  it('yields one chunk with the transcript text, tagged contentType="audio"', async () => {
    const loader = createAudioLoader({
      transcribe: () => Promise.resolve({ text: 'the meeting discussed Q3 revenue' }),
    });
    const out = await collect(loader, Buffer.from('mp3-bytes'));
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toContain('Q3 revenue');
    expect(out[0]!.meta.contentType).toBe('audio');
  });

  it('carries segment timestamps in meta when the provider returns them', async () => {
    const loader = createAudioLoader({
      transcribe: () =>
        Promise.resolve({
          text: 'hello there',
          segments: [
            { start: 0, end: 1, text: 'hello' },
            { start: 1, end: 2, text: 'there' },
          ],
        }),
    });
    const out = await collect(loader, Buffer.from('x'));
    expect(out[0]!.meta.segments).toHaveLength(2);
    expect(out[0]!.meta.segments?.[0]).toEqual({ start: 0, end: 1, text: 'hello' });
  });

  it('THROWS (fail-fast) when transcription fails — does NOT swallow like OCR', async () => {
    const loader = createAudioLoader({
      transcribe: () => Promise.reject(new TranscriptionError('provider 502')),
    });
    await expect(collect(loader, Buffer.from('x'))).rejects.toBeInstanceOf(TranscriptionError);
  });

  it('THROWS a typed error on an empty/silent transcript (ADR D4)', async () => {
    const loader = createAudioLoader({ transcribe: () => Promise.resolve({ text: '   ' }) });
    await expect(collect(loader, Buffer.from('x'))).rejects.toBeInstanceOf(TranscriptionError);
  });
});
