import { describe, expect, it } from 'vitest';

import {
  loadOAuthConfig,
  OAuthConfigError,
  protectedResourceMetadata,
  resourceMetadataPaths,
  resourceMetadataUrl,
} from './oauth-config.js';

const BASE = {
  THEO_MCP_RESOURCE: 'https://app-dev.usetheo.dev/mcp/rag',
  THEO_OAUTH_ISSUER: 'https://auth-dev.usetheo.dev/',
};

describe('loadOAuthConfig', () => {
  it('refuses to start without THEO_MCP_RESOURCE', () => {
    expect(() => loadOAuthConfig({ THEO_OAUTH_ISSUER: BASE.THEO_OAUTH_ISSUER })).toThrow(/THEO_MCP_RESOURCE/);
  });

  it('refuses to start without THEO_OAUTH_ISSUER', () => {
    expect(() => loadOAuthConfig({ THEO_MCP_RESOURCE: BASE.THEO_MCP_RESOURCE })).toThrow(OAuthConfigError);
  });

  it('refuses a resource with a trailing slash', () => {
    expect(() => loadOAuthConfig({ ...BASE, THEO_MCP_RESOURCE: 'https://app-dev.usetheo.dev/mcp/rag/' })).toThrow(/trailing slash/);
  });

  it('refuses a resource that is not an absolute http(s) URL', () => {
    expect(() => loadOAuthConfig({ ...BASE, THEO_MCP_RESOURCE: 'mcp/rag' })).toThrow(/absolute/);
  });

  it('derives the JWKS URI from an issuer that ends with a slash', () => {
    expect(loadOAuthConfig(BASE).jwksUri).toBe('https://auth-dev.usetheo.dev/.well-known/jwks.json');
  });

  it('derives the JWKS URI from an issuer without a trailing slash', () => {
    expect(loadOAuthConfig({ ...BASE, THEO_OAUTH_ISSUER: 'https://auth.example' }).jwksUri).toBe(
      'https://auth.example/.well-known/jwks.json',
    );
  });

  it('keeps the issuer byte-for-byte, because iss is matched exactly', () => {
    expect(loadOAuthConfig(BASE).issuer).toBe('https://auth-dev.usetheo.dev/');
  });

  it('honours an explicit THEO_OAUTH_JWKS_URI', () => {
    const cfg = loadOAuthConfig({ ...BASE, THEO_OAUTH_JWKS_URI: 'https://keys.example/jwks' });
    expect(cfg.jwksUri).toBe('https://keys.example/jwks');
  });

  it('parses the advertised and required scope lists, trimming blanks', () => {
    const cfg = loadOAuthConfig({ ...BASE, THEO_MCP_SCOPES_SUPPORTED: 'rag:read, rag:write,', THEO_MCP_REQUIRED_SCOPES: 'rag:read' });
    expect(cfg.scopesSupported).toEqual(['rag:read', 'rag:write']);
    expect(cfg.requiredScopes).toEqual(['rag:read']);
  });

  it('treats only the literal "true" as TLS terminated upstream', () => {
    expect(loadOAuthConfig({ ...BASE, THEO_MCP_TLS_TERMINATED_UPSTREAM: 'true' }).tlsTerminatedUpstream).toBe(true);
    expect(loadOAuthConfig({ ...BASE, THEO_MCP_TLS_TERMINATED_UPSTREAM: 'TRUE' }).tlsTerminatedUpstream).toBe(true);
    expect(loadOAuthConfig({ ...BASE, THEO_MCP_TLS_TERMINATED_UPSTREAM: 'yes' }).tlsTerminatedUpstream).toBe(false);
    expect(loadOAuthConfig(BASE).tlsTerminatedUpstream).toBe(false);
  });
});

describe('protected resource metadata (RFC 9728)', () => {
  it('serves both the root and the path-suffixed well-known locations', () => {
    expect(resourceMetadataPaths('https://app-dev.usetheo.dev/mcp/rag')).toEqual([
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp/rag',
    ]);
  });

  it('serves only the root location for a resource at the origin root', () => {
    expect(resourceMetadataPaths('https://rag.example')).toEqual(['/.well-known/oauth-protected-resource']);
  });

  it('advertises the path-suffixed URL in the challenge', () => {
    expect(resourceMetadataUrl('https://app-dev.usetheo.dev/mcp/rag')).toBe(
      'https://app-dev.usetheo.dev/.well-known/oauth-protected-resource/mcp/rag',
    );
  });

  it('builds the metadata document from the configuration', () => {
    const cfg = loadOAuthConfig({ ...BASE, THEO_MCP_SCOPES_SUPPORTED: 'rag:read' });
    expect(protectedResourceMetadata(cfg)).toEqual({
      resource: 'https://app-dev.usetheo.dev/mcp/rag',
      authorization_servers: ['https://auth-dev.usetheo.dev/'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['rag:read'],
    });
  });
});
