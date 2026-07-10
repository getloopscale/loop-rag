/**
 * M12 connector-foundation (T2.1) — Connector port + Google Drive descriptor tests.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { atlassianDescriptor, boxDescriptor, dropboxDescriptor, githubDescriptor, gmailDescriptor, googleDriveDescriptor, microsoft365Descriptor, notionDescriptor, s3Descriptor, salesforceDescriptor, slackDescriptor, webDescriptor, zendeskDescriptor } from './connector.js';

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

  // M14 (T1.1 AC-3) — Microsoft 365 descriptor: Entra OAuth2 endpoints + offline
  // access (issues a refresh_token) + the Files/Sites read scopes.
  it('declares the Microsoft 365 Entra endpoints with offline access + Files/Sites read scopes', () => {
    expect(microsoft365Descriptor.providerId).toBe('microsoft-365');
    expect(microsoft365Descriptor.authMode).toBe('oauth2');
    expect(microsoft365Descriptor.authorizationUrl).toContain('login.microsoftonline.com');
    expect(microsoft365Descriptor.tokenUrl).toContain('login.microsoftonline.com');
    expect(microsoft365Descriptor.authorizeParams.accessType).toBe('offline');
    expect(microsoft365Descriptor.defaultScopes).toContain('offline_access');
    expect(microsoft365Descriptor.defaultScopes).toContain('Files.Read.All');
    expect(microsoft365Descriptor.defaultScopes).toContain('Sites.Read.All');
  });

  // M15 (T1.1) — S3 descriptor: the NON-OAuth (api-key) auth axis. No OAuth endpoints.
  it('test_s3_descriptor_declares_api_key_auth_no_oauth_endpoints', () => {
    expect(s3Descriptor.providerId).toBe('s3');
    expect(s3Descriptor.authMode).toBe('api-key');
    // S3 has no OAuth flow — no authorize/token endpoints, no scopes.
    expect(s3Descriptor.authorizationUrl).toBe('');
    expect(s3Descriptor.tokenUrl).toBe('');
    expect(s3Descriptor.defaultScopes).toHaveLength(0);
  });

  // M16 (T1.1) — Web-crawler descriptor: the NO-AUTH (none) axis. No OAuth, no credential.
  it('test_web_descriptor_declares_none_auth_no_endpoints', () => {
    expect(webDescriptor.providerId).toBe('web');
    expect(webDescriptor.authMode).toBe('none');
    // Web crawling has no OAuth flow and no stored credential.
    expect(webDescriptor.authorizationUrl).toBe('');
    expect(webDescriptor.tokenUrl).toBe('');
    expect(webDescriptor.defaultScopes).toHaveLength(0);
  });

  // M17 (T1.1) — Slack descriptor: OAuth2 with a long-lived bot token (no refresh, like Notion).
  it('test_slack_descriptor_declares_oauth2_no_refresh', () => {
    expect(slackDescriptor.providerId).toBe('slack');
    expect(slackDescriptor.authMode).toBe('oauth2');
    expect(slackDescriptor.authorizationUrl).toContain('slack.com');
    expect(slackDescriptor.tokenUrl).toContain('slack.com');
    // long-lived bot token, no refresh_token (online access — same axis as Notion).
    expect(slackDescriptor.authorizeParams.accessType).toBe('online');
    expect(slackDescriptor.defaultScopes).toContain('channels:history');
  });

  // ROADMAP-v4 M0 (T1.1) — Dropbox descriptor: OAuth2-refresh axis (token_access_type=offline).
  it('test_dropbox_descriptor_is_oauth2_refresh', () => {
    expect(dropboxDescriptor.authMode).toBe('oauth2');
    expect(dropboxDescriptor.authorizationUrl).toBe('https://www.dropbox.com/oauth2/authorize');
    expect(dropboxDescriptor.tokenUrl).toBe('https://api.dropboxapi.com/oauth2/token');
    expect(dropboxDescriptor.authorizeParams.accessType).toBe('offline');
    expect(dropboxDescriptor.defaultScopes).toContain('files.content.read');
  });

  // ROADMAP-v4 M1 (T1.1) — Gmail descriptor: Google OAuth (reuses the Drive app), gmail.readonly scope.
  it('test_gmail_descriptor_is_google_oauth_readonly', () => {
    expect(gmailDescriptor.authMode).toBe('oauth2');
    expect(gmailDescriptor.authorizationUrl).toContain('accounts.google.com');
    expect(gmailDescriptor.authorizeParams.accessType).toBe('offline');
    expect(gmailDescriptor.defaultScopes).toContain('https://www.googleapis.com/auth/gmail.readonly');
  });

  // ROADMAP-v4 M2 (T1.1) — GitHub descriptor: the api-key axis (static PAT/token, no OAuth flow).
  it('test_github_descriptor_declares_api_key_axis', () => {
    expect(githubDescriptor.authMode).toBe('api-key');
    expect(githubDescriptor.authorizationUrl).toBe('');
    expect(githubDescriptor.tokenUrl).toBe('');
    expect(githubDescriptor.apiBaseUrl).toBe('https://api.github.com');
  });

  // ROADMAP-v4 M3 (T1.1) — Salesforce descriptor: the config axis (per-instance URL → internal refresh).
  it('test_salesforce_descriptor_declares_config_axis', () => {
    expect(salesforceDescriptor.authMode).toBe('api-key');
    expect(salesforceDescriptor.providerId).toBe('salesforce');
  });

  // ROADMAP-v4 M4 (T1.1) — Box descriptor: OAuth2-refresh (rotating refresh_token).
  it('test_box_descriptor_is_oauth2_refresh', () => {
    expect(boxDescriptor.authMode).toBe('oauth2');
    expect(boxDescriptor.authorizationUrl).toContain('account.box.com');
    expect(boxDescriptor.tokenUrl).toContain('box.com/oauth2/token');
    expect(boxDescriptor.authorizeParams.accessType).toBe('offline');
  });

  // ROADMAP-v4 M5 (T1.1) — Zendesk descriptor: the api-key axis (static API token, Basic auth).
  it('test_zendesk_descriptor_declares_api_key_axis', () => {
    expect(zendeskDescriptor.authMode).toBe('api-key');
    expect(zendeskDescriptor.authorizationUrl).toBe('');
    expect(zendeskDescriptor.providerId).toBe('zendesk');
  });

  it('test_atlassian_descriptor_declares_oauth2_refresh_axis', () => {
    expect(atlassianDescriptor.providerId).toBe('atlassian');
    expect(atlassianDescriptor.authMode).toBe('oauth2');
    expect(atlassianDescriptor.authorizationUrl).toBe('https://auth.atlassian.com/authorize');
    expect(atlassianDescriptor.tokenUrl).toBe('https://auth.atlassian.com/oauth/token');
    expect(atlassianDescriptor.apiBaseUrl).toBe('https://api.atlassian.com');
    // rotating-refresh axis (like Microsoft 365): offline access → refresh_token.
    expect(atlassianDescriptor.authorizeParams.accessType).toBe('offline');
    expect(atlassianDescriptor.defaultScopes).toContain('offline_access');
    expect(atlassianDescriptor.defaultScopes).toContain('read:confluence-content.all');
    expect(atlassianDescriptor.defaultScopes).toContain('read:jira-work');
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
