import { describe, expect, it } from 'vitest';

import { createVideoLoader } from './video-loader.js';
import { TranscriptionError } from '../transcription/index.js';
import { FrameExtractionError } from '../frame-sampling/index.js';
import type { LoadedChunk } from './types.js';

async function collect(loader: { load: (b: Buffer) => AsyncIterable<LoadedChunk> }, buf: Buffer) {
  const out: LoadedChunk[] = [];
  for await (const c of loader.load(buf)) out.push(c);
  return out;
}

const stubTranscribe = (text: string) => () => Promise.resolve({ text });
const fakeSample = (n: number) => () =>
  Promise.resolve(Array.from({ length: n }, (_v, i) => Buffer.from(`frame-${i}`)));
const stubRecognize = (perFrame: (i: number) => string) => {
  let i = 0;
  return () => Promise.resolve(perFrame(i++));
};

describe('createVideoLoader (M2 T2.1)', () => {
  it('audio_only → one audio-track chunk tagged content_type=video, mediaTrack=audio', async () => {
    const loader = createVideoLoader({
      mode: 'audio_only',
      transcribe: stubTranscribe('the meeting transcript'),
      sample: () => Promise.reject(new Error('should not sample in audio_only')),
    });
    const out = await collect(loader, Buffer.from('mp4'));
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toContain('meeting transcript');
    expect(out[0]!.meta.contentType).toBe('video');
    expect(out[0]!.meta.mediaTrack).toBe('audio');
  });

  it('video_only → visual chunks from OCR frames, mediaTrack=visual, no transcription', async () => {
    const loader = createVideoLoader({
      mode: 'video_only',
      transcribe: () => Promise.reject(new Error('should not transcribe in video_only')),
      sample: fakeSample(3),
      recognize: stubRecognize((i) => `slide text ${i}`),
    });
    const out = await collect(loader, Buffer.from('mp4'));
    expect(out).toHaveLength(3);
    for (const c of out) {
      expect(c.meta.contentType).toBe('video');
      expect(c.meta.mediaTrack).toBe('visual');
    }
    expect(out[0]!.text).toContain('slide text 0');
  });

  it('audio_video → both audio and visual chunks', async () => {
    const loader = createVideoLoader({
      mode: 'audio_video',
      transcribe: stubTranscribe('spoken words'),
      sample: fakeSample(2),
      recognize: stubRecognize((i) => `frame ${i}`),
    });
    const out = await collect(loader, Buffer.from('mp4'));
    const tracks = out.map((c) => c.meta.mediaTrack);
    expect(tracks).toContain('audio');
    expect(tracks).toContain('visual');
    expect(out).toHaveLength(3); // 1 audio + 2 visual
    for (const c of out) expect(c.meta.contentType).toBe('video');
  });

  it('skips blank OCR frames but keeps the non-empty ones (OCR best-effort)', async () => {
    const loader = createVideoLoader({
      mode: 'video_only',
      sample: fakeSample(3),
      recognize: stubRecognize((i) => (i === 1 ? '   ' : `text ${i}`)), // frame 1 blank
    });
    const out = await collect(loader, Buffer.from('mp4'));
    expect(out).toHaveLength(2); // frame 1 dropped
  });

  it('THROWS a typed error when the mode yields no text from any track (ADR D6)', async () => {
    const loader = createVideoLoader({
      mode: 'audio_video',
      transcribe: stubTranscribe('   '), // empty
      sample: fakeSample(2),
      recognize: () => Promise.resolve('   '), // all blank
    });
    await expect(collect(loader, Buffer.from('mp4'))).rejects.toBeInstanceOf(TranscriptionError);
  });

  it('THROWS with an "empty transcript" detail when audio_only yields no transcript (ADR D6)', async () => {
    const loader = createVideoLoader({
      mode: 'audio_only',
      transcribe: stubTranscribe('   '), // whitespace-only → no chunk
      sample: () => Promise.reject(new Error('should not sample in audio_only')),
    });
    await expect(collect(loader, Buffer.from('mp4'))).rejects.toThrow(/empty transcript/);
  });

  it('propagates a FrameExtractionError from the sampler (fail-fast, video_only)', async () => {
    const loader = createVideoLoader({
      mode: 'video_only',
      sample: () => Promise.reject(new FrameExtractionError('ffmpeg ENOENT')),
    });
    await expect(collect(loader, Buffer.from('mp4'))).rejects.toBeInstanceOf(FrameExtractionError);
  });

  it('does not pay for a transcript when the frames cannot be taken', async () => {
    let transcripts = 0;
    const loader = createVideoLoader({
      mode: 'audio_video',
      transcribe: () => {
        transcripts++;
        return Promise.resolve({ text: 'spoken words' });
      },
      sample: () => Promise.reject(new FrameExtractionError('ffmpeg process error (ffmpeg)', null, {})),
    });
    await expect(collect(loader, Buffer.from('mp4'))).rejects.toBeInstanceOf(FrameExtractionError);
    expect(transcripts).toBe(0);
  });
});
