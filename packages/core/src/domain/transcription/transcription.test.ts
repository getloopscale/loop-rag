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
  function mockClient(
    create: (body: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<unknown>,
  ): TranscriptionClientLike {
    return { audio: { transcriptions: { create } } };
  }

  it('throws a typed error at construct when no key and no injected client', () => {
    expect(() => createOpenAITranscriptionProvider({ apiKey: '' })).toThrowError(TranscriptionError);
  });

  it('asks for the model that OpenAI keeps, in the format and with the language it takes (#410)', async () => {
    vi.stubEnv('LOOPRAG_TRANSCRIPTION_MODEL', undefined);
    const create = vi.fn().mockResolvedValue({ text: 'olá', languages: ['pt'] });
    const provider = createOpenAITranscriptionProvider({ client: mockClient(create) });
    expect(await provider.transcribe(Buffer.from('mp3-bytes'), { language: 'pt' })).toEqual({ text: 'olá' });
    expect(create.mock.calls[0]![0]).toMatchObject({ model: 'gpt-transcribe', response_format: 'json', languages: ['pt'] });
    expect(create.mock.calls[0]![0]).not.toHaveProperty('language');
    vi.unstubAllEnvs();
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

  it('threads filename + mimeType into toFile (ADR D6 — not always audio.mp3)', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({ text: 'ok' }));
    const p = createOpenAITranscriptionProvider({
      client: mockClient(create),
      filename: 'audio.wav',
      mimeType: 'audio/wav',
    });
    await p.transcribe(Buffer.from('wav-bytes'));
    const file = create.mock.calls[0]![0]['file'] as { name?: string; type?: string };
    expect(file.name).toBe('audio.wav');
    expect(file.type).toBe('audio/wav');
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

  // Review HIGH fix: `signal` must reach the SDK's RequestOptions (2nd arg), NOT the
  // body — otherwise mid-flight cancellation is silently non-functional.
  it('passes the AbortSignal in RequestOptions (2nd arg), never the body', async () => {
    const create = vi.fn(
      async (_body: Record<string, unknown>, _options?: { signal?: AbortSignal }) => ({ text: 'ok' }),
    );
    const p = createOpenAITranscriptionProvider({ client: mockClient(create) });
    const ac = new AbortController();
    await p.transcribe(Buffer.from('x'), { signal: ac.signal });
    const [body, options] = create.mock.calls[0]!;
    expect(options?.signal).toBe(ac.signal);
    expect(body['signal']).toBeUndefined();
  });

  // Review MEDIUM fix: mapResponse malformed-shape branches (negative cases §4.1).
  it('throws a typed error on a null/non-object SDK response', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => null);
    const p = createOpenAITranscriptionProvider({ client: mockClient(create) });
    await expect(p.transcribe(Buffer.from('x'))).rejects.toBeInstanceOf(TranscriptionError);
  });

  it('a missing text field maps to empty string (loader then fail-fasts on empty)', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({ duration: 3 }));
    const p = createOpenAITranscriptionProvider({ client: mockClient(create) });
    const r = await p.transcribe(Buffer.from('x'));
    expect(r.text).toBe('');
  });

  it('drops malformed segments (missing end) rather than crashing', async () => {
    const create = vi.fn(async (_body: Record<string, unknown>) => ({
      text: 'hi',
      segments: [
        { start: 0, end: 1, text: 'hi' },
        { start: 1, text: 'no-end' }, // malformed → dropped
      ],
    }));
    const p = createOpenAITranscriptionProvider({ client: mockClient(create), model: 'whisper-1' });
    const r = await p.transcribe(Buffer.from('x'));
    expect(r.segments).toHaveLength(1);
    expect(r.segments?.[0]).toEqual({ start: 0, end: 1, text: 'hi' });
  });
});
