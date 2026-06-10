/**
 * R4.1.6 T1.1 — unit tests for webhook-signing helpers.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (SHA 9724c040...)
 * Blueprint: knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q6
 *
 * Adopts Inngest's HMAC-SHA256 scheme verbatim per ADR D1:
 * - Sign: HMAC-SHA256 of `body_bytes || ts_str` with per-endpoint secret
 * - Header format: `t=<unix_seconds>&s=<hex_signature>` (URLSearchParams)
 * - Verify: parse header, ±5min Math.abs replay window, constant-time compare
 * - EC-3 absorbed: timingSafeEqual length guard BEFORE invocation (RangeError-safe)
 *
 * Adversarial inputs MUST return {valid: false, reason: ...} — never throw.
 */
import { describe, expect, it } from 'vitest';

import { signWebhookBody, verifyWebhookSignature } from './webhook-signing.js';

const SECRET = 'wh-secret-test-1234567890';
const TS = 1_700_000_000; // 2023-11-14T22:13:20Z
const BODY = Buffer.from('{"event_id":"evt_x","event_type":"document.created"}', 'utf8');

describe('signWebhookBody (R4.1.6 T1.1 / ADR D1)', () => {
  it('produces a header in the format t=<unix>&s=<64-hex>', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    expect(sig).toMatch(/^t=1700000000&s=[0-9a-f]{64}$/);
  });

  it('is deterministic for the same (secret, body, ts) triple', () => {
    const sig1 = signWebhookBody(SECRET, BODY, TS);
    const sig2 = signWebhookBody(SECRET, BODY, TS);
    expect(sig1).toBe(sig2);
  });

  it('changes when secret changes (sanity — HMAC key sensitivity)', () => {
    const a = signWebhookBody(SECRET, BODY, TS);
    const b = signWebhookBody('different-secret', BODY, TS);
    expect(a).not.toBe(b);
  });

  it('changes when body changes (sanity — message sensitivity)', () => {
    const a = signWebhookBody(SECRET, BODY, TS);
    const b = signWebhookBody(SECRET, Buffer.from('{"event_id":"evt_y"}', 'utf8'), TS);
    expect(a).not.toBe(b);
  });

  it('changes when ts changes (sanity — timestamp binding)', () => {
    const a = signWebhookBody(SECRET, BODY, TS);
    const b = signWebhookBody(SECRET, BODY, TS + 1);
    expect(a).not.toBe(b);
  });
});

describe('verifyWebhookSignature (R4.1.6 T1.1 / ADR D1 / EC-3 absorbed)', () => {
  it('returns valid for a freshly-signed payload (roundtrip)', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    const result = verifyWebhookSignature(SECRET, BODY, sig, TS);
    expect(result).toEqual({ valid: true });
  });

  it('returns reason=mismatch for wrong secret', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    const result = verifyWebhookSignature('wrong-secret', BODY, sig, TS);
    expect(result).toEqual({ valid: false, reason: 'mismatch' });
  });

  it('returns reason=mismatch for tampered body', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    const tampered = Buffer.from('{"event_id":"evt_TAMPERED"}', 'utf8');
    const result = verifyWebhookSignature(SECRET, tampered, sig, TS);
    expect(result).toEqual({ valid: false, reason: 'mismatch' });
  });

  it('returns reason=expired when now is >5 min after ts (replay-past)', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    const result = verifyWebhookSignature(SECRET, BODY, sig, TS + 301);
    expect(result).toEqual({ valid: false, reason: 'expired' });
  });

  it('returns reason=expired when now is >5 min BEFORE ts (clock-skew/future) — Math.abs clamp', () => {
    // Critical: a malicious sender forging a future timestamp must NOT bypass
    // the replay window. The Math.abs clamp in verify guarantees both ends.
    const sig = signWebhookBody(SECRET, BODY, TS);
    const result = verifyWebhookSignature(SECRET, BODY, sig, TS - 301);
    expect(result).toEqual({ valid: false, reason: 'expired' });
  });

  it('accepts the boundary case (exactly 300s drift)', () => {
    const sig = signWebhookBody(SECRET, BODY, TS);
    expect(verifyWebhookSignature(SECRET, BODY, sig, TS + 300)).toEqual({ valid: true });
    expect(verifyWebhookSignature(SECRET, BODY, sig, TS - 300)).toEqual({ valid: true });
  });

  it('returns reason=malformed when header has no t= or s=', () => {
    expect(verifyWebhookSignature(SECRET, BODY, 'not-a-valid-header', TS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(verifyWebhookSignature(SECRET, BODY, 't=', TS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(verifyWebhookSignature(SECRET, BODY, 's=deadbeef', TS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('returns reason=malformed when t= is not a valid integer', () => {
    expect(verifyWebhookSignature(SECRET, BODY, 't=NotANumber&s=' + 'a'.repeat(64), TS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('returns reason=malformed when s= is wrong length (EC-3 — timingSafeEqual would throw)', () => {
    // s= shorter than 64 hex (32 bytes) would cause `timingSafeEqual` to
    // throw RangeError if not guarded. EC-3 absorption requires explicit
    // length check BEFORE the constant-time compare.
    const result = verifyWebhookSignature(SECRET, BODY, `t=${TS}&s=deadbeef`, TS);
    expect(result).toEqual({ valid: false, reason: 'malformed' });
  });

  it('returns reason=malformed when s= is non-hex (Buffer.from hex skips invalid chars silently — guard)', () => {
    const result = verifyWebhookSignature(SECRET, BODY, `t=${TS}&s=` + 'z'.repeat(64), TS);
    expect(result).toEqual({ valid: false, reason: 'malformed' });
  });

  it('handles empty body correctly (sign + verify roundtrip)', () => {
    const sig = signWebhookBody(SECRET, Buffer.alloc(0), TS);
    expect(verifyWebhookSignature(SECRET, Buffer.alloc(0), sig, TS)).toEqual({ valid: true });
  });
});
