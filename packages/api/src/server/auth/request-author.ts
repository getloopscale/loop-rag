/** Who a request comes from, for what keeps a record of it. */
import type { Context } from 'hono';

import { peekPrincipal } from '../middleware/auth.js';
import type { Author } from '../store/page-versions.js';

import { ACT_FOR_USER_SCOPE } from './scope-hierarchy.js';

/** The person a platform credential acts for. The LoopScale edge removes it from client requests. */
export const USER_HEADER = 'x-loopscale-user-id';

/**
 * The address of that person, which the platform sends only once it was verified. The edge lets a client send
 * it, so the scope of the credential is the one thing that makes it true.
 */
export const EMAIL_HEADER = 'x-loopscale-user-email';

/**
 * The person the request is for. Only a credential the platform minted for it may name one: for any
 * other the header is ignored, or a caller could pass for whoever it wants.
 */
export function actingUser(c: Context): string | undefined {
  const user = c.req.header(USER_HEADER)?.trim();
  return user && peekPrincipal(c)?.scopes.includes(ACT_FOR_USER_SCOPE) ? user : undefined;
}

/**
 * The names that person goes by at the sources, as `document_readers` has them (#380). Without a verified
 * address there is none, and then no restricted document is within reach.
 */
export function requestReaders(c: Context): string[] {
  const email = c.req.header(EMAIL_HEADER)?.trim();
  return email && peekPrincipal(c)?.scopes.includes(ACT_FOR_USER_SCOPE) ? readersOf(email) : [];
}

/** Empty for what is not an address. */
export function readersOf(email: string): string[] {
  const address = email.toLowerCase();
  const domain = /^[^\s@]+@([^\s@]+)$/.exec(address)?.[1];
  return domain === undefined ? [] : [`user:${address}`, `domain:${domain}`, 'anyone'];
}

/** Undefined when the credential names nobody, as in local development. */
export function requestAuthor(c: Context): Author | undefined {
  const principal = peekPrincipal(c);
  if (principal?.agentId !== undefined) return { kind: 'agent', id: principal.agentId };
  const user = actingUser(c);
  if (user !== undefined) return { kind: 'user', id: user };
  return principal?.keyId === undefined ? undefined : { kind: 'api_key', id: principal.keyId };
}
