import type { Principal } from '../../auth/auth-verifier.js';

/** Who asked: an agent, a person, or the key when it has no person. */
export const askedBy = ({ agentId, userId, keyId }: Principal): string | null => agentId ?? userId ?? keyId ?? null;
