import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { isPassingFailure } from './ingest-recovery.js';

const coded = (code: string) => Object.assign(new Error('from the server'), { code });

describe('isPassingFailure', () => {
  it.each([
    ['the connection broke in a transaction, and the driver gives no code', new DrizzleQueryError('rollback', [], new Error('Connection terminated unexpectedly'))],
    ['the server ended the connection of a query', new DrizzleQueryError('select 1', [], coded('57P01'))],
    ['nobody answers at the address of the database', new DrizzleQueryError('begin', [], coded('ECONNREFUSED'))],
    ['the driver alone', coded('57P01')],
  ])('is true when %s', (_when, error) => {
    expect(isPassingFailure(error)).toBe(true);
  });

  it.each([
    ['a text that the database refuses', new DrizzleQueryError('insert', [], coded('22021'))],
    ['the HTTP status of another service, which starts as a code of the database', coded('400')],
    ['a plain error', new Error('stage exploded')],
  ])('is false for %s', (_what, error) => {
    expect(isPassingFailure(error)).toBe(false);
  });
});
