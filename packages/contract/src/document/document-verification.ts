import { z } from 'zod';

/**
 * `unverified`: nobody said that the text is right, or it changed since. `review_due`: somebody did, and
 * the date they chose has passed.
 */
export const VerificationStateSchema = z.enum(['unverified', 'verified', 'review_due']);
export type VerificationState = z.infer<typeof VerificationStateSchema>;

export const DocumentVerificationSchema = z.object({
  state: VerificationStateSchema,
  verified_by: z.string().nullable(),
  verified_at: z.string().datetime().nullable(),
  /** The date of the next review. */
  verified_until: z.string().datetime().nullable(),
});
export type DocumentVerification = z.infer<typeof DocumentVerificationSchema>;
