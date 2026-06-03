# Medium Fixture — R1.2 Chunker Slice Gate

The medium fixture is the canonical 5kB markdown sample for the R1.2 slice-level dogfood gate. Its shape is locked in plan v1.1 EC-2: at least five H2 sections, at least ten paragraphs sized between 200 and 400 characters each, no code blocks (so parsing stays simple), and a total byte count near five kilobytes. The structure is load-bearing for both `chunks_within_token_budget >= 0.99` and the per-chunker count windows (Recursive 5-15, HeadingAware 3-20).

## Section One — Loading Pipeline

The loading pipeline introduces a streaming contract between R1.1 loaders and the chunker. Loaders emit AsyncIterable<LoadedChunk>; the chunker consumes that stream and decides how to split text while respecting a configurable token budget. This separation lets loaders own format-specific parsing (mdast, hast, unpdf, raw buffer) without leaking AST shape into the chunker.

The loaders also propagate metadata: source URI, monotonic chunk index, optional page number for paginated PDFs, and optional heading path for hierarchy-aware formats. The chunker inherits that metadata and extends it with token count plus the oversize-atomic flag when applicable. Downstream R1.5 pipeline orchestrator promotes the resulting ChunkedFragment to the persisted Chunk schema.

## Section Two — Tokenizer Injection

Tokenizer injection is a textbook DIP example. The chunker depends on a Tokenizer interface — encode and decode methods plus an optional dispose hook — instead of importing tiktoken directly. A factory returns the WASM-backed default; consumers can swap js-tiktoken for edge runtime use cases without touching chunker code or tests.

The dispose lifecycle exists because tiktoken's WASM heap is separate from V8 garbage collection. Calling free is mandatory once the tokenizer is no longer needed. The interface marks dispose as optional so pure-JS implementations like js-tiktoken can omit it without violating the contract.

## Section Three — Recursive Character Algorithm

The recursive character chunker descends a separator hierarchy: double newline first, then single newline, then space, then empty string. For each level it splits the text, then merges contiguous splits into chunks that fit within the configured chunk size minus the overlap budget. When a split alone exceeds the budget, the algorithm recurses into the next separator level.

The sliding window merge applies overlap by popping items from the front of the current chunk buffer until the cumulative length drops below the overlap target. This guarantees a non-trivial overlap between adjacent chunks without breaking the budget. The end of the loop drains any remaining buffer as a final chunk, preserving total content coverage modulo overlap.

## Section Four — Heading-Aware Strategy

The heading-aware chunker groups consecutive LoadedChunks by their meta.headingPath signature. Two inputs with the same path snapshot get merged into one group; a new heading triggers a fresh group. Each group becomes one fragment when its token count fits the budget; otherwise the algorithm delegates to the recursive character chunker, propagating the heading path to each sub-fragment.

Trusting upstream loaders' heading-path metadata avoids re-parsing markdown or HTML. That trust is enforced by the section-walk helper extracted in T0.1, which both remark-md and rehype-html loaders share. The cross-format guarantee is structural: any future loader that populates headingPath gets heading-aware chunking for free without touching chunker code.

## Section Five — Oversize Atomic Tokens

An oversize atomic token is a chunk that exceeds the token budget because the separator hierarchy was exhausted before the split could fit. Real-world examples include long URLs without whitespace, base64-encoded payloads embedded in documents, and hashed identifiers concatenated without delimiters. Forcing such tokens to fit would require breaking inside the token, which would corrupt semantics.

The chunker emits these chunks with the oversize-atomic flag set. The dogfood gate excludes flagged chunks from the within-budget denominator, accepting up to one percent of the total. This keeps the gate honest: it measures structural compliance, not absolute coverage on adversarial inputs. The medium fixture intentionally has zero such cases so the gate reports a clean numerator.

## Section Six — Wiring with R1.5 Pipeline Orchestrator

The pipeline orchestrator slated for R1.5 will compose loaders, chunkers, embedders, and the vector store. Chunkers fit in that pipeline as the second stage: they receive a loader's AsyncIterable output and yield an AsyncIterable of ChunkedFragment values. The orchestrator then promotes each fragment to a persisted Chunk by assigning identity, document binding, collection scope, and timestamps.

This separation has two consequences worth stating plainly. First, chunkers stay isolated from persistence and tenant scope, which keeps unit tests trivial and removes a class of integration bugs. Second, the orchestrator owns the boundary between intermediate and final shapes, so any future Chunk schema evolution does not touch chunker code. The two-type pattern is a small concession to type-system honesty that pays back at every downstream layer.

## Section Seven — Fixture Hygiene

Fixture hygiene matters more than it appears. The medium fixture's byte size, paragraph count, heading distribution, and absence of code blocks are all locked in plan v1.1 EC-2 because the dogfood gate depends on those properties holding constant. A future contributor who reshapes the file casually would silently regress the gate's calibration. The plan and this fixture's comment block are the contract; reviewers should reject any reshape without an accompanying plan version bump.

A related discipline applies to chunk size, overlap, and the separator hierarchy. Those defaults are tuned together against this fixture; changing one without the others usually drops the chunker out of the gate window. The lesson from R1.1 review carries forward: empirical defaults beat tutorial defaults when the goal is to ship a working slice.
