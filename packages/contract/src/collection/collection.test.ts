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
  it('context_aware is optional (omitted → undefined; #95: not forced onto clients)', () => {
    // #95: the server's strict POST /v1/collections rejects an unexpected `context_aware`,
    // so the contract no longer forces clients to send it — omitting it yields undefined.
    expect(CreateCollectionParamsSchema.parse({ name: 'docs' }).context_aware).toBeUndefined();
    // An explicit value still round-trips.
    expect(CreateCollectionParamsSchema.parse({ name: 'docs', context_aware: true }).context_aware).toBe(true);
  });
  it('accepts limits', () => {
    expect(
      CreateCollectionParamsSchema.safeParse({
        name: 'docs',
        pages_hosted_limit_monthly: 1000,
        pages_processed_limit_max: 5000,
      }).success,
    ).toBe(true);
  });
});

describe('UpdateCollectionParamsSchema (strict mode)', () => {
  it('accepts known fields', () => {
    expect(
      UpdateCollectionParamsSchema.safeParse({ description: 'new desc' }).success,
    ).toBe(true);
  });
  it('rejects unknown keys (strict)', () => {
    expect(
      UpdateCollectionParamsSchema.safeParse({ name: 'cannot-rename' }).success,
    ).toBe(false);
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
