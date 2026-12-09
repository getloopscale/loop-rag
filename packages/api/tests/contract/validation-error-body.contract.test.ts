/**
 * A request that fails schema validation answers 422 with the failing fields in
 * `details.fieldErrors`, the shape `ZodError.flatten()` produces. Clients read it to say which
 * field is wrong. The move to zod 4 (#297) changed the wording of the messages but must not change
 * this shape; zod 4 also serializes a bare ZodError differently, so nothing may hand one out as is.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

interface ValidationBody {
  error: string;
  details: { formErrors: string[]; fieldErrors: Record<string, string[] | undefined> };
}

describe('schema validation errors', () => {
  it('answers 422 naming the failing field in details.fieldErrors', async () => {
    const app = createApp();
    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 123 }),
    });

    expect(res.status).toBe(422);
    const body = (await res.json()) as ValidationBody;
    expect(body.error).toBe('validation_error');
    expect(body.details.formErrors).toEqual([]);
    expect(Object.keys(body.details.fieldErrors)).toEqual(['name']);
    expect(body.details.fieldErrors['name']?.length).toBe(1);
    expect(typeof body.details.fieldErrors['name']?.[0]).toBe('string');
  });
});
