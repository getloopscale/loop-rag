import { isConnectionLost, pgErrorCode } from '../persistence/pg-errors.js';

import { redactUri } from './redact-uri.js';

/** PostgreSQL: the connection broke, or the server is starting or stopping. */
const LOST = /^(08\w{3}|57P0\w)$/;

/**
 * For `unhandledRejection`. pg-boss 10 does not wait for the query that records a finished job, so a
 * connection that breaks there rejects with nobody to handle it, and Node ends the process with every
 * document it has. The recovery knows a job that was not recorded. Any other error still ends the process.
 */
export const outliveLostConnection =
  (log: (message: string) => void) =>
  (reason: unknown): void => {
    if (!isConnectionLost(reason) && !LOST.test(pgErrorCode(reason) ?? '')) throw reason;
    log(`the connection broke under a query that nobody waits for: ${redactUri(String(reason))}`);
  };
