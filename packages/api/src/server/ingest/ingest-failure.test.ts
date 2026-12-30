import { EmbedderError } from 'looprag-core/embedders';
import { LoaderError } from 'looprag-core/loaders';
import { describe, expect, it } from 'vitest';

import { NoTextError, toDocumentFailure } from './ingest-failure.js';

const SECRET = 'postgres://user:hunter2@db/x sk-abc';

describe('toDocumentFailure', () => {
  it.each([
    ['no_text', new NoTextError(SECRET)],
    ['unreadable', new LoaderError(SECRET, null, {})],
    ['embedding_failed', new EmbedderError(SECRET, { status: 400 }, {})],
    ['temporarily_unavailable', Object.assign(new Error(SECRET), { code: '53300' })],
    ['internal_error', new Error(SECRET)],
    ['internal_error', 'thrown text'],
  ])('answers %s and none of the text of the error', (code, error) => {
    const failure = toDocumentFailure(error);
    expect(failure.code).toBe(code);
    expect(failure.message).not.toMatch(/hunter2|sk-abc|\n\s+at /);
  });
});
