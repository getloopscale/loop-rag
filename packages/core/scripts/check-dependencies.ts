/**
 * Dev-vs-prod dependency linter — the PRIMARY gate of milestone v9-M0.
 *
 * Nothing in this repository observes the artifact it publishes: every CI command
 * resolves modules through the pnpm workspace, so a dependency declared in the wrong
 * manifest block is structurally invisible (pnpm hoists workspace devDependencies from
 * the shared store, and an in-repo import of one always succeeds locally).
 *
 * This script walks every SHIPPED source file of every PUBLISHABLE package with the
 * TypeScript compiler API, resolves each bare import specifier against that package's
 * manifest, and reports the ones a consumer outside the workspace could not resolve.
 *
 * Modelled on the `DevOnly` rule in
 * `.claude/knowledge-base/references/inngest-js/packages/inngest/scripts/checkDependencies.ts:205-209`,
 * with two deliberate divergences documented at their site: the `@types/X` rule (EC-2)
 * and the whole-file dynamic-specifier scan (the peer walks top-level nodes only, which
 * would blind the gate to this repo's `await import()` optional-provider idiom).
 *
 * INVARIANTS: never writes a file, never makes a network call, exits 0 (clean) or 1
 * (findings). Imports are limited to `typescript`, `node:fs` and `node:path` (plan
 * v9-m0 T0.1 acceptance criteria).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import ts from 'typescript';

export type IssueKind = 'Missing' | 'MissingTypes' | 'DevOnly';

export interface ImportSite {
  readonly file: string;
  readonly line: number;
}

export interface Issue {
  readonly pkg: string;
  readonly specifier: string;
  readonly kind: IssueKind;
  readonly typeOnly: boolean;
  readonly sites: ImportSite[];
}

export interface Manifest {
  readonly name?: string;
  readonly private?: boolean;
  readonly files?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

export interface SpecifierUse {
  /** Erased at emit — only needs to resolve at typecheck time. */
  readonly typeOnly: boolean;
  /** `await import(...)` / `loadOptionalModule('...')` — invisible to a top-level walk. */
  readonly dynamic: boolean;
}

/** Typed failure so a malformed tree or workspace aborts loudly instead of degrading to a clean report. */
export class DependencyCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DependencyCheckError';
  }
}

const TEST_FILE = /\.(test|test-d|spec)\.tsx?$/u;
const EXCLUDED_DIRS = new Set(['__tests__', '__mocks__', 'node_modules', 'dist', 'scripts']);

/** `looprag-core/contract/connector` -> `looprag-core`; `lodash/fp` -> `lodash`. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/** `@scope/name` -> `@types/scope__name`; `hast` -> `@types/hast`. */
function typesPackageFor(name: string): string {
  return name.startsWith('@') ? `@types/${name.slice(1).replace('/', '__')}` : `@types/${name}`;
}

function has(block: Readonly<Record<string, string>> | undefined, name: string): boolean {
  return block !== undefined && Object.prototype.hasOwnProperty.call(block, name);
}

function hasTypesPackage(manifest: Manifest, name: string): boolean {
  const types = typesPackageFor(name);
  return (
    has(manifest.dependencies, types) ||
    has(manifest.peerDependencies, types) ||
    has(manifest.devDependencies, types) ||
    has(manifest.optionalDependencies, types)
  );
}

/**
 * An `optionalDependencies` entry promises the package works WITHOUT it. A type-only
 * reference keeps that promise (erased at emit); so does a dynamic `await import`
 * behind a runtime guard. A top-level VALUE import breaks it — the manifest then lies,
 * which is the exact defect class this milestone closes.
 */
function satisfiedByOptional(use: SpecifierUse): boolean {
  return use.typeOnly || use.dynamic;
}

export function classify(name: string, use: SpecifierUse, manifest: Manifest): IssueKind | null {
  if (has(manifest.dependencies, name) || has(manifest.peerDependencies, name)) return null;
  // EC-2: core ships .ts source, so a consumer typechecks it — `@types/X` in any block
  // genuinely satisfies a TYPE-only import of `X`, but never a runtime need.
  if (use.typeOnly && hasTypesPackage(manifest, name)) return null;
  if (has(manifest.optionalDependencies, name)) return satisfiedByOptional(use) ? null : 'DevOnly';
  if (has(manifest.devDependencies, name)) return 'DevOnly';
  return use.typeOnly ? 'MissingTypes' : 'Missing';
}

function isBareSpecifier(specifier: string): boolean {
  if (specifier.startsWith('.') || specifier.startsWith('/')) return false;
  if (specifier.startsWith('node:')) return false;
  return !ts.isExternalModuleNameRelative(specifier) && !isNodeBuiltin(specifier);
}

function isNodeBuiltin(specifier: string): boolean {
  const BUILTINS = new Set([
    'assert', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto', 'dgram',
    'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net', 'os',
    'path', 'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'repl', 'stream',
    'string_decoder', 'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm',
    'worker_threads', 'zlib',
  ]);
  return BUILTINS.has(packageNameOf(specifier));
}

function importIsTypeOnly(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return false; // side-effect import — must resolve at runtime
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false; // default binding survives emit
  const bindings = clause.namedBindings;
  if (bindings === undefined || !ts.isNamedImports(bindings)) return false; // namespace import
  return bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
}

function exportIsTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  if (clause === undefined || !ts.isNamedExports(clause)) return false; // `export * from` survives emit
  return clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly);
}

interface RawUse extends SpecifierUse {
  readonly specifier: string;
  readonly node: ts.Node;
}

/** Top-level import/export declarations — the peer's rule, verbatim in intent. */
function collectStaticUses(source: ts.SourceFile): RawUse[] {
  const uses: RawUse[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      uses.push({
        specifier: statement.moduleSpecifier.text,
        typeOnly: importIsTypeOnly(statement.importClause),
        dynamic: false,
        node: statement,
      });
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      // EC-5: a re-export carries a real runtime specifier an import-only walk misses.
      uses.push({
        specifier: statement.moduleSpecifier.text,
        typeOnly: exportIsTypeOnly(statement),
        dynamic: false,
        node: statement,
      });
    }
  }
  return uses;
}

function dynamicSpecifierOf(node: ts.Node): ts.StringLiteral | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const isImportCall = node.expression.kind === ts.SyntaxKind.ImportKeyword;
  // EC-6: T1.3 centralises every optional import behind loadOptionalModule(specifier, …),
  // whose specifier reaches `import()` as a variable — invisible to a literal-only scan.
  const isLoaderCall = ts.isIdentifier(node.expression) && node.expression.text === 'loadOptionalModule';
  if (!isImportCall && !isLoaderCall) return undefined;
  const first = node.arguments[0];
  return first !== undefined && ts.isStringLiteral(first) ? first : undefined;
}

/**
 * Whole-file scan for dynamic specifiers. This is the one deliberate divergence from the
 * peer (which documents its walk as top-level-only): this repository's optional-provider
 * idiom IS `await import`, so a top-level-only walk would leave the gate blind exactly
 * where T1.3 writes new code.
 */
function collectDynamicUses(source: ts.SourceFile): RawUse[] {
  const uses: RawUse[] = [];
  const visit = (node: ts.Node): void => {
    const literal = dynamicSpecifierOf(node);
    if (literal !== undefined) {
      uses.push({ specifier: literal.text, typeOnly: false, dynamic: true, node: literal });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return uses;
}

function parseSourceFile(absPath: string, displayPath: string): ts.SourceFile {
  const source = ts.createSourceFile(absPath, readFileSync(absPath, 'utf8'), ts.ScriptTarget.Latest, true);
  const diagnostics = (source as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (diagnostics !== undefined && diagnostics.length > 0) {
    const first = ts.flattenDiagnosticMessageText(diagnostics[0]?.messageText, ' ');
    throw new DependencyCheckError(`failed to parse ${displayPath}: ${first}`);
  }
  return source;
}

function listSourceFiles(dir: string, acc: string[]): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return acc; // package without a src/ directory — nothing shipped to audit
  }
  for (const entry of entries) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry)) listSourceFiles(abs, acc);
    } else if (/\.tsx?$/u.test(entry) && !TEST_FILE.test(entry)) {
      acc.push(abs);
    }
  }
  return acc;
}

function readManifest(dir: string): Manifest {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
  } catch (cause) {
    throw new DependencyCheckError(`unreadable manifest at ${join(dir, 'package.json')}: ${String(cause)}`);
  }
}

/**
 * Publishable packages are derived from the workspace, never hard-coded (plan D7
 * consequence): a future fourth package cannot be silently omitted from the audit.
 */
export function discoverPublishablePackages(workspaceRoot: string): string[] {
  const root = readManifest(workspaceRoot) as Manifest & { workspaces?: readonly string[] };
  const globs = root.workspaces ?? [];
  if (globs.length === 0) throw new DependencyCheckError(`no "workspaces" globs in ${workspaceRoot}/package.json`);
  const dirs: string[] = [];
  for (const glob of globs) {
    if (!glob.endsWith('/*')) throw new DependencyCheckError(`unsupported workspace glob: ${glob}`);
    const parent = join(workspaceRoot, glob.slice(0, -2));
    for (const entry of readdirSync(parent)) {
      const dir = join(parent, entry);
      if (statSync(dir).isDirectory() && readManifest(dir).private !== true) dirs.push(dir);
    }
  }
  return dirs.sort();
}

function auditPackage(workspaceRoot: string, pkgDir: string, sink: Map<string, Issue>): void {
  const manifest = readManifest(pkgDir);
  const pkgName = manifest.name ?? relative(workspaceRoot, pkgDir);
  if (manifest.files === undefined) {
    // Publishing everything is itself a packaging defect; report it rather than crash.
    upsert(sink, pkgName, 'package.json#files', 'Missing', false, {
      file: `${relative(workspaceRoot, pkgDir)}/package.json`,
      line: 1,
    });
  }
  for (const abs of listSourceFiles(join(pkgDir, 'src'), [])) {
    const displayPath = relative(workspaceRoot, abs).split(sep).join('/');
    const source = parseSourceFile(abs, displayPath);
    for (const use of [...collectStaticUses(source), ...collectDynamicUses(source)]) {
      if (!isBareSpecifier(use.specifier)) continue;
      const name = packageNameOf(use.specifier);
      const kind = classify(name, use, manifest);
      if (kind === null) continue;
      const line = source.getLineAndCharacterOfPosition(use.node.getStart(source)).line + 1;
      upsert(sink, pkgName, name, kind, use.typeOnly, { file: displayPath, line });
    }
  }
}

function upsert(
  sink: Map<string, Issue>,
  pkg: string,
  specifier: string,
  kind: IssueKind,
  typeOnly: boolean,
  site: ImportSite,
): void {
  const key = `${pkg} ${specifier} ${kind} ${String(typeOnly)}`;
  const existing = sink.get(key);
  if (existing === undefined) {
    sink.set(key, { pkg, specifier, kind, typeOnly, sites: [site] });
    return;
  }
  existing.sites.push(site);
}

export function checkDependencies(workspaceRoot: string): Issue[] {
  const sink = new Map<string, Issue>();
  for (const pkgDir of discoverPublishablePackages(workspaceRoot)) {
    auditPackage(workspaceRoot, pkgDir, sink);
  }
  return [...sink.values()];
}

export function renderIssue(issue: Issue): string[] {
  const kindColumn = issue.kind.padEnd(12, ' ');
  const head = `${kindColumn}${issue.pkg}  ${issue.specifier} (${issue.typeOnly ? 'type' : 'value'})`;
  return [head, ...issue.sites.map((s) => `    ${s.file}:${s.line}`)];
}

export function runCli(
  workspaceRoot: string,
  log: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): number {
  const issues = checkDependencies(workspaceRoot);
  const audited = discoverPublishablePackages(workspaceRoot).length;
  if (issues.length === 0) {
    log(`dependency check: OK (${audited} publishable package(s) audited)`);
    return 0;
  }
  log(`dependency check: ${issues.length} finding(s) across ${audited} publishable package(s)`);
  for (const issue of issues) for (const line of renderIssue(issue)) log(line);
  return 1;
}

/** Nearest ancestor manifest declaring workspace globs — works from the repo root or any package dir. */
export function findWorkspaceRoot(start: string): string {
  let dir = start;
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { workspaces?: unknown };
      if (Array.isArray(manifest.workspaces)) return dir;
    } catch {
      /* keep walking — a missing/!JSON manifest here is not the root */
    }
    const parent = join(dir, '..');
    if (parent === dir) throw new DependencyCheckError(`no workspace root found above ${start}`);
    dir = parent;
  }
}

if (process.argv[1]?.endsWith('check-dependencies.ts') === true) {
  process.exit(runCli(findWorkspaceRoot(process.cwd())));
}
