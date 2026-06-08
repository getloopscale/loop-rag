/**
 * R4.1.6 T1.1 — webhook signing helpers (HMAC-SHA256 + verify + replay window).
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (SHA 9724c040...)
 * Blueprint: knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q6
 *
 * Adopts Inngest's HMAC-SHA256 scheme verbatim per ADR D1:
 * - Sign: HMAC-SHA256 of `body_bytes || ts_str` with per-endpoint secret
 * - Header format: `t=<unix_seconds>&s=<hex_signature>` (URLSearchParams)
 * - Verify: parse header, ±5min Math.abs replay window, constant-time compare
 * - EC-3 absorbed: length guard BEFORE `timingSafeEqual` (RangeError-safe)
 *
 * Per ADR D4: ZERO new runtime deps — node:crypto only (no hash.js / canonicalize).
 * Body is signed as RAW BYTES (no canonicalization) — consumer verifies against
 * the exact bytes received from the request stream.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const REPLAY_WINDOW_SECONDS = 300; // ±5 min — matches Inngest (`InngestCommHandler.ts:2782`)
const SHA256_HEX_LENGTH = 64; // 32 bytes → 64 hex chars
const HEX_RE = /^[0-9a-f]+$/;

/**
 * Sign a webhook body with HMAC-SHA256 over `body || ts_str`.
 *
 * @returns header value in the format `t=<unix_seconds>&s=<hex_signature>`
 */
export function signWebhookBody(secret: string, body: Buffer, tsSeconds: number): string {
  const tsStr = String(tsSeconds);
  const mac = createHmac('sha256', secret).update(body).update(tsStr).digest('hex');
  return `t=${tsStr}&s=${mac}`;
}

/**
 * Verify a webhook signature.
 *
 * Returns `{valid: true}` ONLY when ALL of:
 *  - the header is a well-formed `t=<int>&s=<64-hex>`
 *  - `Math.abs(now - ts)` ≤ 300 seconds (replay window — both ends per EC-7)
 *  - the recomputed HMAC matches in constant time
 *
 * Adversarial inputs return `{valid: false, reason: 'malformed' | 'expired' | 'mismatch'}` —
 * never throw. EC-3 absorbed: length guard BEFORE `timingSafeEqual` avoids
 * the `RangeError: Input buffers must have the same byte length`.
 */
export type VerifyResult =
  | { valid: true }
  | { valid: false; reason: 'malformed' | 'expired' | 'mismatch' };

export function verifyWebhookSignature(
  secret: string,
  body: Buffer,
  header: string,
  nowSeconds: number,
): VerifyResult {
  const params = new URLSearchParams(header);
  const tsParam = params.get('t');
  const sigParam = params.get('s');
  if (tsParam === null || sigParam === null || tsParam === '' || sigParam === '') {
    return { valid: false, reason: 'malformed' };
  }

  const ts = Number.parseInt(tsParam, 10);
  if (!Number.isFinite(ts) || String(ts) !== tsParam) {
    return { valid: false, reason: 'malformed' };
  }

  // EC-3 absorption: explicit length + hex-shape guard BEFORE timingSafeEqual.
  // Buffer.from(<non-hex>, 'hex') silently skips invalid chars producing a
  // shorter buffer — would cause a length mismatch + RangeError on compare.
  if (sigParam.length !== SHA256_HEX_LENGTH || !HEX_RE.test(sigParam)) {
    return { valid: false, reason: 'malformed' };
  }

  // EC-7: Math.abs clamps both ends — protects against future-skewed `t`
  // that would otherwise grant unbounded replay window forward in time.
  if (Math.abs(nowSeconds - ts) > REPLAY_WINDOW_SECONDS) {
    return { valid: false, reason: 'expired' };
  }

  const expected = createHmac('sha256', secret).update(body).update(tsParam).digest();
  const received = Buffer.from(sigParam, 'hex');
  // Length already guaranteed equal by guards above; timingSafeEqual is safe.
  if (!timingSafeEqual(expected, received)) {
    return { valid: false, reason: 'mismatch' };
  }
  return { valid: true };
}
