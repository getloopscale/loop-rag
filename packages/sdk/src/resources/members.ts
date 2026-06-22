/** Members resource (`/v1/members*`) — plan r4-sdk-typescript T2.2. */
import type { CursorPage } from '../pagination.js';
import { APIResource } from '../resource.js';
import type { AddMemberParams, ListQuery, Member, UpdateMemberParams } from '../types.js';

export class Members extends APIResource {
  list(query?: ListQuery): Promise<CursorPage<Member>> {
    return this.client.getPage<Member>('/v1/members', query);
  }
  add(params: AddMemberParams): Promise<Member> {
    return this.client.post<Member>('/v1/members', { body: params });
  }
  update(userId: string, params: UpdateMemberParams): Promise<Member> {
    return this.client.patch<Member>(`/v1/members/${userId}`, { body: params });
  }
  remove(userId: string): Promise<void> {
    return this.client.delete<void>(`/v1/members/${userId}`);
  }
}
