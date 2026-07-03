/**
 * M12 connector-foundation (T2.1) — Connector port + Google Drive descriptor tests.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { googleDriveDescriptor, notionDescriptor } from './connector.js';

describe('connector port + Google Drive descriptor (M12 T2.1)', () => {
  it('requests offline access + consent so Google issues a refresh_token (EC-4)', () => {
    expect(googleDriveDescriptor.authorizeParams.accessType).toBe('offline');
    expect(googleDriveDescriptor.authorizeParams.prompt).toBe('consent');
  });

  // M13 — Notion descriptor: OAuth2, online access (no refresh_token), no default scopes.
  it('declares the Notion OAuth2 endpoints with online access (no refresh_token issued)', () => {
    expect(notionDescriptor.providerId).toBe('notion');
    expect(notionDescriptor.authMode).toBe('oauth2');
    expect(notionDescriptor.authorizationUrl).toContain('api.notion.com');
    expect(notionDescriptor.tokenUrl).toContain('api.notion.com');
    expect(notionDescriptor.authorizeParams.accessType).toBe('online');
    expect(notionDescriptor.defaultScopes).toHaveLength(0);
  });

  it('declares the OAuth2 endpoints + a Drive read scope', () => {
    expect(googleDriveDescriptor.authMode).toBe('oauth2');
    expect(googleDriveDescriptor.authorizationUrl).toContain('accounts.google.com');
    expect(googleDriveDescriptor.tokenUrl).toContain('oauth2.googleapis.com/token');
    expect(googleDriveDescriptor.defaultScopes.some((s) => s.includes('drive'))).toBe(true);
  });

  it('keeps the domain free of a provider SDK import (DIP boundary)', () => {
    // The domain connector.ts MUST NOT import googleapis / google-auth-library.
    const src = readFileSync(new URL('./connector.ts', import.meta.url), 'utf8');
    expect(src).not.toContain("from 'googleapis'");
    expect(src).not.toContain("from 'google-auth-library'");
  });
});
