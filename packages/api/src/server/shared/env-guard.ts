/**
 * v9-M1 — boot-environment guard for the HTTP entrypoint.
 *
 * Answers ONE question: may this process boot, and with persistence or without?
 * Returns a discriminated `persistent | ephemeral` result, or throws a typed
 * `BootConfigError`. It is a pure function over the env object handed to it — it
 * reads no global state, opens no client, and NEVER terminates the process (the
 * caller owns exit and logging; see ADR 0008 D3).
 *
 * SCOPE BOUNDARY (deliberate, not an oversight): this module validates
 * PERSISTENCE CONFIGURATION ONLY — `LOOPRAG_PG_URI` and the ephemeral opt-in.
 * It does NOT validate `PORT`, `LOOPRAG_API_KEY`, or any other variable, so the
 * name must not be read as "the environment is validated". Widening the scope
 * is YAGNI for this milestone.
 *
 * CREDENTIAL SAFETY: a connection string carries a password, and the refusal is
 * emitted to a durable, scraped stdout sink. The messages below therefore name
 * the VARIABLE and never quote its VALUE, and zod's per-issue detail is never
 * spread into the thrown error.
 */
import { z } from 'zod';

/** Alarming, default-deny opt-in (ADR 0008 D4). Only `'true'` / `'1'` enable it. */
export const EPHEMERAL_FLAG = 'LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE';

/** The one variable this guard requires for a persistent boot. */
export const PG_URI_VARIABLE = 'LOOPRAG_PG_URI';

/** Emitted when `LOOPRAG_PG_URI` is absent or blank. Asserted verbatim by tests. */
export const MISSING_PG_URI_MESSAGE = [
  'LOOPRAG_PG_URI is not set. looprag-api refuses to start without a database because the',
  'in-memory store loses every write on restart. Set LOOPRAG_PG_URI to a postgres:// or',
  'postgresql:// connection string. To run WITHOUT persistence for local development only, set',
  'LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true — that mode reports not_ready on',
  '/v1/healthz/ready and must never receive production traffic.',
].join(' ');

/** Emitted when `LOOPRAG_PG_URI` is set but is not a PostgreSQL URI. Value never echoed. */
export const MALFORMED_PG_URI_MESSAGE = [
  'LOOPRAG_PG_URI is set but is not a PostgreSQL connection string: it must start with',
  'postgres:// or postgresql://. The value is not shown here because it can carry a password.',
  'A malformed value would otherwise reach pg / pg-boss, which fall back to libpq localhost',
  'defaults and connect to a phantom database. To run WITHOUT persistence for local development',
  'only, set LOOPRAG_DANGEROUSLY_ALLOW_EPHEMERAL_STORE=true — that mode reports not_ready on',
  '/v1/healthz/ready and must never receive production traffic.',
].join(' ');

/**
 * Typed boot-configuration failure. Carries the offending variable's NAME so the
 * caller can log it as a structured field; never its value.
 */
export class BootConfigError extends Error {
  override readonly name = 'BootConfigError';
  readonly variable: string;

  constructor(message: string, variable: string) {
    super(message);
    this.variable = variable;
  }
}

/** The decision the boot path acts on. */
export type BootEnvironment =
  | { readonly mode: 'persistent'; readonly pgUri: string }
  | { readonly mode: 'ephemeral' };

/**
 * The requirement lives INSIDE the schema (ADR 0008 D2) and the value is trimmed
 * BEFORE it is validated (EC-3) — a ConfigMap block scalar or a `.env` line with a
 * trailing newline otherwise reaches `pg` malformed, and a leading space otherwise
 * produces a shape error about a value that visibly has the right prefix.
 */
const PersistentEnvSchema = z.object({
  LOOPRAG_PG_URI: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1)
        .refine((value) => value.startsWith('postgres://') || value.startsWith('postgresql://')),
    ),
});

/** Exact-match parse so a typo fails CLOSED (refuse to boot) rather than open. */
function isEphemeralOptIn(raw: string | undefined): boolean {
  return raw === 'true' || raw === '1';
}

/** Absent/blank and malformed are the same error TYPE with distinguishable messages. */
function refusalMessage(raw: string | undefined): string {
  return raw !== undefined && raw.trim() !== '' ? MALFORMED_PG_URI_MESSAGE : MISSING_PG_URI_MESSAGE;
}

/**
 * Decide whether this process may boot.
 *
 * @param env the environment to read (injected — never read globally).
 * @throws BootConfigError when persistence is required but not configured.
 */
/**
 * Node version floor, mirroring `engines.node` of `package.json` (#120).
 *
 * WHY A GUARD, AND NOT A PIN. The droplet worker crashed with
 * `TypeError: webidl.util.markAsUncloneable is not a function` coming from inside
 * `undici@8.7`, which builds the global `CacheStorage` on import and calls an internal
 * webidl API that exists only from Node 22.18 on. Eight fatal crashes, and a later
 * boot that worked, which made the defect look random. It was not: the machine
 * had three Node versions installed through nvm and each boot picked one.
 *
 * `engines.node` already declared a floor. Nothing checked it. A floor declared and not
 * checked is a promise, not a guarantee, and the way it failed was the worst
 * possible one: a TypeError inside a dependency, without a word about the runtime
 * version, in a process that sometimes came up.
 *
 * This does not fix undici. It turns a mysterious, intermittent crash into a refusal
 * that NAMES the cause, in the same spirit as ADR 0008 (boot refuses without Postgres instead
 * of connecting to a phantom database).
 *
 * The floor is now higher than undici needs: 22.23.4 is the first version of the line whose Brotli
 * decoder cannot be made to run code by a crafted file (CVE-2026-111497), and this service opens
 * the files of its customers.
 *
 * No semver dependency: comparing three integers is one line, and the ladder of
 * parsimony says to stop at the rung that solves it.
 */
export const NODE_VERSION_FLOOR = '22.23.4';

function parseVersion(v: string): [number, number, number] {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (m === null) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function belowFloor(current: string): boolean {
  const [aMaj, aMin, aPat] = parseVersion(current);
  const [fMaj, fMin, fPat] = parseVersion(NODE_VERSION_FLOOR);
  if (aMaj !== fMaj) return aMaj < fMaj;
  if (aMin !== fMin) return aMin < fMin;
  return aPat < fPat;
}

/** Injectable boot options: the runtime version is injectable so it can be tested. */
export interface BootRuntime {
  readonly nodeVersion?: string;
}

export function validateBootEnvironment(
  env: NodeJS.ProcessEnv,
  runtime: BootRuntime = {},
): BootEnvironment {
  // BEFORE anything else, including the ephemeral branch: the ephemeral opt-in waives
  // Postgres, not the runtime. undici breaks the same way in both modes.
  const nodeVersion = runtime.nodeVersion ?? process.version;
  if (belowFloor(nodeVersion)) {
    throw new BootConfigError(
      `unsupported Node runtime: found ${nodeVersion}, this service requires >=${NODE_VERSION_FLOOR} ` +
        `(package.json engines.node). Older versions have a flaw in their Brotli decoder that a crafted ` +
        `file can use to run code (CVE-2026-111497), and below 22.18 undici fails at import. Refusing to boot.`,
      'process.version',
    );
  }
  if (isEphemeralOptIn(env[EPHEMERAL_FLAG])) {
    return { mode: 'ephemeral' };
  }
  const result = PersistentEnvSchema.safeParse(env);
  if (!result.success) {
    throw new BootConfigError(refusalMessage(env[PG_URI_VARIABLE]), PG_URI_VARIABLE);
  }
  return { mode: 'persistent', pgUri: result.data.LOOPRAG_PG_URI };
}
