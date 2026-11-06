import { describe, expect, it } from 'vitest';

import { resolveMcpBootConfig } from './mcp.js';

const ENV = {
  THEO_MCP_RESOURCE: 'https://app-dev.usetheo.dev/mcp/rag',
  THEO_OAUTH_ISSUER: 'https://auth-dev.usetheo.dev/',
};

describe('resolveMcpBootConfig', () => {
  it('serves streamable-http without being told to', () => {
    const cfg = resolveMcpBootConfig([], ENV, () => '');
    expect(cfg.http).toMatchObject({ transport: 'streamable-http', host: '127.0.0.1', port: 18093 });
  });

  it('takes the bind address from the flags', () => {
    const cfg = resolveMcpBootConfig(['--host', '0.0.0.0', '--port', '8080'], { ...ENV, THEO_MCP_TLS_TERMINATED_UPSTREAM: 'true' }, () => '');
    expect(cfg.http).toMatchObject({ host: '0.0.0.0', port: 8080 });
    expect(cfg.oauth.tlsTerminatedUpstream).toBe(true);
  });

  it('refuses stdio, which has no OAuth boundary', () => {
    expect(() => resolveMcpBootConfig(['--transport', 'stdio'], ENV, () => '')).toThrow(/streamable-http/);
  });

  it('refuses to start without THEO_MCP_RESOURCE', () => {
    expect(() => resolveMcpBootConfig([], { THEO_OAUTH_ISSUER: ENV.THEO_OAUTH_ISSUER }, () => '')).toThrow(/THEO_MCP_RESOURCE/);
  });

  it('refuses to start without THEO_OAUTH_ISSUER', () => {
    expect(() => resolveMcpBootConfig([], { THEO_MCP_RESOURCE: ENV.THEO_MCP_RESOURCE }, () => '')).toThrow(/THEO_OAUTH_ISSUER/);
  });

  it('refuses plain HTTP off localhost unless TLS is terminated upstream', () => {
    expect(() => resolveMcpBootConfig(['--host', '0.0.0.0'], ENV, () => '')).toThrow(/without TLS/);
  });
});
