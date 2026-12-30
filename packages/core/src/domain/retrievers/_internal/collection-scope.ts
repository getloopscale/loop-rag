import type { RetrieveParams } from 'looprag-contract/retrieval';

import type { ParamBuilder } from './param-builder.js';

/** What a collection column is compared with (`= <this>`): one collection, or any of several. */
export function bindCollection(builder: ParamBuilder, collection: RetrieveParams['collection']): string | undefined {
  if (collection === undefined) return undefined;
  return typeof collection === 'string' ? builder.bind(collection) : `ANY(${builder.bind(collection)}::text[])`;
}
