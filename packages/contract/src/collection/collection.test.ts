import { describe, expect, it } from 'vitest';
import { CollectionNameSchema, CollectionSchema } from './collection.js';
import {
  CreateCollectionParamsSchema,
  UpdateCollectionParamsSchema,
} from './create-collection-params.js';
import { makeId } from '../_shared/id.js';

describe('CollectionNameSchema', () => {
  it.each([['foo'], ['my-collection'], ['my_collection'], ['a1b2'], ['x']])(
    'accepts valid name "%s"',
    (n) => {
      expect(CollectionNameSchema.safeParse(n).success).toBe(true);
    },
  );

  it('rejects uppercase', () => {
    expect(CollectionNameSchema.safeParse('FOO').success).toBe(false);
  });
  it('rejects spaces', () => {
    expect(CollectionNameSchema.safeParse('my collection').success).toBe(false);
  });
  it.each([['-foo'], ['foo-'], ['-foo-']])('rejects leading/trailing dash "%s" (EC-16)', (n) => {
    expect(CollectionNameSchema.safeParse(n).success).toBe(false);
  });
  it('rejects > 64 chars', () => {
    expect(CollectionNameSchema.safeParse('a'.repeat(65)).success).toBe(false);
  });
});

describe('CreateCollectionParamsSchema', () => {
  it('requires only name', () => {
    expect(CreateCollectionParamsSchema.safeParse({ name: 'docs' }).success).toBe(true);
  });
  it.each(['context_aware', 'metadata_schema', 'pages_hosted_limit_monthly'])('refuses %s, which the server refuses', (field) => {
    expect(CreateCollectionParamsSchema.safeParse({ name: 'docs', [field]: null }).success).toBe(false);
  });
});

describe('UpdateCollectionParamsSchema', () => {
  it('accepts a new name, description and metadata', () => {
    expect(
      UpdateCollectionParamsSchema.safeParse({ name: 'new-name', description: null, metadata: { team: 'a' } }).success,
    ).toBe(true);
  });
  it('refuses other fields', () => {
    expect(UpdateCollectionParamsSchema.safeParse({ context_aware: true }).success).toBe(false);
  });
});

describe('CollectionSchema', () => {
  it('round-trips a valid Collection row', () => {
    const collection = {
      id: makeId('col'),
      name: 'support-docs',
      description: 'Customer support knowledge base',
      is_default: false,
      context_aware: true,
      metadata_schema: null,
      limits: {},
      limit_exceeded_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(CollectionSchema.safeParse(collection).success).toBe(true);
  });

  it('id must match col_ prefix', () => {
    const bad = {
      id: makeId('doc'),
      name: 'x',
      description: null,
      is_default: false,
      context_aware: false,
      metadata_schema: null,
      limits: {},
      limit_exceeded_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    expect(CollectionSchema.safeParse(bad).success).toBe(false);
  });
});
