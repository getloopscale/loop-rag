// A model provider for the isolation journey. It speaks the two OpenAI routes LoopRag calls and
// needs no network. Embeddings count words, so texts that share words are close to each other. An
// answer repeats the passage of the prompt that shares most words with the question, and cites it.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const DIMENSIONS = 1536;
const LATENCY_MS = Number(process.env.MODEL_PROVIDER_LATENCY_MS ?? 0);
/** When each call for embeddings arrived. The load test reads it to check the limit of calls. */
const embeddingCalls = [];

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function embed(text, dimensions = DIMENSIONS) {
  const vector = new Array(dimensions).fill(0);
  for (const word of words(text)) {
    vector[createHash('sha256').update(word).digest().readUInt32BE(0) % dimensions] += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

function answer(messages) {
  const prompt = messages.at(-1).content;
  const [context, question = ''] = prompt.split('\n\nQuestion: ');
  const asked = new Set(words(question));
  const passages = [...context.matchAll(/\[([a-z0-9_]{7,8})\] ([\s\S]*?)(?=\n\n\[[a-z0-9_]{7,8}\] |$)/g)].map(
    ([, id, text]) => ({ id, text, shared: new Set(words(text).filter((word) => asked.has(word))).size }),
  );
  const best = passages.sort((a, b) => b.shared - a.shared)[0];
  return best === undefined ? 'No passage in the prompt.' : `${best.text.replaceAll('\n', ' ')} [${best.id}]`;
}

const routes = {
  '/v1/embeddings': ({ model, input, dimensions, encoding_format: format }) => ({
    object: 'list',
    model,
    data: [input].flat().map((text, index) => {
      const vector = embed(text, dimensions);
      const embedding =
        format === 'base64' ? Buffer.from(Float32Array.from(vector).buffer).toString('base64') : vector;
      return { object: 'embedding', index, embedding };
    }),
    usage: { prompt_tokens: 1, total_tokens: 1 },
  }),
  '/v1/chat/completions': ({ model, messages }) => ({
    id: 'chatcmpl-isolation',
    object: 'chat.completion',
    created: 0,
    model,
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: answer(messages) } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }),
};

createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.url === '/embedding-calls') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(embeddingCalls));
    return;
  }
  if (request.url === '/v1/embeddings') embeddingCalls.push(Date.now());
  await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
  const route = routes[request.url];
  console.log(request.method, request.url, route === undefined ? 404 : 200);
  response.writeHead(route === undefined ? 404 : 200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(route === undefined ? { error: { message: 'unknown route' } } : route(JSON.parse(body))));
}).listen(8080);
