import { describe, expect, it } from 'vitest';

import {
  loadOAuthConfig,
  OAuthConfigError,
  protectedResourceMetadata,
  resourceMetadataPaths,
  resourceMetadataUrl,
} from './oauth-config.js';

const BASE = {
  LOOPRAG_MCP_RESOURCE: 'https://app-dev.getloopscale.com/mcp/rag',
  LOOPRAG_MCP_OAUTH_ISSUER: 'https://auth-dev.getloopscale.com/',
};

const FORMER = {
  LOOPMCP_RESOURCE: 'https://former.example/mcp',
  LOOPSCALE_OAUTH_ISSUER: 'https://former-issuer.example/',
  LOOPSCALE_OAUTH_JWKS_URI: 'https://former-issuer.example/keys',
  LOOPMCP_SCOPES_SUPPORTED: 'rag:read,rag:write',
  LOOPMCP_REQUIRED_SCOPES: 'rag:read',
  LOOPMCP_TLS_TERMINATED_UPSTREAM: 'true',
};

describe('loadOAuthConfig with the former names', () => {
  it('reads each of them and tells which name to set', () => {
    const reported = new Map<string, string>();
    const config = loadOAuthConfig(FORMER, (former, name) => reported.set(former, name));

    expect(config).toEqual({
      resource: 'https://former.example/mcp',
      issuer: 'https://former-issuer.example/',
      jwksUri: 'https://former-issuer.example/keys',
      scopesSupported: ['rag:read', 'rag:write'],
      requiredScopes: ['rag:read'],
      tlsTerminatedUpstream: true,
    });
    expect([...reported.keys()].sort()).toEqual(Object.keys(FORMER).sort());
    expect(reported.get('LOOPSCALE_OAUTH_ISSUER')).toBe('LOOPRAG_MCP_OAUTH_ISSUER');
  });

  it('prefers the present name when both are set, and reports nothing for it', () => {
    const reported: string[] = [];
    const config = loadOAuthConfig({ ...FORMER, ...BASE }, (former) => reported.push(former));

    expect(config.issuer).toBe(BASE.LOOPRAG_MCP_OAUTH_ISSUER);
    expect(config.resource).toBe(BASE.LOOPRAG_MCP_RESOURCE);
    expect(reported).not.toContain('LOOPSCALE_OAUTH_ISSUER');
    expect(reported).not.toContain('LOOPMCP_RESOURCE');
  });
});

describe('loadOAuthConfig', () => {
  it('refuses to start without LOOPRAG_MCP_RESOURCE', () => {
    expect(() => loadOAuthConfig({ LOOPRAG_MCP_OAUTH_ISSUER: BASE.LOOPRAG_MCP_OAUTH_ISSUER })).toThrow(/LOOPRAG_MCP_RESOURCE/);
  });

  it('refuses to start without LOOPRAG_MCP_OAUTH_ISSUER', () => {
    expect(() => loadOAuthConfig({ LOOPRAG_MCP_RESOURCE: BASE.LOOPRAG_MCP_RESOURCE })).toThrow(OAuthConfigError);
  });

  it('refuses a resource with a trailing slash', () => {
    expect(() => loadOAuthConfig({ ...BASE, LOOPRAG_MCP_RESOURCE: 'https://app-dev.getloopscale.com/mcp/rag/' })).toThrow(/trailing slash/);
  });

  it('refuses a resource that is not an absolute http(s) URL', () => {
    expect(() => loadOAuthConfig({ ...BASE, LOOPRAG_MCP_RESOURCE: 'mcp/rag' })).toThrow(/absolute/);
  });

  it('derives the JWKS URI from an issuer that ends with a slash', () => {
    expect(loadOAuthConfig(BASE).jwksUri).toBe('https://auth-dev.getloopscale.com/.well-known/jwks.json');
  });

  it('derives the JWKS URI from an issuer without a trailing slash', () => {
    expect(loadOAuthConfig({ ...BASE, LOOPRAG_MCP_OAUTH_ISSUER: 'https://auth.example' }).jwksUri).toBe(
      'https://auth.example/.well-known/jwks.json',
    );
  });

  it('keeps the issuer byte-for-byte, because iss is matched exactly', () => {
    expect(loadOAuthConfig(BASE).issuer).toBe('https://auth-dev.getloopscale.com/');
  });

  it('honours an explicit LOOPRAG_MCP_OAUTH_JWKS_URI', () => {
    const cfg = loadOAuthConfig({ ...BASE, LOOPRAG_MCP_OAUTH_JWKS_URI: 'https://keys.example/jwks' });
    expect(cfg.jwksUri).toBe('https://keys.example/jwks');
  });

  it('parses the advertised and required scope lists, trimming blanks', () => {
    const cfg = loadOAuthConfig({ ...BASE, LOOPRAG_MCP_SCOPES_SUPPORTED: 'rag:read, rag:write,', LOOPRAG_MCP_REQUIRED_SCOPES: 'rag:read' });
    expect(cfg.scopesSupported).toEqual(['rag:read', 'rag:write']);
    expect(cfg.requiredScopes).toEqual(['rag:read']);
  });

  it('treats only the literal "true" as TLS terminated upstream', () => {
    expect(loadOAuthConfig({ ...BASE, LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM: 'true' }).tlsTerminatedUpstream).toBe(true);
    expect(loadOAuthConfig({ ...BASE, LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM: 'TRUE' }).tlsTerminatedUpstream).toBe(true);
    expect(loadOAuthConfig({ ...BASE, LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM: 'yes' }).tlsTerminatedUpstream).toBe(false);
    expect(loadOAuthConfig(BASE).tlsTerminatedUpstream).toBe(false);
  });
});

describe('protected resource metadata (RFC 9728)', () => {
  it('serves both the root and the path-suffixed well-known locations', () => {
    expect(resourceMetadataPaths('https://app-dev.getloopscale.com/mcp/rag')).toEqual([
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp/rag',
    ]);
  });

  it('serves only the root location for a resource at the origin root', () => {
    expect(resourceMetadataPaths('https://rag.example')).toEqual(['/.well-known/oauth-protected-resource']);
  });

  it('advertises the path-suffixed URL in the challenge', () => {
    expect(resourceMetadataUrl('https://app-dev.getloopscale.com/mcp/rag')).toBe(
      'https://app-dev.getloopscale.com/.well-known/oauth-protected-resource/mcp/rag',
    );
  });

  it('builds the metadata document from the configuration', () => {
    const cfg = loadOAuthConfig({ ...BASE, LOOPRAG_MCP_SCOPES_SUPPORTED: 'rag:read' });
    expect(protectedResourceMetadata(cfg)).toEqual({
      resource: 'https://app-dev.getloopscale.com/mcp/rag',
      authorization_servers: ['https://auth-dev.getloopscale.com/'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['rag:read'],
    });
  });
});
