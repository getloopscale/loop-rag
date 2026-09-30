import { describe, expect, it } from 'vitest';

import {
  requestRoleRefusal,
  workerRoleRefusal,
  type RolePosture,
} from './db-role-guard.js';

const contained: RolePosture = {
  role: 'rag_app',
  superuser: false,
  bypassRls: false,
  workerMember: false,
};

describe('requestRoleRefusal', () => {
  it('refuses a superuser request role and names the role to use instead', () => {
    const refusal = requestRoleRefusal({ ...contained, role: 'therag', superuser: true });

    expect(refusal).toContain('"therag"');
    expect(refusal).toContain('superuser');
    expect(refusal).toContain('LOOPKNOWLEDGE_PG_URI');
    expect(refusal).toContain('rag_app');
  });

  it('refuses a request role that holds BYPASSRLS', () => {
    const refusal = requestRoleRefusal({ ...contained, role: 'owner', bypassRls: true });

    expect(refusal).toContain('BYPASSRLS');
  });

  it('accepts a request role that row level security binds', () => {
    expect(requestRoleRefusal(contained)).toBeUndefined();
  });
});

describe('workerRoleRefusal', () => {
  it('refuses a worker role that is not a member of rag_worker', () => {
    const refusal = workerRoleRefusal({ ...contained, role: 'therag_owner' });

    expect(refusal).toContain('"therag_owner"');
    expect(refusal).toContain('rag_worker');
    expect(refusal).toContain('LOOPKNOWLEDGE_PG_URI');
  });

  it('refuses a superuser worker role even when it is a member of rag_worker', () => {
    const refusal = workerRoleRefusal({ ...contained, superuser: true, workerMember: true });

    expect(refusal).toContain('superuser');
  });

  it('accepts a contained member of rag_worker', () => {
    expect(
      workerRoleRefusal({ ...contained, role: 'rag_worker', workerMember: true }),
    ).toBeUndefined();
  });
});
