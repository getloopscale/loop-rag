/**
 * Type-level exhaustiveness guard for the SDK's local connector registry (T1.1 / EC-1).
 *
 * `satisfies readonly ConnectorProvider[]` alone proves every entry is a VALID provider.
 * It does NOT prove every provider is PRESENT. This file supplies the other direction,
 * so a provider added to core's union but not to the SDK array is a compile error.
 */
import type { ConnectorProvider } from '@usetheo/rag/contract/connector';

import type { CONNECTOR_PROVIDERS } from './index.js';

// The tuple wrapper defeats union distributivity (nango api-key-scopes.ts:60 idiom).
type MissingFromSdk = [Exclude<ConnectorProvider, (typeof CONNECTOR_PROVIDERS)[number]>] extends [never]
  ? true
  : never;

export const everyCoreProviderIsExposedBySdk: MissingFromSdk = true;
