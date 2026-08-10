# ADR 0007 — `openai` becomes an optional PEER, loaded lazily, failing with a typed error

**Status:** Accepted (2026-07-25)
**Milestone:** ROADMAP-v9 M0 (published-package integrity)
**Deciders:** theo-rag maintainers (subject to owner override at PR review)
**Supersedes:** `system-design-output/adr/0012-contrato-de-optional-dependencies.md` (status `proposed`)
**Executed by:** plan `v9-m0-published-package-integrity` task T1.3

## Context

`packages/core/package.json` declared seven providers in `optionalDependencies`. The
implicit contract of that block is: **the package works without them installed.**

For six of the seven that was true and demonstrable — each resolves through
`await import(...)` inside its factory (`anthropic-llm-provider.ts`, `cohere-embedder.ts`,
`local-reranker.ts`, `ocr-loader.ts`, `office-loader.ts`, `csv-loader.ts`).

For `openai` it was **false**. It was imported at module top level in three files
(`openai-embedder.ts`, `openai-llm-provider.ts`, `openai-transcription-provider.ts`),
all reachable from public barrels. So `pnpm install --no-optional` followed by
`import '@usetheo/rag/llm-providers'` threw. The manifest made a promise the code broke.

Two facts the audit draft could not know, because it analysed source rather than the
published artifact, and which changed the decision:

1. **A 238-manifest census of the reference corpus.** `optionalDependencies` is used by
   **0** projects for this shape; `peerDependenciesMeta.optional` by **7** independent
   ones; and an optional peer is **never** also listed in `dependencies` (0 of 18).
2. **`@usetheo/rag` ships `.ts` SOURCE, not a compiled `dist`.** A consumer typechecks
   our files directly, so a surviving `import type … from 'openai'` in a public option
   type breaks everyone who did not install the peer — the same defect class measured as
   10 × `TS2307` in the SDK (blueprint E5), one package over. The draft's framing was
   purely about runtime resolution and missed this half entirely.

## Decision

`openai` moves from `optionalDependencies` to `peerDependencies` +
`peerDependenciesMeta: { openai: { optional: true } }`, and:

1. **Lazy loading.** The three static value imports become `await import('openai')`
   behind a memoised `ensureClient()`, matching the six sibling providers already in the
   tree (`cohere-embedder.ts` is the template). All three factories stay **synchronous**
   and import nothing, so importing a public barrel never requires the peer.
2. **Type isolation.** `client?: OpenAI` and `clientOptions?: ClientOptions` in the
   embedder's public options are replaced by hand-written structural interfaces
   (`OpenAIEmbedClient`, `OpenAIClientOptions`) covering only what is actually consumed.
   A real `OpenAI` instance still satisfies them structurally, so this *relaxes* the
   caller contract. `packages/core/src/domain/` now names the `openai` module nowhere
   outside tests.
3. **Typed error.** A missing peer raises `OptionalDependencyMissingError`, carrying the
   specifier, the capability, and the install command — never a bare
   `ERR_MODULE_NOT_FOUND`. Two guards matter: a NON-resolution failure (the module
   exists but throws at import) rethrows unwrapped, and an `ERR_MODULE_NOT_FOUND` naming
   a *different* package (a transitive dep of the peer) also rethrows unwrapped, because
   misattributing it sends the operator to reinstall something already present.
   The LLM and transcription providers additionally pass this error through their own
   `catch`, which previously masked "peer not installed" as "OpenAI completion failed".
4. **Standing enforcement.** `pnpm test:deps` now fails the build if any shipped source
   of a publishable package top-level value-imports a package that is not in
   `dependencies`/`peerDependencies`, so the contract cannot drift back silently. The
   `--no-optional` variant of `pnpm test:pack` proves the runtime path from outside the
   workspace.

## Alternatives

### Rejected — move `openai` to `dependencies`

The DoD's own stated alternative, and the draft's option A. Rejected because it
contradicts the entire corpus (0 of 18 optional peers also sit in `dependencies`) and
because of the product consequence: every consumer would pay to install a provider most
will never construct. The package supports Anthropic, Cohere, HuggingFace and local
providers precisely so that OpenAI is a choice.

### Rejected — keep `optionalDependencies` and only make the imports lazy

Rejected because it fixes the runtime half while leaving the manifest using a block the
ecosystem does not use for this shape, and leaves the *type* half untouched — which for
a source-shipping package is a real consumer break, not a stylistic one.

### Rejected — subpath-export isolation instead of lazy import

Arguably stronger isolation, and recorded as the natural follow-up if the provider
surface grows. Rejected for M0 because it restructures the core package's public
`exports` map — a second risk dimension, which `ROADMAP-v9.md § Restrições rígidas`
forbids bundling into one milestone. The lazy import matches six siblings already in the
tree and is the smaller diff.

### Rejected — caller-supplied client only (never name the module at all)

The strongest isolation available. Rejected because it removes the default-construction
path from three public factories, which is a breaking API change M0 has no mandate for.

### Rejected — accept the raw `ERR_MODULE_NOT_FOUND`, as all four reference peers do

Rejected because `.claude/rules/error-handling.md § 2` is a project rule, and the peers'
silence is not evidence that silence is right. This is a **deliberate divergence** from
the corpus, recorded here rather than left accidental.

## Consequences

- `pnpm install --no-optional` followed by a public barrel import no longer throws.
- A consumer who genuinely lacks `openai` gets a message naming the package to install
  and the capability that wanted it.
- A consumer who *has* `openai` observes no behaviour change: the same client options are
  forwarded, and the existing OpenAI provider unit tests pass **unmodified**.
- **Cost, accepted:** `peerDependenciesMeta.optional` makes some package managers emit an
  unmet-peer warning where `optionalDependencies` was silent. A warning is honest; the
  previous silence was not — it was the manifest asserting something false.
- **Cost, accepted:** three factories gain an internal `ensureClient` indirection, and
  concurrent first callers can both construct a client. The guaranteed invariant is
  "every caller receives a usable client", not "exactly one is constructed" — Node's
  module cache makes the duplicate import free, and the six existing siblings make the
  same trade.
- Consumers who use the OpenAI providers must now install `openai` explicitly.

## Cross-references

- Plan: `.claude/knowledge-base/plans/v9-m0-published-package-integrity-plan.md` (ADR D4)
- Blueprint: `.claude/knowledge-base/discoveries/blueprints/v9-m0-published-package-integrity-blueprint.md`
  (§ Coverage Corner 2 — the 238-manifest census; § Measured baseline — E5, E6)
- Error-handling rule that forced the typed error: `.claude/rules/error-handling.md § 2`
- Parsimony rule behind reusing the in-house lazy idiom: `.claude/rules/parsimony-ladder.md`
- Superseded draft: `system-design-output/adr/0012-contrato-de-optional-dependencies.md`
