/**
 * The ONLY sanctioned YAML entrypoint in this repository (issue #128, ADR D3).
 *
 * The `schema` parameter is deliberately ABSENT from the signature. This is a facade,
 * not a wrapper: a wrapper *defaults* a safe schema and leaves the unsafe one reachable,
 * and every peer wrapper surveyed was eventually routed around. Here the unsafe modes
 * (`DEFAULT_SCHEMA`, a bare `load()`) are not expressible by any caller, because there is
 * nowhere to express them.
 *
 * `JSON_SCHEMA` implements no custom tags, no code execution, and — the point of
 * GHSA-52cp-r559-cp3m — no `tag:yaml.org,2002:merge`, so `<<` stays a literal key and no
 * merge-key chain can be expanded. It also leaves date-like scalars as strings, which the
 * OKF frontmatter contract depends on (`timestamp?: string`).
 *
 * Enforced mechanically, not by convention: `no-restricted-imports` bans `js-yaml` in all
 * three ESLint configs with a single scoped exemption for this file, and
 * `tests/contract/yaml-import-boundary.contract.test.ts` fails if a second importer appears.
 *
 * Does NOT catch. The caller owns the failure policy (`.claude/rules/error-handling.md § 2`);
 * `okf-frontmatter.ts` is where the fail-closed decision lives, and it must keep living there.
 */
import { JSON_SCHEMA, load } from 'js-yaml';

/** Parses YAML under the safe schema. Throws `YAMLException` on malformed input. */
export function parseYamlSafely(text: string): unknown {
  return load(text, { schema: JSON_SCHEMA });
}
