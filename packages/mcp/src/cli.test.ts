import { describe, expect, it } from 'vitest';

import { CliError, parseArgs, standaloneBinRefusal } from './cli.js';

describe('parseArgs', () => {
  it('defaults to stdio when no --transport', () => {
    expect(parseArgs([])).toEqual({ transport: 'stdio' });
  });

  it('selects streamable-http with default host/port', () => {
    const cfg = parseArgs(['--transport', 'streamable-http']);
    expect(cfg).toMatchObject({ transport: 'streamable-http', host: '127.0.0.1', port: 18093 });
  });

  it('parses host + port', () => {
    const cfg = parseArgs(['--transport', 'streamable-http', '--host', '0.0.0.0', '--port', '9000']);
    expect(cfg).toMatchObject({ transport: 'streamable-http', host: '0.0.0.0', port: 9000 });
  });

  it('reads TLS material when both --tls-cert and --tls-key are given', () => {
    const files: Record<string, string> = { '/c.pem': 'CERT', '/k.pem': 'KEY' };
    const cfg = parseArgs(
      ['--transport', 'streamable-http', '--tls-cert', '/c.pem', '--tls-key', '/k.pem'],
      (p) => files[p] ?? '',
    );
    expect(cfg).toMatchObject({ transport: 'streamable-http', tls: { cert: 'CERT', key: 'KEY' } });
  });

  it('rejects --tls-cert without --tls-key (both-or-neither)', () => {
    expect(() => parseArgs(['--transport', 'streamable-http', '--tls-cert', '/c.pem'])).toThrow(CliError);
  });

  it('rejects --tls-key without --tls-cert', () => {
    expect(() => parseArgs(['--transport', 'streamable-http', '--tls-key', '/k.pem'])).toThrow(/both or neither/);
  });

  it('rejects an unknown transport', () => {
    expect(() => parseArgs(['--transport', 'sse'])).toThrow(/must be 'stdio' or 'streamable-http'/);
  });

  it('rejects an out-of-range port', () => {
    expect(() => parseArgs(['--transport', 'streamable-http', '--port', '99999'])).toThrow(/--port/);
  });
});

describe('standaloneBinRefusal', () => {
  it('lets the standalone bin serve stdio', () => {
    expect(standaloneBinRefusal({ transport: 'stdio' })).toBeUndefined();
  });

  it('refuses streamable-http in the standalone bin, which has no tenant-scoped path to the API', () => {
    const cfg = parseArgs(['--transport', 'streamable-http']);
    expect(standaloneBinRefusal(cfg)).toMatch(/theo-rag server image/);
  });
});
