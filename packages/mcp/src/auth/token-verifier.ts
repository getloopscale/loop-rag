/**
 * Access-token validation for the MCP resource server (LoopScale MCP contract,
 * getloopscale/loop-runtime#477 step 6), built on `jose` — no hand-rolled JWT parsing.
 *
 * Every rule below is checked on every request:
 *   - protected header: `alg` is exactly RS256 (so `none` and HS* never reach a
 *     key), `kid` is present, `typ` is absent, `JWT` or `at+jwt`;
 *   - signature against the issuer's JWKS, cached and refetched on an unknown
 *     `kid` at most once per cooldown window;
 *   - `iss` equals the configured issuer exactly, `aud` contains this resource,
 *     `exp`/`nbf` hold with at most 60 s of leeway;
 *   - `tenant_id` is present, non-empty and a workspace identifier; `sub` is present.
 *
 * A JWKS that cannot be fetched fails CLOSED with a distinct error, so the
 * transport can answer 503 rather than blame the caller's token.
 */
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  errors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';

/** Who a validated token speaks for. */
export interface TokenIdentity {
  readonly tenantId: string;
  readonly subject: string;
  readonly accountId?: string;
  readonly scopes: readonly string[];
}

export interface TokenVerifier {
  /** Resolves the identity of a valid token; rejects with InvalidTokenError or TokenVerifierUnavailableError. */
  verify(token: string): Promise<TokenIdentity>;
}

/** The token is not acceptable. `reason` is safe to log: it never contains the token. */
export class InvalidTokenError extends Error {
  constructor(readonly reason: string) {
    super(`invalid access token: ${reason}`);
    this.name = 'InvalidTokenError';
  }
}

/** The token could not be checked (the key set is unreachable or malformed). Fail closed. */
export class TokenVerifierUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`access token could not be verified: ${reason}`);
    this.name = 'TokenVerifierUnavailableError';
  }
}

export interface TokenVerifierConfig {
  readonly issuer: string;
  readonly resource: string;
  readonly jwksUri: string;
}

const ALLOWED_ALG = 'RS256';
const ALLOWED_TYP = new Set(['jwt', 'at+jwt', 'application/at+jwt']);
const CLOCK_TOLERANCE_SECONDS = 60;
/** Same shape looprag accepts for a workspace id anywhere else (admin mint). */
const TENANT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** jose error codes that describe the TOKEN; anything else means we could not check it. */
const TOKEN_ERROR_CODES = new Set([
  'ERR_JWT_EXPIRED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_INVALID',
  'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWKS_NO_MATCHING_KEY',
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
  'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JOSE_NOT_SUPPORTED',
]);

function checkHeader(token: string): void {
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    throw new InvalidTokenError('malformed token');
  }
  if (header.alg !== ALLOWED_ALG) {
    throw new InvalidTokenError(`alg '${String(header.alg)}' is not allowed`);
  }
  if (typeof header.kid !== 'string' || header.kid === '') {
    throw new InvalidTokenError('kid is required');
  }
  if (header.typ !== undefined && !ALLOWED_TYP.has(header.typ.toLowerCase())) {
    throw new InvalidTokenError(`typ '${header.typ}' is not allowed`);
  }
}

function describeJoseError(err: errors.JOSEError): string {
  if (err instanceof errors.JWTClaimValidationFailed) return `${err.claim} ${err.reason}`;
  if (err instanceof errors.JWTExpired) return 'exp is in the past';
  return err.code;
}

function scopesOf(payload: JWTPayload): readonly string[] {
  const scope = payload['scope'];
  if (typeof scope === 'string') return scope.split(' ').filter((s) => s.length > 0);
  const scp = payload['scp'];
  if (Array.isArray(scp)) return scp.filter((s): s is string => typeof s === 'string');
  return [];
}

function identityOf(payload: JWTPayload): TokenIdentity {
  const tenantId = payload['tenant_id'];
  if (typeof tenantId !== 'string' || tenantId === '') {
    throw new InvalidTokenError('tenant_id is required');
  }
  if (!TENANT_ID_RE.test(tenantId)) {
    throw new InvalidTokenError('tenant_id is not a valid workspace identifier');
  }
  if (typeof payload.sub !== 'string' || payload.sub === '') {
    throw new InvalidTokenError('sub is required');
  }
  const accountId = payload['account_id'];
  return {
    tenantId,
    subject: payload.sub,
    ...(typeof accountId === 'string' && accountId !== '' ? { accountId } : {}),
    scopes: scopesOf(payload),
  };
}

/**
 * Builds a verifier bound to one issuer, one resource and one JWKS. `keys` is an
 * injection seam; by default the JWKS is fetched remotely and cached.
 */
export function createTokenVerifier(cfg: TokenVerifierConfig, keys?: JWTVerifyGetKey): TokenVerifier {
  const getKey =
    keys ??
    createRemoteJWKSet(new URL(cfg.jwksUri), {
      timeoutDuration: 5_000,
      // An unknown kid triggers a refetch at most once per window (rate limit).
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });

  return {
    async verify(token: string): Promise<TokenIdentity> {
      checkHeader(token);
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, getKey, {
          issuer: cfg.issuer,
          audience: cfg.resource,
          algorithms: [ALLOWED_ALG],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          requiredClaims: ['exp'],
        }));
      } catch (err) {
        if (err instanceof errors.JOSEError && TOKEN_ERROR_CODES.has(err.code)) {
          throw new InvalidTokenError(describeJoseError(err));
        }
        const reason = err instanceof errors.JOSEError ? err.code : err instanceof Error ? err.name : 'unknown';
        throw new TokenVerifierUnavailableError(reason);
      }
      return identityOf(payload);
    },
  };
}
