/**
 * r4-api-documents-file-upload T1.1 — file-to-text unit tests.
 */
import { FrameExtractionError } from 'looprag-core/frame-sampling';
import { createAudioLoader, createVideoLoader } from 'looprag-core/loaders';
import type { Loader, LoadedChunk } from 'looprag-core/loaders';
import { TranscriptionError } from 'looprag-core/transcription';
import { describe, expect, it } from 'vitest';

import {
  FileParseError,
  fileToChunks,
  fileToText,
  isHiResMime,
  isSupportedMime,
  mimeToContentType,
  SUPPORTED_MIMES,
  videoLoaderMapFor,
} from './file-to-text.js';

describe('mimeToContentType (ROADMAP-v2 M0)', () => {
  it('maps image MIMEs to "image"', () => {
    expect(mimeToContentType('image/png')).toBe('image');
    expect(mimeToContentType('image/jpeg')).toBe('image');
  });
  it('maps text/document MIMEs (and unknowns) to "text"', () => {
    expect(mimeToContentType('text/plain')).toBe('text');
    expect(mimeToContentType('application/pdf')).toBe('text');
    expect(mimeToContentType('text/csv')).toBe('text');
    expect(mimeToContentType('application/octet-stream')).toBe('text');
  });
  it('maps audio MIMEs to "audio" (ROADMAP-v2 M1)', () => {
    expect(mimeToContentType('audio/mpeg')).toBe('audio');
    expect(mimeToContentType('audio/wav')).toBe('audio');
    expect(mimeToContentType('audio/mp4')).toBe('audio');
    expect(mimeToContentType('audio/webm')).toBe('audio');
  });
  it('maps video MIMEs to "video" (ROADMAP-v2 M2)', () => {
    expect(mimeToContentType('video/mp4')).toBe('video');
    expect(mimeToContentType('video/webm')).toBe('video');
    expect(mimeToContentType('video/quicktime')).toBe('video');
  });
});

describe('video ingest registration + mode threading (ROADMAP-v2 M2)', () => {
  it('accepts video MIMEs (isSupportedMime + SUPPORTED_MIMES)', () => {
    for (const m of ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']) {
      expect(isSupportedMime(m), m).toBe(true);
      expect(SUPPORTED_MIMES).toContain(m);
    }
  });

  it('videoLoaderMapFor overrides one MIME with a mode-selected video loader', () => {
    const map = videoLoaderMapFor('video/mp4', 'video_only');
    expect(Object.keys(map)).toEqual(['video/mp4']);
    expect(typeof map['video/mp4']).toBe('function');
  });

  it('a successful video transcription flows through fileToText (audio_only via loaderMap seam)', async () => {
    const text = await fileToText(Buffer.from('mp4'), 'video/mp4', 'clip.mp4', {
      'video/mp4': () =>
        createVideoLoader({ mode: 'audio_only', transcribe: () => Promise.resolve({ text: 'the talk' }) }),
    });
    expect(text).toContain('the talk');
  });

  it('a video frame-extraction failure → FileParseError via fileToText (→422, never 500)', async () => {
    await expect(
      fileToText(Buffer.from('mp4'), 'video/mp4', 'clip.mp4', {
        'video/mp4': () =>
          createVideoLoader({
            mode: 'video_only',
            sample: () => Promise.reject(new FrameExtractionError('ffmpeg ENOENT')),
          }),
      }),
    ).rejects.toBeInstanceOf(FileParseError);
  });
});

describe('audio ingest registration (ROADMAP-v2 M1)', () => {
  it('accepts audio MIMEs (isSupportedMime + SUPPORTED_MIMES)', () => {
    for (const m of ['audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/webm', 'audio/ogg', 'audio/flac']) {
      expect(isSupportedMime(m), m).toBe(true);
      expect(SUPPORTED_MIMES).toContain(m);
    }
  });

  // Audio fail-fast (ADR D4 — typed error → 422, never 500) — asserted directly
  // through fileToText via the loaderMap DI seam (NO global env mutation, which
  // would race parallel tests). This drives an actual audio/* MIME through the
  // real dispatch+wrap path, closing the "audio failure → FileParseError → 422" gap.
  it('audio transcription failure → FileParseError via fileToText (→422, never 500)', async () => {
    await expect(
      fileToText(Buffer.from('fake-mp3'), 'audio/mpeg', 'clip.mp3', {
        'audio/mpeg': () =>
          createAudioLoader({
            transcribe: () => Promise.reject(new TranscriptionError('provider 502')),
          }),
      }),
    ).rejects.toBeInstanceOf(FileParseError);
  });

  it('a successful audio transcription flows through fileToText to text (happy path)', async () => {
    const text = await fileToText(Buffer.from('fake-mp3'), 'audio/mpeg', 'clip.mp3', {
      'audio/mpeg': () =>
        createAudioLoader({ transcribe: () => Promise.resolve({ text: 'transcribed words' }) }),
    });
    expect(text).toContain('transcribed words');
  });
});

describe('fileToText (r4-api-documents-file-upload T1.1)', () => {
  it('converts text/plain to string', async () => {
    const result = await fileToText(Buffer.from('hello world'), 'text/plain', 'test.txt');
    expect(result).toContain('hello world');
  });

  it('converts text/markdown to string', async () => {
    const result = await fileToText(Buffer.from('# Title\nparagraph text'), 'text/markdown', 'test.md');
    expect(result).toContain('paragraph text');
  });

  it('keeps a Markdown file as it was written', async () => {
    const file = '# Prazos\n\n- Prazo: 30 dias\n- Multa: 10%\n\n| Plano | Dias |\n| --- | --- |\n| Pro | 30 |';
    expect(await fileToText(Buffer.from(file), 'text/markdown', 'prazos.md')).toBe(file);
  });

  it('converts an HTML file to Markdown', async () => {
    const html = '<h2>Prazos</h2><table><tr><th>Plano</th></tr><tr><td>Pro</td></tr></table>';
    const text = await fileToText(Buffer.from(html), 'text/html', 'prazos.html');
    expect(text).toMatch(/^## Prazos\n\n\| Plano \|\n\| -+ \|\n\| Pro +\|$/);
  });

  it('converts text/html to string', async () => {
    const result = await fileToText(
      Buffer.from('<html><body><p>Hello</p></body></html>'),
      'text/html',
      'test.html',
    );
    expect(result).toContain('Hello');
  });

  it('throws FileParseError for unsupported MIME', async () => {
    await expect(
      fileToText(Buffer.from('x'), 'application/zip', 'a.zip'),
    ).rejects.toThrow(FileParseError);
  });

  // EC-5: corrupted PDF → typed error with cause preserved
  it('throws FileParseError with cause for corrupted PDF', async () => {
    try {
      await fileToText(Buffer.from('not a real pdf'), 'application/pdf', 'bad.pdf');
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(FileParseError);
      expect((err as FileParseError).message).toMatch(/parse|pdf/i);
      expect((err as FileParseError).cause).toBeDefined();
    }
  });

  it('isSupportedMime returns true for supported types', () => {
    expect(isSupportedMime('text/plain')).toBe(true);
    expect(isSupportedMime('text/markdown')).toBe(true);
    expect(isSupportedMime('text/html')).toBe(true);
    expect(isSupportedMime('application/pdf')).toBe(true);
    expect(isSupportedMime('application/zip')).toBe(false);
  });

  // M8 — document format breadth dispatch
  it('isSupportedMime returns true for the new M8 formats', () => {
    for (const mime of [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // docx
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', // pptx
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // xlsx
      'text/csv',
      'image/png',
      'image/jpeg',
    ]) {
      expect(isSupportedMime(mime), mime).toBe(true);
    }
  });

  it('dispatches text/csv to the csv loader (real extraction)', async () => {
    const text = await fileToText(Buffer.from('name,city\nAlice,Paris'), 'text/csv', 'd.csv');
    expect(text).toContain('Alice');
    expect(text).toContain('Paris');
  });

  it('SUPPORTED_MIMES is the single source of truth (no drift — EC-2)', () => {
    // every supported mime is dispatchable; the list mirrors the dispatch map.
    expect(SUPPORTED_MIMES).toContain('text/csv');
    expect(SUPPORTED_MIMES).toContain('image/png');
    for (const mime of SUPPORTED_MIMES) {
      expect(isSupportedMime(mime), mime).toBe(true);
    }
  });
});

describe('fileToChunks + isHiResMime (ROADMAP-v2 M3 — structured upload path)', () => {
  it('isHiResMime is true for office/pdf, false for text/image/audio/video', () => {
    expect(isHiResMime('application/pdf')).toBe(true);
    expect(isHiResMime('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
    expect(isHiResMime('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(true);
    expect(isHiResMime('text/plain')).toBe(false);
    expect(isHiResMime('image/png')).toBe(false);
    expect(isHiResMime('video/mp4')).toBe(false);
  });

  it('fileToText requests the text-only loader path (M4 fast tier)', async () => {
    let receivedOpts: unknown;
    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const factory = (opts?: { textOnly?: boolean }): Loader<Buffer> => {
      receivedOpts = opts;
      return {
        async *load(): AsyncIterable<LoadedChunk> {
          await Promise.resolve();
          yield { text: 'plain text only', meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } };
        },
      };
    };
    const text = await fileToText(Buffer.from('x'), docxMime, 'd.docx', { [docxMime]: factory });
    expect(receivedOpts).toEqual({ textOnly: true }); // fast tier → text-only loader
    expect(text).toContain('plain text only');
  });

  it('fileToChunks preserves per-chunk contentType + table from the loader (via a stub loaderMap)', async () => {
    // Stub the office loader so the test is deterministic (no real officeparser).
    async function* stubLoad(): AsyncIterable<LoadedChunk> {
      await Promise.resolve();
      const chunks: LoadedChunk[] = [
        { text: 'intro', meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } },
        {
          text: '| a | b |\n| --- | --- |\n| 1 | 2 |',
          meta: { sourceUri: 'memory://buffer', chunkIndex: 1, contentType: 'table', table: { rows: [['a', 'b'], ['1', '2']] } },
        },
        { text: 'ocr', meta: { sourceUri: 'memory://buffer', chunkIndex: 2, contentType: 'image' } },
      ];
      yield* chunks;
    }
    const stubLoader: Loader<Buffer> = { load: () => stubLoad() };
    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const chunks = await fileToChunks(Buffer.from('x'), docxMime, 'd.docx', { [docxMime]: () => stubLoader });
    expect(chunks).toHaveLength(3);
    expect(chunks[1]!.contentType).toBe('table');
    expect(chunks[1]!.table?.rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(chunks[2]!.contentType).toBe('image');
    expect(chunks[0]!.contentType).toBeUndefined();
  });
});

describe('fileToChunks docling hi_res backend (ROADMAP-v3 M4 — opt-in tier-2)', () => {
  const FIXTURE_DOC = {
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
  const stubTextLoader = (text: string): Loader => ({
    // eslint-disable-next-line @typescript-eslint/require-await
    async *load(): AsyncIterable<LoadedChunk> {
      yield { text, meta: { sourceUri: 'memory://buffer', chunkIndex: 0 } };
    },
  });

  it('test_hi_res_pdf_uses_docling_when_configured', async () => {
    const chunks = await fileToChunks(
      Buffer.from('%PDF-stub'),
      'application/pdf',
      'x.pdf',
      undefined,
      false,
      () => Promise.resolve(FIXTURE_DOC),
    );
    expect(chunks.some((c) => c.contentType === 'table')).toBe(true);
    expect(chunks.some((c) => c.text === 'a paragraph')).toBe(true);
  });

  it('test_degrades_to_fast_when_docling_fails', async () => {
    const map = { 'application/pdf': () => stubTextLoader('fallback text') };
    const chunks = await fileToChunks(
      Buffer.from('%PDF-stub'),
      'application/pdf',
      'x.pdf',
      map,
      false,
      () => Promise.reject(new Error('docling down')),
    );
    expect(chunks.map((c) => c.text)).toContain('fallback text'); // fail-soft degrade
  });

  it('test_no_docling_when_unconfigured', async () => {
    const map = { 'application/pdf': () => stubTextLoader('default path') };
    const chunks = await fileToChunks(Buffer.from('%PDF-stub'), 'application/pdf', 'x.pdf', map, false, undefined);
    expect(chunks.map((c) => c.text)).toContain('default path'); // no docling → current path
  });
});
