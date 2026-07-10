/**
 * ROADMAP-v4 M1 (review-fix) — `extractBody` unit tests. This is load-bearing MIME logic
 * (not thin glue): a non-recursive search returned an empty body for nested multipart
 * (email-with-attachment). These tests pin the recursive extraction directly.
 */
import { describe, expect, it } from 'vitest';

import { extractBody } from './gmail-client.js';

/** base64url-encode a UTF-8 string (Gmail body encoding). */
function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64url');
}

describe('gmail-client extractBody (M1 review-fix)', () => {
  it('test_extractBody_prefers_text_plain_at_top_level', () => {
    const payload = {
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: b64('plain body') } },
        { mimeType: 'text/html', body: { data: b64('<p>html body</p>') } },
      ],
    };
    expect(extractBody(payload)).toEqual({ body: 'plain body', bodyIsHtml: false });
  });

  it('test_extractBody_recurses_into_nested_multipart_with_attachment', () => {
    // multipart/mixed [ multipart/alternative [text/plain, text/html], application/pdf ]
    const payload = {
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: b64('the real message') } },
            { mimeType: 'text/html', body: { data: b64('<p>the real message</p>') } },
          ],
        },
        { mimeType: 'application/pdf', filename: 'a.pdf', body: { attachmentId: 'x' } },
      ],
    };
    // Before the fix this returned an empty body — now it recurses one level down.
    expect(extractBody(payload)).toEqual({ body: 'the real message', bodyIsHtml: false });
  });

  it('test_extractBody_falls_back_to_html_when_no_plain', () => {
    const payload = {
      mimeType: 'multipart/mixed',
      parts: [{ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b64('<b>only html</b>') } }] }],
    };
    expect(extractBody(payload)).toEqual({ body: '<b>only html</b>', bodyIsHtml: true });
  });

  it('test_extractBody_single_part_message', () => {
    const payload = { mimeType: 'text/plain', body: { data: b64('single part') } };
    expect(extractBody(payload)).toEqual({ body: 'single part', bodyIsHtml: false });
  });

  it('test_extractBody_empty_when_no_text_parts', () => {
    const payload = { mimeType: 'application/pdf', body: { attachmentId: 'x' } };
    expect(extractBody(payload)).toEqual({ body: '', bodyIsHtml: false });
  });
});
