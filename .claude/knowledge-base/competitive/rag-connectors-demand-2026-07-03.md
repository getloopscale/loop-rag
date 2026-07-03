# RAG Knowledge Connectors — Cross-Market Demand Analysis (2026-07-03)

Deep research (real web fetch) into which data-source connectors RAG products offer,
across three market segments. Every claim traces to a fetched URL (see per-segment notes).
Goal: rank the next connectors for theo-rag's M14+ catalogue.

## Segments researched

1. **RAG-as-a-Service startups** — Ragie, Vectorize, Carbon (historical; Perplexity-acquired), Graphlit, Needle.
2. **Ingestion / ETL-for-RAG** — Unstructured.io, LlamaCloud/LlamaHub, Airbyte, Cognee, Firecrawl/Apify.
3. **Cloud managed-RAG + enterprise search** — AWS Bedrock KB, Google Gemini Enterprise (Vertex/Agentspace), Azure AI Search, Cloudflare AI Search, Glean (275+), Sana (100+).

## Cross-segment meta-ranking (appears in the top tier of how many of the 3 segments)

| Connector | Seg 1 (SaaS) | Seg 2 (ETL) | Seg 3 (Cloud/Ent) | Auth model | theo-rag |
|---|:--:|:--:|:--:|---|---|
| **Google Drive** | 5/5 | top | 4/6 | OAuth2 + refresh | ✅ HAVE (M12) |
| **Notion** | 5/5 | 3 | 3 | OAuth2 no-refresh | ✅ HAVE (M13) |
| **SharePoint / OneDrive (M365)** | 5/5 | top | **#1** | OAuth2 + refresh (MS Graph) | ❌ gap |
| **Confluence** | 5/5 | 3 | 4 | OAuth2 / API token | ❌ gap |
| **Amazon S3** | 4/5 | top | 3 | **IAM / API key (non-OAuth)** | ❌ gap |
| **Slack** | 3 | top | 3 | OAuth2 (bot token) | ❌ gap |
| **Web crawler / URL** | 4/5 | 3 | 3 (AWS/CF/Google) | **none (non-OAuth)** | ❌ gap |
| **Dropbox** | 5/5 | 1 | 3 | OAuth2 + refresh | ❌ gap |
| **Gmail** | 5/5 | (Google) | (Gmail) | OAuth2 + refresh | ❌ gap |
| **Jira** | 3 | 3 | 3 | OAuth2 / API token | ❌ gap |
| **GitHub** | 4/5 | 1 | 3 | OAuth2 / PAT | ❌ gap |
| **Salesforce** | 4/5 | 1 | 4 | OAuth2 + refresh | ❌ gap |
| **Confluence+Jira (Atlassian)** | — | — | — | one OAuth app covers both | ❌ gap |

### The "table-stakes 7" every serious RAG platform ships
Google Drive · Notion · **SharePoint/OneDrive** · **Confluence** · **Amazon S3** · Dropbox · Gmail.
→ theo-rag has 2 of 7. The 5 gaps are the highest-demand next builds.

### Structural insight (load-bearing)
- **Cloud managed-RAG (AWS/Azure/Cloudflare) is storage-first** — they ship only 3–6 first-class connectors (S3/SharePoint/Confluence/Web/Drive/OneDrive). What large customers demand **first** = this short list.
- **Breadth (60–275 connectors) lives with Google Gemini Enterprise + enterprise-search (Glean/Sana)** — the long SaaS tail (Slack/Jira/ServiceNow/Box/GitHub/Zendesk) is demanded **eventually**, not first.
- **Two auth axes:** OAuth2-refresh (Drive/MS365/Slack/Dropbox/Salesforce), OAuth2-no-refresh (Notion — proven M13), **non-OAuth API-key/IAM (S3, Azure Blob, Web-crawler)**. theo-rag has proven only the two OAuth axes; a non-OAuth connector proves the vault/token-service is optional.

## Recommendation for M14+ (two viable directions)

**Direction A — Breadth by demand (Microsoft 365 / SharePoint + OneDrive).**
The #1 enterprise gap. One Microsoft Graph OAuth app covers **both** OneDrive + SharePoint (delta-query incremental cursor ≈ Drive's changes API). Same OAuth2-refresh pattern as Google Drive → near-zero framework risk, maximum enterprise demand. Highest ROI single build.

**Direction B — Breadth by auth-model (Amazon S3 or Web-crawler).**
Both non-OAuth (IAM/API-key or none). Proves the framework generalizes across **auth models** (currently only OAuth). S3 = universal "dump your docs" baseline; Web-crawler = the one source every cloud RAG offers and a distinct category. Simpler auth, but a new sync shape (object-listing / crawl frontier).

**Suggested sequence:** M14 = **SharePoint/OneDrive** (demand #1, framework-proven), M15 = **Amazon S3 or Web-crawler** (auth-model generalization), M16 = **Slack** or **Confluence+Jira** (Atlassian two-in-one).

## Honesty / limits
- Carbon: docs refused fetch (reconstructed from changelogs; API shut down ~2026-03-31). Needle: JS-SPA 404'd (partial subset). LlamaHub/Airbyte/Apify: hundreds of connectors — featured subset only, not full catalog. Glean list paginated at "G". Auth models asserted only where vendor docs stated them. Top-6 ranking robust; positions 7–12 close (±1–2).
- Primary sources: ragie.ai/connectors, docs.vectorize.io, graphlit.com/guides/data-connectors, docs.unstructured.io/api-reference/workflow/sources/overview, developers.llamaindex.ai/.../data_sources, airbyte.com/connectors, docs.aws.amazon.com/bedrock/.../data-source-connectors.html, docs.cloud.google.com/agentspace/.../introduction-to-connectors, learn.microsoft.com/.../search-indexer-overview, developers.cloudflare.com/ai-search/configuration/data-source, glean.com/connectors, sanalabs.com/products/sana/integrations.
