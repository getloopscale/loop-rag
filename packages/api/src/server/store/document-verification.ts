/** Whether somebody said that a document is right, and until when (#373). */
import type { DocumentVerification, VerificationState } from 'looprag-contract/document';

export interface VerificationRow {
  readonly verified_by: string | null;
  readonly verified_at: Date | null;
  readonly verified_until: Date | null;
}

const UNVERIFIED: DocumentVerification = { state: 'unverified', verified_by: null, verified_at: null, verified_until: null };

/** The state follows the clock, so no job has to change it when the date passes. */
export function toVerification({ verified_by: by, verified_at: at, verified_until: until }: VerificationRow, now = new Date()): DocumentVerification {
  if (by === null || at === null || until === null) return UNVERIFIED;
  return { state: until > now ? 'verified' : 'review_due', verified_by: by, verified_at: at.toISOString(), verified_until: until.toISOString() };
}

/** The same rule in SQL, for a document `d`. */
export const VERIFICATION_STATE_SQL = `CASE WHEN d.verified_until IS NULL THEN 'unverified'
  WHEN d.verified_until > now() THEN 'verified' ELSE 'review_due' END`;

/** As a write asks for it. Null takes the verification away. */
export interface NewVerification {
  readonly by: string;
  readonly until: Date;
}

/** What a write leaves: what it asks for, nothing when the text is another one, or what there was. */
export function nextVerification(
  current: DocumentVerification | undefined,
  asked: NewVerification | null | undefined,
  textChanged: boolean,
): VerificationRow {
  if (asked !== undefined && asked !== null) return { verified_by: asked.by, verified_at: new Date(), verified_until: asked.until };
  if (asked === null || textChanged || current === undefined) return { verified_by: null, verified_at: null, verified_until: null };
  const { verified_by, verified_at, verified_until } = current;
  return {
    verified_by,
    verified_at: verified_at === null ? null : new Date(verified_at),
    verified_until: verified_until === null ? null : new Date(verified_until),
  };
}

export type { VerificationState };
