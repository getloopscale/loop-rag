/**
 * Typed loader for optional peer dependencies (plan v9-M0, ADR D4).
 *
 * `@usetheo/rag` declares its heavyweight providers (`openai`, `cohere-ai`,
 * `@anthropic-ai/sdk`, …) as OPTIONAL peers: most consumers construct one provider and
 * should not pay to install the rest. That promise is only real if importing a public
 * barrel never requires the module — so the import must be deferred to the moment the
 * capability is actually used, and its absence must produce a message the operator can
 * act on.
 *
 * Node's own failure for a missing module is `ERR_MODULE_NOT_FOUND: Cannot find package
 * 'openai'`, which does not say what to install or which capability wanted it.
 * `rules/error-handling.md § 2` requires an explicit, typed error carrying that context.
 * The reference corpus supplies no prior art for the helpful-error path (all four peers
 * let the raw error escape) — this is therefore a deliberate divergence, recorded here
 * rather than left accidental.
 *
 * Existing in-house precedent for the lazy half: `cohere-embedder.ts` `ensureClient`
 * and five sibling providers. Three call sites (embedder, LLM provider, transcription)
 * meet the Rule-of-3 threshold in `rules/parsimony-ladder.md`, so this abstraction is
 * earned rather than speculative.
 */

/** Raised when an optional peer is genuinely absent. Never raised for any other failure. */
export class OptionalDependencyMissingError extends Error {
  readonly specifier: string;
  readonly capability: string;

  constructor(specifier: string, capability: string, cause?: unknown) {
    super(
      `${capability} requires the optional peer '${specifier}', which is not installed. ` +
        `Install it: pnpm add ${specifier}`,
      { cause },
    );
    this.name = 'OptionalDependencyMissingError';
    this.specifier = specifier;
    this.capability = capability;
  }
}

const NOT_FOUND_CODES = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']);

/**
 * True only when the failure is "this exact specifier could not be resolved".
 *
 * The specifier check is load-bearing (EC-7): when the peer IS installed but one of its
 * own dependencies is not, Node raises the same code naming a DIFFERENT package.
 * Reporting that as "install openai" sends the operator to reinstall something already
 * present and hides the real fault.
 */
function isModuleNotFound(error: unknown, specifier: string): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === undefined || !NOT_FOUND_CODES.has(code)) return false;
  return error.message.includes(`'${specifier}'`) || error.message.includes(`"${specifier}"`);
}

/**
 * Dynamically import an optional peer.
 *
 * @param specifier  bare module specifier, e.g. `'openai'`
 * @param capability human-readable name of the feature that needs it, used in the error
 * @param importer   injection seam so absence can be tested without uninstalling anything
 * @throws OptionalDependencyMissingError when `specifier` itself cannot be resolved
 * @throws the original error, unwrapped, for every other failure (never swallow)
 */
export async function loadOptionalModule<T>(
  specifier: string,
  capability: string,
  importer: (s: string) => Promise<unknown> = (s) => import(/* @vite-ignore */ s),
): Promise<T> {
  try {
    return (await importer(specifier)) as T;
  } catch (error) {
    if (isModuleNotFound(error, specifier)) {
      throw new OptionalDependencyMissingError(specifier, capability, error);
    }
    throw error;
  }
}
