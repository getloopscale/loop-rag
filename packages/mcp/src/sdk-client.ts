import { RagClient } from 'looprag-sdk';

/**
 * Raised when a mandatory configuration variable is absent. The message names
 * the missing variable but NEVER echoes any value (secret-safe — blueprint ADR
 * D3 / plan EC-4): the API key must never reach a log or a tool result.
 */
export class MissingConfigError extends Error {
  constructor(varName: string) {
    super(`Missing required environment variable: ${varName}`);
    this.name = 'MissingConfigError';
  }
}

/** The subset of `process.env` this factory reads. */
export type McpEnv = Readonly<Record<string, string | undefined>>;

/**
 * Composition-root factory (plan T1.2, ADR D2/D3): build the injected
 * `looprag-sdk` client from env. `LOOPKNOWLEDGE_API_KEY` is mandatory (no safe
 * default); `LOOPKNOWLEDGE_API_URL` is optional — when unset the SDK applies its
 * `DEFAULT_BASE_URL` (plan EC-4).
 */
export function buildSdkClient(env: McpEnv = process.env): RagClient {
  const apiKey = env['LOOPKNOWLEDGE_API_KEY'];
  if (apiKey === undefined || apiKey.length === 0) {
    throw new MissingConfigError('LOOPKNOWLEDGE_API_KEY');
  }
  const baseURL = env['LOOPKNOWLEDGE_API_URL'];
  return new RagClient(baseURL !== undefined && baseURL.length > 0 ? { apiKey, baseURL } : { apiKey });
}
