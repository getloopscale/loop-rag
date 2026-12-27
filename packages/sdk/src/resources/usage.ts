/** Usage resource (`/v1/usage`): what the workspace stores and asks, and its limits. */
import { APIResource } from '../resource.js';
import type { WorkspaceUsage } from '../types.js';

export class Usage extends APIResource {
  /** The use and the limits. A null limit is no limit. */
  retrieve(): Promise<WorkspaceUsage> {
    return this.client.get<WorkspaceUsage>('/v1/usage');
  }
}
