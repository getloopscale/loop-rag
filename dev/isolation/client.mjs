// What the scripts of this folder share: calls to the API of LoopRag, with a key of their own.
import assert from 'node:assert/strict';

const { LOOPRAG_URL, LOOPRAG_ADMIN_BOOTSTRAP_TOKEN } = process.env;
let token = LOOPRAG_ADMIN_BOOTSTRAP_TOKEN;

/** The body is sent as JSON, or as a form when it is a `FormData`. */
export async function call(method, path, expected, body) {
  const form = body instanceof FormData;
  const response = await fetch(`${LOOPRAG_URL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(form ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

export async function step(name, run) {
  const startedAt = Date.now();
  const result = await run();
  console.log(`ok  ${name} (${Date.now() - startedAt} ms)`);
  return result;
}

export async function waitUntilEnd(id, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const document = await call('GET', `/v1/documents/${id}`, 200);
    if (document.status === 'ready' || document.status === 'failed') return document;
    assert.ok(Date.now() < deadline, `${id} is still ${document.status} after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export async function waitUntilReady(id, timeoutMs) {
  const { status, failure } = await waitUntilEnd(id, timeoutMs);
  assert.equal(status, 'ready', `indexing of ${id} failed: ${JSON.stringify(failure)}`);
}

/** Creates a key for a workspace. The calls after this one use it. */
export async function useKeyOf(workspace) {
  token = LOOPRAG_ADMIN_BOOTSTRAP_TOKEN;
  const created = await call('POST', '/v1/admin/keys', 201, {
    name: workspace,
    workspace_id: workspace,
    scopes: ['rag:read', 'rag:write', 'rag:delete'],
  });
  assert.ok(typeof created.raw_key === 'string', `no key in ${Object.keys(created)}`);
  token = created.raw_key;
}
