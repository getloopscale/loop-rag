/**
 * Error hierarchy for `@usetheo/rag-sdk` (plan r4-sdk-typescript T1.2, ADR D3).
 *
 * Mirrors openai-node's status→class tree, aligned to the API's emitted statuses
 * (rc.31 global error handler: 23505→409, 23503→422, 40001/40P01→503+Retry-After).
 * Typed errors let callers `catch (e instanceof RateLimitError)`. Unbreakable Rule 8.
 */

/** Root of every error the SDK throws. */
export class RagError extends Error {
  override readonly name: string = 'RagError';
  constructor(message: string) {
    super(message);
    // Restore prototype chain across the TS->ES target downlevel so
    // `instanceof` holds for subclasses.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Shape of the parsed error body returned by the API. */
export interface ApiErrorBody {
  readonly error?: string;
  readonly message?: string;
  readonly [key: string]: unknown;
}

/** A non-2xx HTTP response. Base for all status-specific errors. */
export class RagAPIError extends RagError {
  override readonly name: string = 'RagAPIError';
  /** HTTP status code (e.g. 404). */
  readonly status: number;
  /** Response headers (carries `Retry-After` on 429/503). */
  readonly headers: Headers | undefined;
  /** Parsed error body, when available. */
  readonly body: ApiErrorBody | undefined;
  /** Machine-readable error code from the body (`error` field), when present. */
  readonly code: string | undefined;
  /** `X-Request-Id` correlation id (rc.31), when present. */
  readonly requestId: string | undefined;

  constructor(status: number, body: ApiErrorBody | undefined, headers: Headers | undefined) {
    const code = body?.error;
    const detail = body?.message ?? code ?? 'unknown error';
    super(`HTTP ${status}: ${detail}`);
    this.status = status;
    this.headers = headers;
    this.body = body;
    this.code = typeof code === 'string' ? code : undefined;
    this.requestId = headers?.get('x-request-id') ?? undefined;
  }
}

export class BadRequestError extends RagAPIError {
  override readonly name = 'BadRequestError';
}
export class AuthenticationError extends RagAPIError {
  override readonly name = 'AuthenticationError';
}
export class PermissionDeniedError extends RagAPIError {
  override readonly name = 'PermissionDeniedError';
}
export class NotFoundError extends RagAPIError {
  override readonly name = 'NotFoundError';
}
export class ConflictError extends RagAPIError {
  override readonly name = 'ConflictError';
}
export class UnprocessableEntityError extends RagAPIError {
  override readonly name = 'UnprocessableEntityError';
}
export class RateLimitError extends RagAPIError {
  override readonly name = 'RateLimitError';
}
export class InternalServerError extends RagAPIError {
  override readonly name = 'InternalServerError';
}

/**
 * An in-band failure surfaced AFTER an SSE stream opened (HTTP 200 already
 * committed; the API sends `event: error`). IS-A {@link RagAPIError} so callers
 * can `catch (e instanceof RagAPIError)` uniformly (ADR D5).
 */
export class RagStreamError extends RagAPIError {
  override readonly name = 'RagStreamError';
}

/** A transport-level failure (network down, DNS, connection reset). */
export class RagConnectionError extends RagError {
  override readonly name: string = 'RagConnectionError';
  /** The underlying transport error, when available. */
  override readonly cause: unknown;
  constructor(message = 'Connection error', cause?: unknown) {
    super(message);
    this.cause = cause;
  }
}

/** A connection that exceeded the configured/observed timeout. */
export class RagConnectionTimeoutError extends RagConnectionError {
  override readonly name = 'RagConnectionTimeoutError';
  constructor(cause?: unknown) {
    super('Connection timed out', cause);
  }
}

/** The caller aborted the request via an `AbortSignal`. */
export class RagUserAbortError extends RagError {
  override readonly name: string = 'RagUserAbortError';
  constructor() {
    super('Request was aborted');
  }
}

/**
 * Build the matching `RagAPIError` subclass from an HTTP status (ADR D3).
 * Unknown statuses fall back to the base `RagAPIError`.
 */
export function errorFromResponse(
  status: number,
  body: ApiErrorBody | undefined,
  headers: Headers | undefined,
): RagAPIError {
  switch (status) {
    case 400:
      return new BadRequestError(status, body, headers);
    case 401:
      return new AuthenticationError(status, body, headers);
    case 403:
      return new PermissionDeniedError(status, body, headers);
    case 404:
      return new NotFoundError(status, body, headers);
    case 409:
      return new ConflictError(status, body, headers);
    case 422:
      return new UnprocessableEntityError(status, body, headers);
    case 429:
      return new RateLimitError(status, body, headers);
    default:
      if (status >= 500) return new InternalServerError(status, body, headers);
      return new RagAPIError(status, body, headers);
  }
}
