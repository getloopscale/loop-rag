/**
 * The database image local development pulls (#303).
 *
 * The LoopScale database image is published as `loopdb` since getloopscale/loop-db#317; `db` is
 * the name it had before. Compose has to pull the published name, so `docker compose up` keeps
 * working once the old name stops receiving versions.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseYamlSafely } from "../../domain/yaml/safe-yaml.js";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../../../../..");
const COMPOSE = join(REPO_ROOT, "docker-compose.yaml");

interface Compose {
  readonly services: Record<string, { readonly image?: string }>;
}

describe("docker-compose.yaml database image", () => {
  const compose = parseYamlSafely(readFileSync(COMPOSE, "utf8")) as Compose;
  const image = compose.services['pgvector']?.image ?? "";

  it("pulls the database image under its published name, loopdb, at a pinned version", () => {
    expect(image).toMatch(/^ghcr\.io\/getloopscale\/loopdb:\d+\.\d+\.\d+$/);
  });
});
