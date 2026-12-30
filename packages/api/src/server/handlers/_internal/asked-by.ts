import type { Context } from 'hono';

import { requestAuthor } from '../../auth/request-author.js';
import { getPrincipal } from '../../middleware/auth.js';

/**
 * Who asked. The platform asks for many people with one credential, and names the person of each
 * request. A key of a member is that member, whichever of their keys it is.
 */
export function askedBy(c: Context): string | null {
  const author = requestAuthor(c);
  if (author !== undefined && author.kind !== 'api_key') return author.id;
  return getPrincipal(c).userId ?? author?.id ?? null;
}
