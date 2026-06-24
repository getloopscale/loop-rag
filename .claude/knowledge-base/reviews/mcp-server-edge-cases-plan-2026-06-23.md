# Edge Case Review — mcp-server (implementation plan)

Date: 2026-06-23
Plan: knowledge-base/plans/mcp-server-plan.md
Tasks analyzed: 6 (T1.1, T1.2, T2.1, T3.1, T4.1, T5.1)
Edge cases found: 5 (MUST FIX: 2, SHOULD TEST: 1, DOCUMENT: 2)

## MUST FIX

### EC-1: stdout pollution corrupts the JSON-RPC stream
- **Affected task:** T4.1 (also a cross-cutting rule for all of `src/`)
- **Family:** Format / Protocol
- **Scenario:** a stdio MCP server speaks JSON-RPC over **stdout**. Any `console.log` (in our code, or an accidental debug print) writes to the same stream and corrupts the protocol — the host sees malformed frames and the connection breaks. This is the single most common stdio-MCP footgun.
- **Impact:** the server appears to "randomly" fail to connect or drops mid-session; extremely hard to debug from the host side.
- **Suggested fix:** mandate **stderr-only** diagnostics (`console.error`, never `console.log`) across `packages/mcp/src/**`; the bin prints nothing to stdout except via the transport. Add a contract test/lint assertion that `src/**` contains no `console.log(`.

### EC-2: `ingest_document` with neither or both of `text`/`url`
- **Affected task:** T3.1
- **Family:** Input
- **Scenario:** the tool input `{collection_id, text?, url?}` has both optional. Claude could call it with neither (nothing to ingest) or both (ambiguous). Without a guard, "neither" sends an empty/invalid request the SDK rejects with a confusing 422; "both" silently picks one.
- **Impact:** confusing error surfaced to Claude; ambiguous ingest behavior.
- **Suggested fix:** validate "exactly one of `text`/`url`" in the tool (a `.superRefine` on the ZodRawShape, or an explicit check) → return `{isError:true}` with a clear "provide exactly one of text or url" message before calling the SDK.

## SHOULD TEST

### EC-3: empty/whitespace `query` to `ask`/`retrieve`, empty `name` to `create_collection`
- **Affected task:** T3.1
- **Suggested test:** `test_ask_rejects_empty_query` / `test_create_collection_rejects_empty_name` — Zod `z.string().min(1)` on `query`/`name`; assert the tool returns a clear `{isError:true}` (or Zod rejects pre-handler) rather than forwarding an empty string to the API.

## DOCUMENT

### EC-4: `LOOPKNOWLEDGE_API_URL` absent (only KEY required)
- **Affected task:** T1.2
- **Accepted risk:** the SDK exposes `DEFAULT_BASE_URL` (`packages/sdk/src/index.ts` exports it), so an absent `LOOPKNOWLEDGE_API_URL` falls back to the default base URL. Only `LOOPKNOWLEDGE_API_KEY` is mandatory (it has no safe default). `buildSdkClient` throws only on the missing KEY; a missing URL uses the default — document this in the README so operators know the default endpoint.

### EC-5: very large `retrieve`/`ask` result → large text block
- **Affected task:** T2.1
- **Accepted risk:** a high `top_k` retrieval produces a large formatted string. Bounded by the API's `top_k` cap + the caller's chosen `top_k`; the host (Claude) truncates at its own context limit. No client-side truncation needed (YAGNI); revisit only if a real overflow is observed.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 |
| T1.2 | 1 | 0 | 0 | 1 (EC-4) |
| T2.1 | 1 | 0 | 0 | 1 (EC-5) |
| T3.1 | 2 | 1 (EC-2) | 1 (EC-3) | 0 |
| T4.1 | 1 | 1 (EC-1) | 0 | 0 |
| T5.1 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (stderr-only / no-console.log guard) into T4.1 and EC-2 (exactly-one-of text/url) + EC-3 (min(1) query/name tests) into T3.1. EC-4/EC-5 are documentation notes. None require new modules — all are an `if`, a Zod refinement, or a test.
