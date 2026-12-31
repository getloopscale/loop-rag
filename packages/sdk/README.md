# looprag

A typed TypeScript client for LoopRag, the retrieval and answers service of LoopScale. Create collections, add documents, search them, and get answers that cite their sources.

It needs Node 20.6 or later.

```bash
npm install looprag
```

## Quickstart

```ts
import { RagClient } from 'looprag';

const client = new RagClient({ apiKey: process.env.LOOPRAG_API_KEY! });

const collection = await client.collections.create({ name: 'handbook' });
const document = await client.documents.createRaw({
  collection_id: collection.id,
  name: 'refunds.md',
  content: 'A refund takes five working days.',
});

// Indexing runs in the background.
let { status } = document;
while (status === 'pending' || status === 'processing') {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  ({ status } = await client.documents.retrieve(document.id));
}

const answer = await client.answers.create({
  collection_id: collection.id,
  question: 'How long does a refund take?',
});
console.log(answer.answer, answer.citations);
```

## Where the requests go

With only an API key, the client calls the LoopScale platform at `app.getloopscale.com`. LoopRag is not open there yet, so for now always give the one of your LoopRag:

```ts
const client = new RagClient({ apiKey, baseURL: 'http://localhost:8787' });
```

## Lists

A list is a page that goes on by itself:

```ts
for await (const document of await client.documents.list({ collection_id: collection.id })) {
  console.log(document.name, document.status);
}
```

`toArray()` reads every page into memory.

## Streaming

```ts
for await (const event of client.answers.stream({ collection_id: collection.id, question })) {
  if (event.type === 'delta') process.stdout.write(event.text);
  if (event.type === 'citations') console.log(event.citations);
}
```

`done` is the last event. Its `outcome` is `no_evidence` when the documents have no answer.

## Errors and retries

A response other than 2xx throws a typed error with the HTTP status. Reads and the creation of documents are tried again after a 429, a 5xx or a broken connection. `maxRetries` changes how many times, and `timeoutMs` how long each attempt may take.

## License

The LoopScale Client License: free to use with a LoopScale service. See `LICENSE`.
