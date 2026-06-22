/**
 * `APIResource` base (plan r4-sdk-typescript T2.2, ADR D1 / Blueprint § T1).
 * Holds a back-reference to the client; resource methods delegate to it and
 * never touch the transport directly.
 */
import type { RagClient } from './client.js';

export abstract class APIResource {
  protected readonly client: RagClient;
  constructor(client: RagClient) {
    this.client = client;
  }
}
