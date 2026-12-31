import { describe, expect, it } from 'vitest';

import { pgErrorCode } from './pg-errors.js';

import { mapPgError } from './pg-error-http.js';

describe('pgErrorCode (T0.1)', () => {
  it('test_pgErrorCode_extracts_code_from_wrapped_error', () => {
    expect(pgErrorCode({ code: '23505' })).toBe('23505');
    expect(pgErrorCode({ cause: { code: '23503' } })).toBe('23503'); // Drizzle-wrapped
    expect(pgErrorCode(new Error('plain'))).toBeUndefined();
    expect(pgErrorCode(undefined)).toBeUndefined();
  });
});

describe('mapPgError (T0.1)', () => {
  it('test_mapPgError_23505_to_409', () => {
    const m = mapPgError({ code: '23505' });
    expect(m?.status).toBe(409);
    expect(m?.body).toMatchObject({ error: 'conflict' });
  });

  it('test_mapPgError_23503_to_422', () => {
    const m = mapPgError({ code: '23503' });
    expect(m?.status).toBe(422);
    expect(m?.body).toMatchObject({ error: 'foreign_key_violation' });
  });

  it('test_mapPgError_40001_and_40P01_to_503_with_retry_after', () => {
    for (const code of ['40001', '40P01']) {
      const m = mapPgError({ code });
      expect(m?.status).toBe(503);
      expect(m?.body).toMatchObject({ error: 'transient_db_error' });
      expect(m?.headers?.['Retry-After']).toBe('1');
    }
  });

  it('asks to try again when the connection to the database breaks', () => {
    for (const code of ['08006', '53300', '57P01', '57P03']) {
      expect(mapPgError({ cause: { code } }), code).toMatchObject({ status: 503, headers: { 'Retry-After': '1' } });
    }
    expect(mapPgError({ code: '57014' }), 'a query that took too long').toBeNull();
  });

  it('knows a broken connection also when the driver gives it no code', () => {
    const messages = [
      'Connection terminated unexpectedly',
      'Client has encountered a connection error and is not queryable',
      'Connection terminated due to connection timeout',
      'timeout exceeded when trying to connect',
    ];
    for (const message of messages) {
      const wrapped = new Error('Failed query: select 1', { cause: new Error(message) });
      expect(mapPgError(wrapped), message).toMatchObject({ status: 503, headers: { 'Retry-After': '1' } });
    }
  });

  it('knows that nobody answers at the address of the database, and does not take another service for it', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' });
    const query = Object.assign(new Error('Failed query: select 1', { cause: refused }), { query: 'select 1' });
    expect(mapPgError(query)).toMatchObject({ status: 503 });
    expect(mapPgError(new Error('the storage failed', { cause: refused }))).toBeNull();
  });

  it('test_mapPgError_unknown_code_and_non_pg_returns_null', () => {
    expect(mapPgError({ code: '22P02' })).toBeNull(); // invalid_text_representation — not mapped
    expect(mapPgError(new Error('boom'))).toBeNull();
    expect(mapPgError(undefined)).toBeNull();
  });

  it('test_mapPgError_unwraps_drizzle_cause_chain', () => {
    // a Drizzle-wrapped 23505 still maps to 409 (reuses unwrapPgError)
    const m = mapPgError({ cause: { cause: { code: '23505' } } });
    expect(m?.status).toBe(409);
  });
});
