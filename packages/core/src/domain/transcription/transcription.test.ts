import { describe, expect, it, vi } from 'vitest';

import {
  createStubTranscriptionProvider,
  createOpenAITranscriptionProvider,
  TranscriptionError,
} from './index.js';
import type { TranscriptionClientLike } from './openai-transcription-provider.js';

describe('createStubTranscriptionProvider (M1 T1.1)', () => {
  it('returns a deterministic transcript', async () => {
    const p = createStubTranscriptionProvider({ text: 'hello world' });
    expect(p.provider).toBe('stub');
    const r = await p.transcribe(Buffer.from('audio-bytes'));
    expect(r.text).toBe('hello world');
  });

  it('returns injected deterministic segments when provided', async () => {
    const p = createStubTranscriptionProvider({
      text: 'a b',
      segments: [{ start: 0, end: 1, text: 'a' }],
    });
    const r = await p.transcribe(Buffer.from('x'));
    expect(r.segments).toEqual([{ start: 0, end: 1, text: 'a' }]);
  });

  it('throws a typed TranscriptionError on empty/non-buffer input', async () => {
    const p = createStubTranscriptionProvider();
    await expect(p.transcribe(Buffer.alloc(0))).rejects.toBeInstanceOf(TranscriptionError);
  });
});

describe('createOpenAITranscriptionProvider (M1 T1.2)', () => {
  function mockClient(create: (body: Record<string, unknown>) => Promise<unknown>): TranscriptionClientLike {
    return { audio: { transcriptions: { create } } };
  }

  it('throws a typed error at construct when no key and no injected client', () => {
    expect(() => createOpenAITranscriptionProvider({ apiKey: '' })).toThrowError(TranscriptionError);
  });

  it('calls transcriptions.create with whisper-1 + verbose_json and maps {text, segments}', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({
      text: 'the transcript',
      segments: [
        { start: 0, end: 2.5, text: 'the' },
        { start: 2.5, end: 4, text: 'transcript' },
      ],
    }));
    const p = createOpenAITranscriptionProvider({ client: mockClient(create), model: 'whisper-1' });
    expect(p.provider).toBe('openai');
    expect(p.model).toBe('whisper-1');
    const r = await p.transcribe(Buffer.from('mp3-bytes'), { language: 'en' });
    // verified the SDK call shape
    const body = create.mock.calls[0]![0];
    expect(body['model']).toBe('whisper-1');
    expect(body['response_format']).toBe('verbose_json');
    expect(body['language']).toBe('en');
    expect(body['file']).toBeDefined();
    // mapped result
    expect(r.text).toBe('the transcript');
    expect(r.segments).toHaveLength(2);
    expect(r.segments?.[0]).toEqual({ start: 0, end: 2.5, text: 'the' });
  });

  it('a gpt-4o-transcribe model uses json (no segments)', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({ text: 'plain' }));
    const p = createOpenAITranscriptionProvider({
      client: mockClient(create),
      model: 'gpt-4o-mini-transcribe',
    });
    const r = await p.transcribe(Buffer.from('x'));
    expect(create.mock.calls[0]![0]['response_format']).toBe('json');
    expect(r.text).toBe('plain');
    expect(r.segments).toBeUndefined();
  });

  it('wraps a client failure in a typed TranscriptionError (never leaks the raw error)', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => {
      throw new Error('502 upstream boom');
    });
    const p = createOpenAITranscriptionProvider({ client: mockClient(create) });
    await expect(p.transcribe(Buffer.from('x'))).rejects.toBeInstanceOf(TranscriptionError);
  });

  it('propagates an AbortError as-is (cancellation, not wrapped)', async () => {
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const create = vi.fn(async (_body: Record<string, unknown>) => {
      throw abortErr;
    });
    const p = createOpenAITranscriptionProvider({ client: mockClient(create) });
    await expect(p.transcribe(Buffer.from('x'))).rejects.toBe(abortErr);
  });
});
