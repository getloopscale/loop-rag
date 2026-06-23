import { describe, expect, it } from 'vitest';

import {
  AuthenticationError,
  BadRequestError,
  ConflictError,
  errorFromResponse,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RagAPIError,
  RateLimitError,
  UnprocessableEntityError,
} from './errors.js';

describe('errorFromResponse (T1.2, ADR D3)', () => {
  it('test_factory_maps_each_status_to_its_subclass', () => {
    const cases: readonly [number, new (...a: never[]) => RagAPIError][] = [
      [400, BadRequestError],
      [401, AuthenticationError],
      [403, PermissionDeniedError],
      [404, NotFoundError],
      [409, ConflictError],
      [422, UnprocessableEntityError],
      [429, RateLimitError],
      [500, InternalServerError],
      [503, InternalServerError],
    ];
    for (const [status, ctor] of cases) {
      const err = errorFromResponse(status, { error: 'x' }, undefined);
      expect(err, `status ${status}`).toBeInstanceOf(ctor);
      expect(err.status).toBe(status);
    }
  });

  it('test_unknown_status_falls_back_to_base_apierror', () => {
    const err = errorFromResponse(418, { error: 'teapot' }, undefined);
    expect(err).toBeInstanceOf(RagAPIError);
    expect(err.constructor.name).toBe('RagAPIError');
    expect(err.code).toBe('teapot');
  });

  it('test_all_subclasses_are_instanceof_ragapierror', () => {
    expect(errorFromResponse(404, undefined, undefined)).toBeInstanceOf(RagAPIError);
    expect(errorFromResponse(429, undefined, undefined)).toBeInstanceOf(RagAPIError);
  });

  it('test_ratelimit_error_exposes_retry_after', () => {
    const headers = new Headers({ 'retry-after': '2', 'x-request-id': 'req_1' });
    const err = errorFromResponse(429, { error: 'rate_limited' }, headers);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.headers?.get('retry-after')).toBe('2');
    expect(err.requestId).toBe('req_1');
  });
});
