/**
 * Public cache contract for `looprag-core/caches`.
 *
 * Per plan cache-layer (M9) ADR D1: a minimal 3-method async `Cache` port
 * (DIP) with a workspace-scoped `ns` namespace, mirroring the shape of
 * `embedders/types.ts`. The union of llama-index `BaseKVStore` namespacing
 * + r2r `Cache[T]` lifecycle, minus unused methods (KISS/YAGNI).
 *
 * **Fail-open is a port invariant** (ADR D1, `.claude/rules/architecture.md`
 * resilience): a backend error NEVER breaks a request. `get` returns
 * `undefined` on miss OR error; `set`/`delete` swallow backend errors (log
 * once). Adding a cache to the hot path must never make a working request
 * fail when the cache is down.
 */

/** Injectable monotonic clock (milliseconds since epoch). Injected so TTL is
 * deterministic in unit tests (`.claude/rules/testing.md` — no real time in
 * unit tests). Defaults to `Date.now` in production constructors. */
export type Clock = () => number;

/**
 * Key-value cache port. Keys are namespaced by `ns` (a workspace-scoped
 * string, e.g. `${workspaceId}:ans:${collectionId}`) which guarantees
 * multi-tenant isolation: a key in one workspace's namespace can never be
 * read from another's.
 */
export interface Cache {
  /** Read a value. Returns `undefined` on miss OR on any backend error
   * (fail-open). Generic `T` is the caller's stored shape; the cache does
   * not validate it — the caller re-validates on read when correctness
   * matters (e.g. an answer cache re-parses the schema). */
  get<T>(ns: string, key: string): Promise<T | undefined>;
  /** Store a value with an optional TTL in milliseconds. Swallows backend
   * errors (fail-open) — a failed write degrades to "not cached", never an
   * error. */
  set<T>(ns: string, key: string, value: T, ttlMs?: number): Promise<void>;
  /** Remove a key. Swallows backend errors (fail-open). */
  delete(ns: string, key: string): Promise<void>;
}

/** Domain error raised by cache backends for diagnostics. Mirrors
 * `EmbedderError`/`LoaderError` shape (message + cause + context). NOTE:
 * per the fail-open invariant, cache impls do NOT throw this from `get`/
 * `set`/`delete` on the hot path — they catch + log. It exists for
 * construct-time validation + structured logging of swallowed errors. */
export class CacheError extends Error {
  override readonly name = 'CacheError';

  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
