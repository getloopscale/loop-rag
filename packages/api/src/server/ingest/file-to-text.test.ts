/**
 * r4-api-documents-file-upload T1.1 — file-to-text unit tests.
 */
import { describe, expect, it } from 'vitest';

import { FileParseError, fileToText, isSupportedMime } from './file-to-text.js';

describe('fileToText (r4-api-documents-file-upload T1.1)', () => {
  it('converts text/plain to string', async () => {
    const result = await fileToText(Buffer.from('hello world'), 'text/plain', 'test.txt');
    expect(result).toContain('hello world');
  });

  it('converts text/markdown to string', async () => {
    const result = await fileToText(Buffer.from('# Title\nparagraph text'), 'text/markdown', 'test.md');
    expect(result).toContain('paragraph text');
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
      fileToText(Buffer.from('x'), 'image/png', 'img.png'),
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
    expect(isSupportedMime('image/png')).toBe(false);
  });
});
