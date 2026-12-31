/** How long the last messages may take to leave, before the process ends without them. */
const FLUSH_MS = 5_000;

/**
 * Ends a process that could not start. An exit code alone is not enough: what is already open, such as
 * the connections of the pool, keeps the process up, and it looks healthy without doing any work.
 *
 * It waits for what was written, because `process.exit()` drops what is still on its way to a pipe
 * (ADR 0008 D3).
 */
export function endProcess(code: number): void {
  process.exitCode = code;
  const end = (): void => process.exit(code);
  setTimeout(end, FLUSH_MS);
  process.stdout.write('', () => process.stderr.write('', end));
}
