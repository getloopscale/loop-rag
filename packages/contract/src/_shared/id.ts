import { createId } from '@paralleldrive/cuid2';
import { z } from 'zod';

export class PrefixError extends Error {
  constructor(prefix: string, reason: string) {
    super(`Invalid id prefix "${prefix}": ${reason}`);
    this.name = 'PrefixError';
  }
}

const PREFIX_REGEX = /^[a-z0-9]{2,4}$/;

function assertValidPrefix(prefix: string): void {
  if (!PREFIX_REGEX.test(prefix)) {
    throw new PrefixError(prefix, 'must be 2-4 lowercase alphanumeric chars');
  }
}

export function makeId<P extends string>(prefix: P): `${P}_${string}` {
  assertValidPrefix(prefix);
  return `${prefix}_${createId()}`;
}

export function IdSchema<P extends string>(prefix: P): z.ZodString {
  assertValidPrefix(prefix);
  return z.string().regex(new RegExp(`^${prefix}_[a-z0-9]{24}$`));
}
