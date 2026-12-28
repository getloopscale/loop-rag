import { describe, expect, it } from 'vitest';

import { resolveMcpBootConfig } from './mcp.js';

const ENV = {
  LOOPRAG_MCP_RESOURCE: 'https://app-dev.getloopscale.com/mcp/rag',
  LOOPRAG_MCP_OAUTH_ISSUER: 'https://auth-dev.getloopscale.com/',
};

describe('resolveMcpBootConfig', () => {
  it('serves streamable-http without being told to', () => {
    const cfg = resolveMcpBootConfig([], ENV, () => '');
    expect(cfg.http).toMatchObject({ transport: 'streamable-http', host: '127.0.0.1', port: 18093 });
  });

  it('takes the bind address from the flags', () => {
    const cfg = resolveMcpBootConfig(['--host', '0.0.0.0', '--port', '8080'], { ...ENV, LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM: 'true' }, () => '');
    expect(cfg.http).toMatchObject({ host: '0.0.0.0', port: 8080 });
    expect(cfg.oauth.tlsTerminatedUpstream).toBe(true);
  });

  it('refuses stdio, which has no OAuth boundary', () => {
    expect(() => resolveMcpBootConfig(['--transport', 'stdio'], ENV, () => '')).toThrow(/streamable-http/);
  });

  it('refuses to start without LOOPRAG_MCP_RESOURCE', () => {
    expect(() => resolveMcpBootConfig([], { LOOPRAG_MCP_OAUTH_ISSUER: ENV.LOOPRAG_MCP_OAUTH_ISSUER }, () => '')).toThrow(/LOOPRAG_MCP_RESOURCE/);
  });

  it('refuses to start without LOOPRAG_MCP_OAUTH_ISSUER', () => {
    expect(() => resolveMcpBootConfig([], { LOOPRAG_MCP_RESOURCE: ENV.LOOPRAG_MCP_RESOURCE }, () => '')).toThrow(/LOOPRAG_MCP_OAUTH_ISSUER/);
  });

  it('refuses plain HTTP off localhost unless TLS is terminated upstream', () => {
    expect(() => resolveMcpBootConfig(['--host', '0.0.0.0'], ENV, () => '')).toThrow(/without TLS/);
  });
});
