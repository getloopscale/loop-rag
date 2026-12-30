/**
 * M12 connector-foundation (T1.2) — credential vault.
 *
 * AES-256-GCM encrypt-at-rest for OAuth credentials (access/refresh tokens),
 * using Node's stdlib `node:crypto` (Rule 9 — no KMS dependency; the blueprint
 * Q3 shows Superglue's KMS-less model is viable for v1). The 32-byte key comes
 * from env (`CONNECTOR_VAULT_KEY`, hex or base64). Plaintext tokens NEVER land
 * in a column or a log: persistence stores `{ciphertext, iv, tag}` and
 * `redactCredentials` masks tokens for structured logging.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md Q6
 * @see references/nango/packages/types/lib/connection/db.ts:19 (encrypted_credentials + iv + tag)
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // GCM standard nonce length
// Pin the GCM auth tag to the full 128 bits. Without this, GCM accepts truncated
// tags (a 12-byte prefix is a valid 96-bit tag), weakening forgery resistance —
// createDecipheriv would silently accept a shortened tag. (CWE-310 / semgrep gcm-no-tag-length)
const AUTH_TAG_BYTES = 16;

/** Encrypted blob persisted in the `connections` table (all base64). */
export interface EncryptedCredential {
  readonly ciphertext: string;
  readonly iv: string;
  readonly tag: string;
}

/** Thrown when the vault key is missing or not 32 bytes — fail-fast at construction. */
export class CredentialVaultConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialVaultConfigError';
  }
}

/** Thrown when decryption fails auth (tampered ciphertext/tag/iv) — never returns a partial/empty string. */
export class CredentialDecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialDecryptError';
  }
}

/**
 * What the credential of a restricted connection is bound to. A server from before that choice, as after a
 * release that was taken back, cannot open it. It would bring every file for the whole workspace (#380).
 */
export const credentialBinding = (readableBy: 'workspace' | 'source'): string | undefined =>
  readableBy === 'source' ? 'readable_by=source' : undefined;

export interface CredentialVault {
  /** With `boundTo`, only who gives the same one can decrypt it. */
  encrypt(plaintext: string, boundTo?: string): EncryptedCredential;
  decrypt(blob: EncryptedCredential, boundTo?: string): string;
  /** Mask token-bearing fields for logging — the plaintext token is never emitted. */
  redact(obj: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

/** Fields whose values are masked by `redact` (case-insensitive substring match). */
const SECRET_FIELD_HINTS = ['token', 'secret', 'password', 'credential', 'key'];

function coerceKey(key: Buffer | string): Buffer {
  if (Buffer.isBuffer(key)) {
    if (key.length !== KEY_BYTES) {
      throw new CredentialVaultConfigError(
        `CONNECTOR_VAULT_KEY must be ${KEY_BYTES} bytes; got ${key.length}`,
      );
    }
    return key;
  }
  // Accept hex (64 chars) or base64; validate the decoded length is exactly 32 bytes.
  const asHex = /^[0-9a-fA-F]{64}$/.test(key) ? Buffer.from(key, 'hex') : undefined;
  const decoded = asHex ?? Buffer.from(key, 'base64');
  if (decoded.length !== KEY_BYTES) {
    throw new CredentialVaultConfigError(
      `CONNECTOR_VAULT_KEY must decode to ${KEY_BYTES} bytes (hex or base64); got ${decoded.length}`,
    );
  }
  return decoded;
}

/**
 * Build a credential vault bound to a 32-byte key. Throws
 * `CredentialVaultConfigError` at construction if the key is malformed.
 */
export function createCredentialVault(key: Buffer | string): CredentialVault {
  const keyBuf = coerceKey(key);

  return {
    encrypt(plaintext: string, boundTo?: string): EncryptedCredential {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, keyBuf, iv, { authTagLength: AUTH_TAG_BYTES });
      if (boundTo !== undefined) cipher.setAAD(Buffer.from(boundTo, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return {
        ciphertext: ciphertext.toString('base64'),
        iv: iv.toString('base64'),
        tag: tag.toString('base64'),
      };
    },

    decrypt(blob: EncryptedCredential, boundTo?: string): string {
      try {
        const decipher = createDecipheriv(ALGORITHM, keyBuf, Buffer.from(blob.iv, 'base64'), {
          authTagLength: AUTH_TAG_BYTES,
        });
        if (boundTo !== undefined) decipher.setAAD(Buffer.from(boundTo, 'utf8'));
        decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
        const plaintext = Buffer.concat([
          decipher.update(Buffer.from(blob.ciphertext, 'base64')),
          decipher.final(),
        ]);
        return plaintext.toString('utf8');
      } catch (err) {
        // GCM auth failure (tampered ciphertext/tag/iv) throws here — surface a
        // typed error, NEVER a silent empty string (Unbreakable Rule 8).
        throw new CredentialDecryptError(
          `credential decryption failed (auth tag mismatch): ${(err as Error).message}`,
        );
      }
    },

    redact(obj: Readonly<Record<string, unknown>>): Record<string, unknown> {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        const isSecret = SECRET_FIELD_HINTS.some((h) => k.toLowerCase().includes(h));
        out[k] = isSecret && typeof v === 'string' && v.length > 0 ? '[REDACTED]' : v;
      }
      return out;
    },
  };
}
