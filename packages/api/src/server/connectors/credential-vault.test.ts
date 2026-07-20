/**
 * M12 connector-foundation (T1.2) — credential vault tests.
 * Round-trip, tamper-detection (typed error), redaction, key-length fail-fast.
 */
import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  createCredentialVault,
  CredentialDecryptError,
  CredentialVaultConfigError,
} from './credential-vault.js';

const KEY = randomBytes(32);

describe('credential-vault (M12 T1.2)', () => {
  it('encrypt then decrypt round-trips the plaintext', () => {
    const vault = createCredentialVault(KEY);
    const secret = 'ya29.a0AfH6-refresh-token-value';
    expect(vault.decrypt(vault.encrypt(secret))).toBe(secret);
  });

  it('produces a fresh iv per encryption (no nonce reuse)', () => {
    const vault = createCredentialVault(KEY);
    const a = vault.encrypt('same');
    const b = vault.encrypt('same');
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('decrypt with a tampered tag throws a typed CredentialDecryptError', () => {
    const vault = createCredentialVault(KEY);
    const blob = vault.encrypt('token');
    const tampered = { ...blob, tag: Buffer.from(randomBytes(16)).toString('base64') };
    expect(() => vault.decrypt(tampered)).toThrow(CredentialDecryptError);
  });

  it('rejects a truncated (12-byte) auth tag — enforces the full 128-bit tag length', () => {
    // GCM accepts truncated tags by default (a 12-byte prefix of a 16-byte tag is a
    // valid 96-bit tag), which weakens forgery resistance. Pinning authTagLength=16
    // makes decrypt reject any non-16-byte tag on LENGTH grounds. (semgrep gcm-no-tag-length)
    const vault = createCredentialVault(KEY);
    const blob = vault.encrypt('super-secret-token');
    const truncated = {
      ...blob,
      tag: Buffer.from(blob.tag, 'base64').subarray(0, 12).toString('base64'),
    };
    expect(() => vault.decrypt(truncated)).toThrow(CredentialDecryptError);
  });

  it('decrypt with tampered ciphertext throws (never returns a partial string)', () => {
    const vault = createCredentialVault(KEY);
    const blob = vault.encrypt('token');
    const tampered = { ...blob, ciphertext: Buffer.from(randomBytes(24)).toString('base64') };
    expect(() => vault.decrypt(tampered)).toThrow(CredentialDecryptError);
  });

  it('redacts token-bearing fields, never logging the plaintext', () => {
    const vault = createCredentialVault(KEY);
    const out = vault.redact({
      connection_id: 'conn_1',
      refresh_token: 'ya29.secret',
      access_token: 'ya29.access',
      status: 'active',
    });
    expect(out['connection_id']).toBe('conn_1');
    expect(out['status']).toBe('active');
    expect(out['refresh_token']).toBe('[REDACTED]');
    expect(out['access_token']).toBe('[REDACTED]');
    expect(JSON.stringify(out)).not.toContain('secret');
  });

  it('rejects a wrong-length key at construction (fail-fast)', () => {
    expect(() => createCredentialVault(randomBytes(16))).toThrow(CredentialVaultConfigError);
    expect(() => createCredentialVault('deadbeef')).toThrow(CredentialVaultConfigError);
  });

  it('accepts a 64-char hex key and a 32-byte base64 key', () => {
    expect(() => createCredentialVault(randomBytes(32).toString('hex'))).not.toThrow();
    expect(() => createCredentialVault(randomBytes(32).toString('base64'))).not.toThrow();
  });
});
