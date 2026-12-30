# looprag-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) **stdio server** that exposes the LoopScaleRag RAG journeys as tools an LLM host (Claude Code / Claude Desktop) can call — so you can upload documents and ask questions about their content end-to-end.

It is a thin adapter over the zero-dependency [`looprag`](../sdk) → the LoopScaleRag REST API. Two third-party runtime dependencies: the official [`@modelcontextprotocol/sdk`](https://www.npmjs.com/package/@modelcontextprotocol/sdk), and [`jose`](https://www.npmjs.com/package/jose) for validating OAuth access tokens on the streamable-HTTP transport.

## Tools

| Tool | What it does |
|---|---|
| `create_collection` | Create a collection (`name`, optional `description`). |
| `ingest_document` | Ingest a document into a collection — **exactly one** of `content` (raw text) or `url`. |
| `retrieve` | Retrieve relevant chunks (`collection_id`, `query`, optional `strategy` vector/keyword/hybrid, `top_k`, `filter`). |
| `ask` | Grounded answer with **citations** and a **confidence** verdict (`collection_id`, `question`, optional `self_check`, `corrective`, `top_k`). |
| `list_collections` | List collections in the workspace. |
| `connect_source` | Connect an external data source to a collection — one of the 12 providers (google-drive, dropbox, gmail, box, zendesk, salesforce, microsoft-365, notion, github, s3, web, slack) with its credential. |
| `sync_source` | Trigger an incremental sync for a connected source (`connection_id`). |
| `list_sources` | List the connected data sources in the workspace. |
| `get_analytics` | Retrieval + answer usage analytics for the workspace. |

The `ask` tool surfaces the M0 (`self_check`) / M1 (`corrective`) confidence signal alongside the answer and its citations. Credentials passed to `connect_source` are forwarded to the server (which encrypts + vaults them) and are never echoed back.

## Configuration

The server reads two environment variables (env only — never passed as tool arguments, never logged):

| Variable | Required | Default |
|---|---|---|
| `LOOPRAG_API_KEY` | **yes** | — (the server refuses to start without it) |
| `LOOPRAG_API_URL` | no | the SDK's `DEFAULT_BASE_URL` |

## Quickstart

`.mcp.json` (Claude Code / Desktop), with Node 20.6 or later:

```json
{
  "mcpServers": {
    "looprag": {
      "command": "npx",
      "args": ["-y", "looprag-mcp"],
      "env": {
        "LOOPRAG_API_URL": "http://localhost:8787",
        "LOOPRAG_API_KEY": "your-key"
      }
    }
  }
}
```

Restart the host; the `looprag` tools appear. Try: *"create a collection called notes, ingest this text, then ask what it says."*

## Notes

- **stdio only.** The server speaks JSON-RPC over stdout; diagnostics go to stderr. Do not pipe anything else into its stdio.
- **Errors are secret-safe.** A failing API call returns an `isError` result with the HTTP status or error class — never the raw message or your key. The full error is logged to stderr for the operator.
- Pinned to `@modelcontextprotocol/sdk@^1.29.0` (stable v1).

## Streamable HTTP — an OAuth 2.1 resource server

Over streamable HTTP the server is an OAuth 2.1 resource server (the MCP authorization spec,
getloopscale/loop-runtime#477). It is **not** served by this package's `looprag-mcp` bin — which serves
stdio only — but by the looprag server image, which runs the tools against its own API in the
same process as the token's tenant, so the caller's token is never forwarded:

```
command: ["node_modules/.bin/tsx", "src/mcp.ts", "--host", "0.0.0.0", "--port", "18093"]
```

| Variable | Required | Meaning |
|---|---|---|
| `LOOPRAG_MCP_RESOURCE` | **yes** | This server's canonical URI, no trailing slash — the audience every token must carry |
| `LOOPRAG_MCP_OAUTH_ISSUER` | **yes** | Matched exactly against the token `iss` |
| `LOOPRAG_MCP_OAUTH_JWKS_URI` | no | Default `<issuer>.well-known/jwks.json` |
| `LOOPRAG_MCP_SCOPES_SUPPORTED` | no | Comma-separated, advertised in the metadata document |
| `LOOPRAG_MCP_REQUIRED_SCOPES` | no | Comma-separated; a token missing one answers 403 `insufficient_scope` |
| `LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM` | no | `true` to bind plain HTTP off localhost behind a gateway or mesh that terminates TLS |
| `LOOPRAG_PG_URI` | **yes** | The request role (`rag_app`), exactly as for the API server |

The names `LOOPMCP_*`, `LOOPSCALE_OAUTH_ISSUER` and `LOOPSCALE_OAUTH_JWKS_URI`, used up to 0.2.0, still
work for one release. The server logs which name to set.

Every request needs `Authorization: Bearer <access token>` — RS256, `kid` present, issued by
`LOOPRAG_MCP_OAUTH_ISSUER`, audience containing `LOOPRAG_MCP_RESOURCE`, a non-empty `tenant_id`. A missing
or invalid token answers 401 with `WWW-Authenticate: Bearer error="invalid_token",
resource_metadata="…"`. The RFC 9728 metadata is served unauthenticated at
`/.well-known/oauth-protected-resource` and at the path-suffixed form for the resource's path.
API keys are not accepted on this transport. The building blocks are exported from
`looprag-mcp/http`.

## License

The LoopScale Client License: free to use with a LoopScale service. See `LICENSE`.
