# looprag-contract

Zod schemas and TypeScript types for the LoopScaleRag REST API (`/v1`). The server validates requests with these schemas, and `looprag` and `looprag-mcp` type their calls with them, so all three agree on the wire format.

```bash
npm install looprag-contract
```

```ts
import { RetrieveParamsSchema, type RetrieveParams } from 'looprag-contract/retrieval';

const params: RetrieveParams = RetrieveParamsSchema.parse({ query: 'refund policy', top_k: 5 });
```

Each resource has its own subpath: `_shared`, `answer`, `chunk`, `collection`, `connector`, `document`, `element`, `retrieval` and `webhook`. The package root re-exports all of them.

Most applications want [`looprag`](https://www.npmjs.com/package/looprag), the typed client, which depends on this package.

## License

The LoopScale Client License: free to use with a LoopScale service. See [LICENSE](LICENSE).
