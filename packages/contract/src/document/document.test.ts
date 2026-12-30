import { describe, expect, it } from 'vitest';
import { makeId } from '../_shared/id.js';
import {
  CreateDocumentFromUrlParamsSchema,
  CreateDocumentRawParamsSchema,
  PatchDocumentMetadataParamsSchema,
} from './create-document-params.js';
import { DocumentSchema, DocumentSourceSchema } from './document.js';
import { DocumentStatusSchema } from './document-status.js';
import { MediaModeParamSchema, ModeSchema } from './mode.js';

const baseRow = (overrides: Record<string, unknown> = {}) => ({
  id: makeId('doc'),
  workspace_id: 'default',
  collection_id: 'col_docs',
  sha256_hash: '',
  idempotency_key: null,
  status: 'pending',
  name: 'sample.pdf',
  external_id: null,
  version: 1,
  metadata: {},
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  source_type: 'raw',
  source_uri: null,
  ...overrides,
});

describe('DocumentStatusSchema (D5 — 4 public states)', () => {
  it.each([['pending'], ['processing'], ['ready'], ['failed']])('accepts %s', (s) => {
    expect(DocumentStatusSchema.safeParse(s).success).toBe(true);
  });
  it('rejects internal states like partitioning, indexed', () => {
    expect(DocumentStatusSchema.safeParse('partitioning').success).toBe(false);
    expect(DocumentStatusSchema.safeParse('indexed').success).toBe(false);
  });
});

describe('DocumentSourceSchema (D11 — discriminated union)', () => {
  it('accepts raw+null', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'raw', source_uri: null }).success,
    ).toBe(true);
  });
  it('accepts url+url', () => {
    expect(
      DocumentSourceSchema.safeParse({
        source_type: 'url',
        source_uri: 'https://example.com/x',
      }).success,
    ).toBe(true);
  });
  it('REJECTS url+null (EC-4 MUST FIX)', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'url', source_uri: null }).success,
    ).toBe(false);
  });
  it('REJECTS raw+uri (no URI allowed for raw)', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'raw', source_uri: 'http://x' }).success,
    ).toBe(false);
  });
  it('accepts upload+null or upload+uri', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'upload', source_uri: null }).success,
    ).toBe(true);
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'upload', source_uri: 's3://bucket/key' })
        .success,
    ).toBe(true);
  });

  it('accepts wiki+null (Open Wiki T1.1)', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'wiki', source_uri: null }).success,
    ).toBe(true);
  });
  it('REJECTS wiki+uri (no URI allowed for wiki)', () => {
    expect(
      DocumentSourceSchema.safeParse({ source_type: 'wiki', source_uri: 'http://x' }).success,
    ).toBe(false);
  });
});

describe('ModeSchema', () => {
  it.each([['hi_res'], ['fast'], ['agentic_ocr']])('accepts string form %s', (m) => {
    expect(ModeSchema.safeParse(m).success).toBe(true);
  });
  it('accepts object form', () => {
    expect(ModeSchema.safeParse({ static: 'fast', audio: true }).success).toBe(true);
  });
  it('rejects unknown string mode', () => {
    expect(ModeSchema.safeParse('turbo').success).toBe(false);
  });
  it('MediaModeParamSchema rejects unknown keys (EC-18 cross-ref — strict)', () => {
    expect(MediaModeParamSchema.safeParse({ static: 'fast', extra: 1 }).success).toBe(false);
  });
});

describe('CreateDocumentRawParamsSchema', () => {
  it('requires content', () => {
    expect(CreateDocumentRawParamsSchema.safeParse({}).success).toBe(false);
    expect(CreateDocumentRawParamsSchema.safeParse({ content: 'hello' }).success).toBe(true);
  });
});

describe('CreateDocumentFromUrlParamsSchema', () => {
  it('requires url', () => {
    expect(CreateDocumentFromUrlParamsSchema.safeParse({ url: 'not-a-url' }).success).toBe(false);
    expect(
      CreateDocumentFromUrlParamsSchema.safeParse({ url: 'https://example.com/doc.pdf' }).success,
    ).toBe(true);
  });
});

describe('PatchDocumentMetadataParamsSchema', () => {
  it('rejects reserved metadata keys', () => {
    expect(
      PatchDocumentMetadataParamsSchema.safeParse({
        metadata: { document_id: 'oops' },
      }).success,
    ).toBe(false);
  });
  it('rejects keys starting with $ (EC-5 cross-ref)', () => {
    expect(
      PatchDocumentMetadataParamsSchema.safeParse({ metadata: { $foo: 1 } }).success,
    ).toBe(false);
  });
});

describe('DocumentSchema', () => {
  it('round-trips a raw doc', () => {
    expect(DocumentSchema.safeParse(baseRow()).success).toBe(true);
  });
  it('round-trips a url doc', () => {
    const row = baseRow({ source_type: 'url', source_uri: 'https://example.com/doc.pdf' });
    expect(DocumentSchema.safeParse(row).success).toBe(true);
  });
  it('rejects doc with url source_type but null source_uri (D11)', () => {
    const row = baseRow({ source_type: 'url', source_uri: null });
    expect(DocumentSchema.safeParse(row).success).toBe(false);
  });
});
