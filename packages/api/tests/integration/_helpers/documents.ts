import type PgBoss from 'pg-boss';

import { createApp, type CreateAppOptions } from '../../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../../src/server/auth/auth-verifier.js';

import { getPool } from './db.js';
import { queueDatabase } from '../../support/queue-database.js';

export interface TestResponse {
  readonly status: number;
  readonly headers: Headers;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies of several routes
  readonly body: any;
}

export type TestCall = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<TestResponse>;

export interface SentJob {
  readonly id: string;
  readonly docId: string;
}

/**
 * A queue that records the jobs it accepts. `beforeReturn` runs once, after a job is accepted and
 * before its id goes back to the caller, so a test can place another request in that window.
 */
export function createRecordingQueue(): {
  queue: PgBoss;
  sent: SentJob[];
  onNextSend: (hook: () => Promise<void>) => void;
} {
  const sent: SentJob[] = [];
  let beforeReturn: (() => Promise<void>) | undefined;
  const queue = {
    ...queueDatabase,
    send: async (_name: string, data: { doc_id: string }) => {
      const id = `job_${sent.length + 1}`;
      sent.push({ id, docId: data.doc_id });
      const hook = beforeReturn;
      beforeReturn = undefined;
      if (hook !== undefined) await hook();
      return id;
    },
    cancel: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  } as unknown as PgBoss;
  return {
    queue,
    sent,
    onNextSend: (hook) => {
      beforeReturn = hook;
    },
  };
}

/** An app on the real database whose caller belongs to `workspaceId`. */
export async function createWorkspaceClient(
  workspaceId: string,
  options: CreateAppOptions = {},
  person: Partial<Pick<Principal, 'userId' | 'role' | 'scopes' | 'keyId' | 'agentId'>> = {},
): Promise<TestCall> {
  const authVerifier: AuthVerifier = {
    resolvePrincipal: () =>
      Promise.resolve({
        workspaceId,
        userId: 'usr_default_owner',
        role: 'owner',
        scopes: ['rag:read', 'rag:write', 'rag:delete'],
        ...person,
      }),
    verify: () => Promise.resolve(true),
  };
  const app = createApp({ pool: await getPool(), ...options, authVerifier });
  return async (method, path, body, headers = {}) => {
    const res = await app.request(path, {
      method,
      // `fetch` writes the content type of a form, which has the boundary of its parts.
      headers: { ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }), authorization: 'Bearer test', ...headers },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      // A failure nobody handled answers in plain text.
      body: res.headers.get('content-type')?.includes('json') === true ? (JSON.parse(text) as unknown) : text,
    };
  };
}

export async function seedWorkspaceCollection(workspaceId: string, collectionId: string): Promise<void> {
  const pool = await getPool();
  await pool.query(
    'INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING',
    [workspaceId],
  );
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $1, $2)', [
    collectionId,
    workspaceId,
  ]);
}
