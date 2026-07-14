# ROADMAP-v8 M4 ingest cost envelope — 2026-07-14


- chunks ingested: 9
- tokens in / out: 42261 / 21690
- cost: 0.0167 USD
- cost per 1k chunks: 1.8563 USD/1k
- wall-clock: 176243 ms
- ceiling: 3.0000 USD/1k — within budget: YES

Reproduce: `LOOPKNOWLEDGE_INGEST_USD_CEILING=<usd> pnpm --filter looprag-api eval:v8-m4-cost` (requires LOOPKNOWLEDGE_PG_URI + OPENAI_API_KEY).
