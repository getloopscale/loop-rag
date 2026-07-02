/**
 * `@usetheo/rag-mcp` CLI arg parsing (M16, ADR D3).
 *
 * Selects the transport (stdio default; streamable-http for the gateway-fronted
 * Model B deployment) and, for HTTP, the bind host/port + dev-TLS material. Pure +
 * exported so the parsing is unit-tested without booting a listener.
 */
import { readFileSync } from 'node:fs';

export type Transport = 'stdio' | 'streamable-http';

export interface StdioConfig {
  readonly transport: 'stdio';
}

export interface HttpConfig {
  readonly transport: 'streamable-http';
  readonly host: string;
  readonly port: number;
  readonly tls?: { readonly cert: string; readonly key: string };
}

export type CliConfig = StdioConfig | HttpConfig;

/** Raised on an invalid CLI invocation. The message never echoes a secret. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

const DEFAULT_HTTP_PORT = 18093; // DEV_RAG_MCP_PORT — the rag-mcp sibling of the REST :18082
const DEFAULT_HTTP_HOST = '127.0.0.1';

function readFlag(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

/**
 * parseArgs turns argv (without node/script) into a validated CliConfig. `readFile`
 * is injectable for tests; it defaults to reading PEM material from disk.
 */
export function parseArgs(argv: readonly string[], readFile: (p: string) => string = (p) => readFileSync(p, 'utf8')): CliConfig {
  const transportRaw = readFlag(argv, '--transport') ?? 'stdio';
  if (transportRaw !== 'stdio' && transportRaw !== 'streamable-http') {
    throw new CliError(`--transport must be 'stdio' or 'streamable-http', got '${transportRaw}'`);
  }
  const transport: Transport = transportRaw;
  if (transport === 'stdio') {
    return { transport: 'stdio' };
  }

  const host = readFlag(argv, '--host') ?? DEFAULT_HTTP_HOST;
  const portRaw = readFlag(argv, '--port');
  const port = portRaw !== undefined ? Number(portRaw) : DEFAULT_HTTP_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CliError(`--port must be an integer in [0,65535], got '${portRaw}'`);
  }

  const certPath = readFlag(argv, '--tls-cert');
  const keyPath = readFlag(argv, '--tls-key');
  if ((certPath === undefined) !== (keyPath === undefined)) {
    throw new CliError('--tls-cert and --tls-key must be provided together (both or neither)');
  }
  const tls = certPath !== undefined && keyPath !== undefined ? { cert: readFile(certPath), key: readFile(keyPath) } : undefined;

  return { transport: 'streamable-http', host, port, ...(tls !== undefined ? { tls } : {}) };
}
