# M1 Plan 1 — Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A headless core that opens a world folder, parses every file, resolves links, computes visibility audiences, builds and incrementally updates the SQLite index, and reports problems through `purana check` / `purana index`.

**Architecture:** pnpm monorepo. `@purana/core` is pure TypeScript behind adapter interfaces (`FileStore`, `Watcher`, `Database`, `Platform`), with in-memory test adapters exported from `@purana/core/testing`. `@purana/adapter-node` implements the adapters on Node (`node:sqlite`, chokidar, `node:crypto`). `@purana/cli` wires them into commands. No Electron UI in this plan; Electron is used only for the SQLite spike.

**Tech Stack:** Node 24 LTS, TypeScript 5 (strict, ESM, `NodeNext`), pnpm workspaces, Vitest, ESLint (flat config), `yaml` (CST-preserving), `mdast-util-from-markdown` + `micromark-extension-gfm` + `mdast-util-gfm`, `picomatch`, `chokidar` v4, `node:sqlite`, Electron (spike only).

**Spec:** `docs/superpowers/specs/2026-11-06-milestone-1-core-design.md` (sections cited as §n).

## Plan series for M1

Each plan ends in working, tested software. Later plans are written after the previous one lands, against the real interfaces.

| # | Plan | Delivers | Needs |
|---|---|---|---|
| **1** | **Foundations (this plan)** | monorepo, SQLite decision, adapters, parsing, ids, visibility primitives, templates (read-only), index + incremental sync, `purana check`/`index` | — |
| 2 | Change API and live world | atomic writes with BOM/EOL preservation, journal, undo/redo, self-write suppression, watcher loop, conflict detection + 3-way merge, duplicate-id/sync-conflict resolution, rename + link rewrite, id auto-assign, template migration + "Migrate all" | 1 |
| 3 | Projection and export | `project()`, leak checklist §10.3, query blocks, projected DB, slugs, image re-encode, static site, manifests + newly-visible diff, `purana export`, canary suite | 1 (2 for manifests only) |
| 4 | Generators | generator parser + engine, learn lists, packs, favourites, `generators` links, drafts model | 1, 2 |
| 5 | Read-only MCP | `purana mcp`, DM + players-only modes, tools §12.3, canaries over MCP | 1, 3 |
| 6 | Desktop shell and read view | Electron shell + security settings, `CoreApi`, design tokens, icon registry, Storybook, article view, problems panel, badges, view-as-player, export dialog, generator panel | 2, 3, 4 |
| 7 | Editor | TipTap minimal-save round trip, opaque nodes, fields panel, raw mode, conflict bar, round-trip corpus, Playwright flows, `docs/syntax.md` finalised | 6 |

## Global Constraints

- No native Node modules anywhere (§2.2). `pnpm install` must succeed with no C/C++ toolchain.
- `packages/core/src` must not import `node:*`, `fs`, `path`, `electron`, or use `process`, `Buffer`, `require`, `__dirname`; DOM types are not available to it (§2.2).
- All paths inside core are world-relative POSIX paths (`People/Maren Vos.md`), never absolute, never `\`.
- TypeScript `strict: true`; ESM only.
- Supported platforms: macOS, Windows, Linux — CI runs tests on all three.
- Every commit carries `Signed-off-by:` (`git commit -s`) (§16).
- Every new source file starts with `// SPDX-License-Identifier: AGPL-3.0-or-later` (`MIT` in `@purana/plugin-api`) (§16, `AGENTS.md`).
- Dependencies must be AGPL-3.0-compatible; CI license check (§16).
- Test fixtures are synthetic only (§15.1). Sample world name: *The Shattered Coast*.
- Visibility fails closed: absent / malformed / unknown-id → audience ∅ (DM only) (§9.1).
- SQL never writes the world; the index is derived and deletable (§6.1).
- Reserved viewer ids: `dm`, `everyone`, `public`, `inherit` (§3.1).
- Index location `.purana/index.sqlite`, WAL mode, `meta.schema_version` = the `SCHEMA_VERSION` constant (`'2'` after Task 12 added `links.target_key`) (§6).
- Problem codes are stable strings (§14).

## Review Focus

1. **CRLF and BOM files** (files saved on Windows or by other editors) — frontmatter, `id` and visibility must be read exactly as from LF files. Test added in Task 5.
2. **Unicode normalisation of titles** — a file named in NFD (macOS-style `Café`) must resolve from a wikilink typed in NFC. Test added in Task 8.
3. **Case-only rename on a case-insensitive file system** (`maren vos.md` → `Maren Vos.md`) — must be recorded as a rename by id, not delete + create. Test added in Task 12.
4. **Visibility markers in indented or quoted lines** (`> %% purana:visible dm %%`, marker inside a list item) — must never silently widen visibility: either a valid marker or malformed → DM-only. Test added in Task 6.
5. **File vanishes or changes between listing and reading** (sync clients, editors saving) — indexing must skip it without crashing and pick it up on the next sync. Tests added in Tasks 10 and 12.

---

## File Structure

```
package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.js, vitest.workspace.ts
.github/workflows/ci.yml, .github/workflows/dco.yml
CONTRIBUTING.md
scripts/check-licenses.mjs
docs/decisions/0001-sqlite-engine.md
spikes/electron-sqlite/                     Electron utility-process check for node:sqlite
packages/core/
  package.json                              exports "." and "./testing"
  tsconfig.json                             lib ES2023, types [] (no node, no DOM)
  src/globals.d.ts                          TextEncoder/TextDecoder declarations only
  src/index.ts                              public exports
  src/adapters.ts                           FileStore, Watcher, Database, DbConnection, Platform, ImageCodec, FileInfo, FsEvent, Disposable
  src/problems.ts                           Problem type, ProblemCode union, helpers
  src/ids/ulid.ts                           monotonic ULID factory
  src/world/settings.ts                     purana.yaml parsing → WorldSettings + ViewerRegistry
  src/world/classify.ts                     classifyPath, sync-conflict name detection
  src/parse/frontmatter.ts                  splitFrontmatter (BOM, EOL, YAML errors)
  src/visibility/audience.ts                normaliseVisibility, viewerPrincipals, isVisibleTo, intersect
  src/visibility/regions.ts                 parseVisibilityRegions (markers, fences, nesting)
  src/markdown/wikilink.ts                  micromark + mdast extension for [[…]] and ![[…]]
  src/markdown/parse.ts                     parseBody, extractBodyFacts (links, tags, text runs)
  src/links/resolve.ts                      buildLinkCatalog, resolveLink, normaliseKey
  src/templates/template.ts                 parseTemplate, Template types, checkFieldValues
  src/world/entry-facts.ts                  extractEntryFacts (one file → EntryFacts)
  src/world/load.ts                         scanWorld (FileStore → WorldScan)
  src/index/schema.ts                       SCHEMA_VERSION, schema SQL, public views
  src/index/writer.ts                       writeEntryFacts, deleteEntry, re-resolve links
  src/index/world-index.ts                  openIndex, WorldIndex (rebuild, sync, updatePaths)
  src/testing/index.ts                      memoryFileStore, memoryWatcher, testPlatform, sampleWorld, generateWorld
  test/…                                    Vitest tests (may import @purana/adapter-node)
packages/adapter-node/
  src/file-store.ts, src/watcher.ts, src/platform.ts, src/database.ts, src/query-worker.ts, src/index.ts
  test/…
packages/cli/
  src/main.ts (main(argv, io) → exit code), src/bin.ts, src/commands/check.ts, src/commands/index.ts
  test/…
bench/index-10k.bench.ts
```

---

### Task 1: Monorepo scaffold, boundaries and CI

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `vitest.workspace.ts`, `.gitignore` (add `node_modules/`, `dist/`, `coverage/`)
- Create: `packages/core/{package.json,tsconfig.json,src/index.ts,src/globals.d.ts}`, `packages/adapter-node/{package.json,tsconfig.json,src/index.ts}`, `packages/cli/{package.json,tsconfig.json,src/main.ts}`
- Create: `.github/workflows/ci.yml`, `.github/workflows/dco.yml`, `scripts/check-licenses.mjs`
- Modify: `CONTRIBUTING.md`, `AGENTS.md` (only if a command name differs from what they list)
- Test: `packages/core/test/boundary.test.ts`

**Interfaces:**
- Produces: workspace packages `@purana/core` (exports `.` and `./testing`), `@purana/adapter-node`, `@purana/cli`; root scripts `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm licenses:check`.

- [ ] **Step 1: Create the workspace.** Root `package.json` with `"private": true`, `"type": "module"`, `"engines": { "node": ">=24" }`, `packageManager` pinned to the installed pnpm. `pnpm-workspace.yaml`: `packages: ["packages/*", "apps/*", "spikes/*"]`. `tsconfig.base.json`: `strict`, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, `declaration`, `composite`. Core's `tsconfig.json` sets `"lib": ["ES2023"]` and `"types": []`; `src/globals.d.ts` declares only `TextEncoder` and `TextDecoder`.

- [ ] **Step 2: Write the failing boundary test** `packages/core/test/boundary.test.ts`: runs ESLint (Node API) on two in-memory snippets linted as if located at `packages/core/src/x.ts`:

```ts
it('rejects node imports in core src', async () => {
  const msgs = await lintAsCore(`import { readFile } from 'node:fs';`);
  expect(msgs.map(m => m.ruleId)).toContain('no-restricted-imports');
});
it('rejects node globals in core src', async () => {
  const msgs = await lintAsCore(`export const x = process.env.HOME;`);
  expect(msgs.map(m => m.ruleId)).toContain('no-restricted-globals');
});
it('allows pure imports', async () => {
  expect(await lintAsCore(`import { parse } from 'yaml'; export const p = parse;`)).toEqual([]);
});
```

- [ ] **Step 3: Run** `pnpm vitest run packages/core/test/boundary.test.ts` — Expected: FAIL (no ESLint config).

- [ ] **Step 4: Write `eslint.config.js`** with typescript-eslint recommended, and for `packages/core/src/**`: `no-restricted-imports` patterns `node:*`, `fs`, `fs/*`, `path`, `os`, `crypto`, `child_process`, `worker_threads`, `electron`, `@purana/adapter-node`; `no-restricted-globals` for `process`, `Buffer`, `require`, `__dirname`, `__filename`, `window`, `document`.

- [ ] **Step 5: Run** the boundary test — Expected: PASS.

- [ ] **Step 6: CI and policy files.**
  - `ci.yml`: on push/PR, matrix `ubuntu-latest`, `macos-latest`, `windows-latest`; steps: checkout, setup Node 24, pnpm install `--frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check` (ubuntu only). A separate non-blocking job `bench` (ubuntu, `continue-on-error: true`) runs `pnpm bench` (added in Task 13).
  - `dco.yml`: on PR, fail if any commit in the PR lacks a `Signed-off-by:` line matching its author email (`git log --format='%ae%n%b' base..head` check in a shell step).
  - `scripts/check-licenses.mjs`: runs `pnpm licenses list --json --prod`, fails listing any package whose license is not in the allowlist `MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense, Python-2.0, MPL-2.0, LGPL-3.0-or-later, AGPL-3.0-or-later, GPL-3.0-or-later, CC-BY-4.0`.
  - `CONTRIBUTING.md`, `AGENTS.md` and `REVIEW.md` already exist. Check that the commands they list (`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm licenses:check`, `pnpm bench`) match the root scripts. Update the docs if a name differs.

- [ ] **Step 7: Verify.** Run `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm licenses:check` — Expected: all exit 0.

- [ ] **Step 8: Commit** `git add -A && git commit -s -m "chore: scaffold monorepo with core import boundaries and CI"`

---

### Task 2: Core adapter interfaces, problems and ULIDs

**Files:**
- Create: `packages/core/src/adapters.ts`, `packages/core/src/problems.ts`, `packages/core/src/ids/ulid.ts`
- Create: `packages/core/src/testing/index.ts` (in-memory adapters only in this task)
- Test: `packages/core/test/ulid.test.ts`, `packages/core/test/memory-adapters.test.ts`

**Interfaces:**
- Produces (all exported from `@purana/core`):
  - The interfaces of §2.3 verbatim, plus `type FileInfo = { path: string; size: number; mtimeMs: number }`, `type FsEvent = { type: 'add' | 'change' | 'unlink'; path: string }`, `type Disposable = { dispose(): void }`. `FileStore.read` rejects with `FileNotFoundError` (exported class, `.path`) when missing. `Watcher.watch(root, cb)` takes `root = ''` for the world root.
  - `type Severity = 'error' | 'warning' | 'info'`; `interface Problem { path: string; code: ProblemCode; severity: Severity; message: string; startOffset?: number; data?: unknown }`; `ProblemCode` is a string-literal union, initially: `settings.missing`, `settings.invalid`, `settings.unknown-key`, `settings.reserved-viewer-id`, `settings.nested-group`, `settings.duplicate-viewer-id`, `frontmatter.invalid-yaml`, `id.missing`, `id.invalid`, `id.duplicate`, `file.sync-conflict`, `file.unreadable`, `link.ambiguous`, `link.unresolved`, `visibility.malformed-value`, `visibility.unknown-id`, `visibility.malformed-marker`, `visibility.unclosed-marker`, `visibility.unmatched-close`, `visibility.possible-typo`, `template.invalid`, `template.reserved-key`, `template.version-not-raised`, `template.unknown`, `field.kind-mismatch`, `field.required-missing`.
  - `createUlidFactory(platform: Pick<Platform, 'now' | 'randomBytes'>): () => string` and `isUlid(s: string): boolean`.
- Produces (from `@purana/core/testing`): `memoryFileStore(files?: Record<string, string | Uint8Array>): FileStore & { snapshot(): Record<string, string>; setMtime(path: string, ms: number): void }` (every write or rename sets the file's `mtimeMs` from an internal counter that strictly increases), `memoryWatcher(): Watcher & { emit(e: FsEvent): void }`, `testPlatform(opts?: { seed?: number; now?: number }): Platform & { advance(ms: number): void }` (deterministic random; SHA-256 implemented in pure TS for tests).

- [ ] **Step 1: Write failing tests.**

```ts
// ulid.test.ts
const p = testPlatform({ seed: 1, now: 1_762_400_000_000 });
const next = createUlidFactory(p);
it('is 26 Crockford chars', () => expect(next()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/));
it('is strictly increasing within one millisecond', () => {
  const ids = Array.from({ length: 1000 }, next);
  expect([...ids].sort()).toEqual(ids); expect(new Set(ids).size).toBe(1000);
});
it('encodes time in the first 10 chars', () => { const a = next(); p.advance(1); expect(next().slice(0,10) > a.slice(0,10)).toBe(true); });
it('isUlid rejects lowercase and I/L/O/U', () => { expect(isUlid('01jc9x4zq6m5b8t2r7w3n0kdya')).toBe(false); expect(isUlid('01JC9X4ZQ6M5B8T2R7W3N0KDYU')).toBe(false); });

// memory-adapters.test.ts
it('sha256 matches the known vector', async () =>
  expect(await testPlatform().sha256(new TextEncoder().encode('abc')))
    .toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
it('read of a missing file rejects with FileNotFoundError', async () =>
  await expect(memoryFileStore().read('x.md')).rejects.toBeInstanceOf(FileNotFoundError));
it('list is recursive and returns POSIX paths', async () => { /* files a/b/c.md, d.md → ['a/b/c.md','d.md'] */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/ulid.test.ts packages/core/test/memory-adapters.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the interfaces, problems module, ULID factory (monotonic: same ms → increment the 80-bit random part), and in-memory adapters.
- [ ] **Step 4: Run** the tests — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): adapter interfaces, problem codes, ULIDs, in-memory adapters"`

---

### Task 3: SQLite engine spike and Node `Database` adapter

Settles the "SQLite selection" gate in §2.3 before anything depends on it.

**Files:**
- Create: `packages/adapter-node/src/database.ts`, `packages/adapter-node/src/query-worker.ts`
- Create: `spikes/electron-sqlite/{package.json,main.mjs,checks.mjs}`
- Create: `docs/decisions/0001-sqlite-engine.md`
- Test: `packages/adapter-node/test/database.test.ts`

**Interfaces:**
- Consumes: `Database`, `DbConnection` from Task 2.
- Produces: `createNodeDatabase(opts?: { rootDir?: string }): Database` from `@purana/adapter-node`. Relative paths passed to `open` resolve against `rootDir`. `readwrite` connections run in-process and enable WAL (`PRAGMA journal_mode=WAL`). `readonly` connections run in a forked child process (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`; amended during execution because `worker.terminate()` cannot interrupt a native SQLite step — see `docs/decisions/0001-sqlite-engine.md`); `all(sql, params, { timeoutMs, maxRows })` SIGKILLs the child when `timeoutMs` elapses and rejects with `QueryTimeoutError` (exported), then a fresh child is started for the next call. `maxRows` stops iteration and returns the first `maxRows` rows.

- [ ] **Step 1: Write failing tests** (all must pass under plain Node):

```ts
const db = createNodeDatabase();
it('has FTS5 unicode61 and trigram', async () => {
  const c = await db.open(':memory:', 'readwrite');
  await c.exec(`CREATE VIRTUAL TABLE w USING fts5(t, tokenize='unicode61 remove_diacritics 2');
                CREATE VIRTUAL TABLE g USING fts5(t, tokenize='trigram');
                INSERT INTO w VALUES ('Café harbour'); INSERT INTO g VALUES ('潮見の港町');`);
  expect(await c.all(`SELECT t FROM w WHERE w MATCH 'cafe'`)).toHaveLength(1);
  expect(await c.all(`SELECT t FROM g WHERE g MATCH '港町'`)).toHaveLength(1);
});
it('has JSON1', async () => { /* SELECT json_extract('{"a":2}','$.a') → 2 */ });
it('uses WAL for file databases', async () => { /* tmp file; PRAGMA journal_mode → 'wal' */ });
it('readonly connections reject writes', async () => { /* open tmp file readonly; run INSERT → rejects */ });
it('times out a runaway query within timeout + 1s', async () => {
  const ro = await db.open(tmpFile, 'readonly'); const t0 = Date.now();
  await expect(ro.all(`WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM r) SELECT count(*) FROM r`, [], { timeoutMs: 2000 }))
    .rejects.toBeInstanceOf(QueryTimeoutError);
  expect(Date.now() - t0).toBeLessThan(3000);
  expect(await ro.all('SELECT 1 AS x')).toEqual([{ x: 1 }]); // usable afterwards
});
it('caps rows at maxRows', async () => { /* 5000-row CTE with maxRows 1000 → length 1000 */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/adapter-node/test/database.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `database.ts` + `query-worker.ts` on `node:sqlite` (`DatabaseSync`; readonly via `new DatabaseSync(path, { readOnly: true })`; timeouts by `worker.terminate()`).
- [ ] **Step 4: Run** the tests — Expected: PASS.
- [ ] **Step 5: Electron check.** `spikes/electron-sqlite`: `main.mjs` (Electron main, no window) starts `utilityProcess.fork('checks.mjs')`; `checks.mjs` imports `@purana/adapter-node`, runs the same six checks, posts `{ ok, failures }` to the parent; main prints JSON and exits 0/1. Pin `electron` to the current stable release. Run `pnpm --filter electron-sqlite start` — Expected: `{"ok":true,"failures":[]}` and exit 0.
- [ ] **Step 6: Record the decision** in `docs/decisions/0001-sqlite-engine.md`: Electron version, its Node and SQLite versions (`SELECT sqlite_version()`), results of all six checks in Node and in the utility process, decision. **If any check fails in either runtime:** stop, record the failure, and re-implement `createNodeDatabase` on `node-sqlite3-wasm` with the same interface; Steps 1–5 must then pass unchanged. Do not proceed to Task 10 until this file says which engine is used.
- [ ] **Step 7: Commit** `git commit -s -m "feat(adapter-node): SQLite Database adapter with query timeouts; record engine decision"`

---

### Task 4: Node `FileStore`, `Watcher` and `Platform`

**Files:**
- Create: `packages/adapter-node/src/{file-store.ts,watcher.ts,platform.ts}`
- Test: `packages/core/test/contracts/file-store.contract.ts` (shared suite), `packages/core/test/memory-file-store.test.ts`, `packages/adapter-node/test/file-store.test.ts`, `packages/adapter-node/test/watcher.test.ts`

**Interfaces:**
- Consumes: Task 2 interfaces.
- Produces: `createNodeFileStore(rootDir: string): FileStore`, `createNodeWatcher(rootDir: string): Watcher`, `createNodePlatform(): Platform` from `@purana/adapter-node`. `fileStoreContract(name: string, make: (files) => Promise<FileStore>)` exported from `packages/core/test/contracts/file-store.contract.ts` for reuse.

- [ ] **Step 1: Write the shared contract suite and the two runners.** Cases: `list` recursive with POSIX paths and correct `size`; `read` missing → `FileNotFoundError`; `writeAtomic` creates a new file in an existing directory and replaces existing content; after `writeAtomic` no file matching `/\.purana-tmp-/` remains in the directory; `rename` moves; `remove` deletes; `stat` missing → `null`; non-ASCII names (`Places/潮見.md`, `Café.md`) round-trip through `list`/`read`.
- [ ] **Step 2: Node-only tests.** `writeAtomic` writes to `<dir>/.<name>.purana-tmp-<random>` then renames (assert by spying `fs.promises.rename` called with a matching temp path); watcher emits `add`, `change`, `unlink` with world-relative POSIX paths within 2 s for a file in a nested folder, and ignores paths under `.purana/` and any dot-folder.
- [ ] **Step 3: Run** `pnpm vitest run packages/core/test/memory-file-store.test.ts packages/adapter-node/test` — Expected: Node runner FAIL.
- [ ] **Step 4: Implement** the three Node adapters (`fsync` file then rename then best-effort directory `fsync`, skipping directory `fsync` on Windows; chokidar with `ignoreInitial: true`, `ignored` dot-segments; `node:crypto` for `sha256`/`hmacSha256`/`randomBytes`).
- [ ] **Step 5: Run** — Expected: PASS on all three CI OSes.
- [ ] **Step 6: Commit** `git commit -s -m "feat(adapter-node): file store with atomic writes, watcher, platform"`

---

### Task 5: World settings, path classification and frontmatter splitting

**Files:**
- Create: `packages/core/src/world/settings.ts`, `packages/core/src/world/classify.ts`, `packages/core/src/parse/frontmatter.ts`
- Test: `packages/core/test/settings.test.ts`, `packages/core/test/classify.test.ts`, `packages/core/test/frontmatter.test.ts`

**Interfaces:**
- Produces:
  - `parseSettings(text: string): { settings: WorldSettings; problems: Problem[] }` where `WorldSettings = { format: number; name: string; language: string; modules: Record<string, unknown>; players: { id: string; name: string }[]; groups: { id: string; name: string; members: string[] }[]; ids: { autoAssign: 'ask' | 'always' | 'never' }; ignore: string[]; export: { targets: { id: string; viewer: string; out: string; allowUserImport: boolean }[]; siteTitle: string | null; customCss: string | null }; passthroughKeys: string[] }`. Defaults: `language 'en'`, `autoAssign 'ask'`, empty lists. Invalid viewers (reserved id, duplicate id, group member that is a group or unknown) are dropped from the result and reported.
  - `type ViewerRegistry = { players: ReadonlySet<string>; groups: ReadonlyMap<string, ReadonlySet<string>> }` and `viewerRegistry(s: WorldSettings): ViewerRegistry`.
  - `type PathKind = 'settings' | 'template' | 'markdown' | 'asset' | 'other' | 'ignored'`; `classifyPath(path: string, settings: WorldSettings): PathKind`; `syncConflictPattern(path: string): 'dropbox' | 'syncthing' | 'generic' | null`.
  - `splitFrontmatter(text: string): FrontmatterSplit` where `FrontmatterSplit = { bom: boolean; eol: '\n' | '\r\n'; data: Record<string, unknown> | null; error: { message: string; line: number; column: number } | null; frontmatterEnd: number; body: string; bodyStart: number }` (`data` is `{}` for an empty block, `null` when there is no block or YAML is invalid / not a map; offsets are UTF-16 offsets into `text` after BOM removal).

Classification rules (§3): `purana.yaml` at root → `settings`; any segment starting with `.` (incl. `.purana/`, `.obsidian/`) → `ignored`; matches `settings.ignore` (picomatch, `dot: false`) → `ignored`; `templates/<stem>.yaml` (top level of `templates/` only) → `template`; `*.md` → `markdown`; files in `maps/` or `calendars/` → `ignored`; other `*.yaml`/`*.yml`/`*.json` → `other`; anything else → `asset`. Sync-conflict patterns: dropbox `/ \([^)]*conflicted copy[^)]*\)\.md$/i`, syncthing `/\.sync-conflict-\d{8}-\d{6}-[0-9A-Z]{7}\.md$/`, generic `/ \(conflict[^)]*\)\.md$/i`.

- [ ] **Step 1: Write failing tests.**

```ts
// settings.test.ts — uses the §3.1 example verbatim as SPEC_EXAMPLE
it('parses the spec example', () => {
  const { settings, problems } = parseSettings(SPEC_EXAMPLE);
  expect(problems).toEqual([]);
  expect(settings.groups).toEqual([{ id: 'party', name: 'The Party', members: ['ana', 'bo'] }]);
  expect(settings.export.targets[1]).toEqual({ id: 'ana', viewer: 'ana', out: '../shattered-coast-ana', allowUserImport: false });
});
it('rejects reserved viewer ids', () => expect(codes(parseSettings(withPlayer('public')))).toContain('settings.reserved-viewer-id'));
it('rejects nested groups', () => expect(codes(parseSettings(groupContaining('party')))).toContain('settings.nested-group'));
it('warns on unknown top-level keys', () => expect(parseSettings('purana: 1\nname: X\nfoo: 1').problems[0]).toMatchObject({ code: 'settings.unknown-key', severity: 'warning' }));

// classify.test.ts
it.each([
  ['purana.yaml','settings'], ['templates/npc.yaml','template'], ['templates/old/npc.yaml','other'],
  ['People/Maren Vos.md','markdown'], ['generators/coastal-names.md','markdown'], ['.obsidian/app.json','ignored'],
  ['.purana/index.sqlite','ignored'], ['Scratch/a.md','ignored' /* ignore: Scratch/** */], ['assets/m.webp','asset'],
  ['maps/coast.yaml','ignored'], ['generators/favourites.yaml','other'],
])('%s → %s', (p, k) => expect(classifyPath(p, settingsWithIgnore(['Scratch/**']))).toBe(k));
it('detects sync conflicts', () => {
  expect(syncConflictPattern("People/Maren Vos (Ana's conflicted copy 2026-11-06).md")).toBe('dropbox');
  expect(syncConflictPattern('People/Maren Vos.sync-conflict-20261106-120000-ABCDEF1.md')).toBe('syncthing');
  expect(syncConflictPattern('People/Maren Vos (conflict 2026-11-06 1200).md')).toBe('generic');
  expect(syncConflictPattern('People/Maren Vos 2.md')).toBeNull();
});

// frontmatter.test.ts
it('splits LF', () => expect(splitFrontmatter('---\nid: A\n---\nBody\n')).toMatchObject({ bom: false, eol: '\n', data: { id: 'A' }, body: 'Body\n' }));
it('splits CRLF with BOM', () => expect(splitFrontmatter('﻿---\r\nid: A\r\nvisibility: [party]\r\n---\r\nBody\r\n'))
  .toMatchObject({ bom: true, eol: '\r\n', data: { id: 'A', visibility: ['party'] }, body: 'Body\r\n' }));  // Review Focus 1
it('no frontmatter', () => expect(splitFrontmatter('# Title\n')).toMatchObject({ data: null, error: null, body: '# Title\n', bodyStart: 0 }));
it('empty block', () => expect(splitFrontmatter('---\n---\nx')).toMatchObject({ data: {}, body: 'x' }));
it('unclosed block is body', () => expect(splitFrontmatter('---\nid: A\n')).toMatchObject({ data: null, error: null, bodyStart: 0 }));
it('invalid YAML reports position', () => expect(splitFrontmatter('---\nid: [\n---\n').error).toMatchObject({ line: 2 }));
it('non-map YAML is an error', () => expect(splitFrontmatter('---\n- a\n---\n').error).not.toBeNull());
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/{settings,classify,frontmatter}.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the three modules (`yaml` `parseDocument` with `prettyErrors`; first line exactly `---` after optional BOM; closing line `---` or `...`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): world settings, path classification, frontmatter splitting"`

---

### Task 6: Visibility audiences and block regions

The security-critical primitives of §9. Plan 3 builds `project()` on them.

**Files:**
- Create: `packages/core/src/visibility/audience.ts`, `packages/core/src/visibility/regions.ts`
- Test: `packages/core/test/audience.test.ts`, `packages/core/test/regions.test.ts`

**Interfaces:**
- Consumes: `ViewerRegistry` (Task 5), `Problem` (Task 2).
- Produces:
  - `type Audience = ReadonlySet<string>` (player ids plus the principal `'public'`; ∅ = DM only).
  - `normaliseVisibility(raw: unknown, reg: ViewerRegistry): { audience: Audience; problem: { code: 'visibility.malformed-value' | 'visibility.unknown-id'; message: string } | null }`.
  - `audienceToJson(a: Audience): string` (sorted JSON array, `'[]'` for DM).
  - `type Viewer = { kind: 'everyone' } | { kind: 'player'; id: string } | { kind: 'group'; id: string }`; `viewerPrincipals(v: Viewer, reg: ViewerRegistry): Audience | null` (`null` for unknown viewer or empty group).
  - `isVisibleTo(item: Audience, principals: Audience): boolean` — true iff `principals` non-empty and `principals ⊆ item`.
  - `intersect(a: Audience, b: Audience): Audience`.
  - `interface Region { ord: number; start: number; end: number; audience: Audience; isMarker: boolean }`; `parseVisibilityRegions(body: string, entry: Audience, reg: ViewerRegistry): { regions: Region[]; problems: Problem[] }` — regions partition `[0, body.length)` in order; marker lines are their own regions with `isMarker: true` and audience ∅; `Problem.path` is `''` (the caller fills it).

Marker grammar exactly as §9.4: open `^\s*%%\s*purana:visible\s+(VALUE)\s*%%\s*$`, close `^\s*%%\s*\/purana:visible\s*%%\s*$`, `VALUE` = `dm` | `everyone` | ids `[a-z0-9-]+` separated by `\s*,\s*`. A line is a *candidate* if it matches `/%%\s*\/?\s*purana:/i`. Markers apply on every line, including inside fenced code (amended during execution: fence tracking was a leak path — see spec §9.4); lines end at `\r\n`, `\n` or a lone `\r`.

- [ ] **Step 1: Write failing tests.**

```ts
const reg = viewerRegistry(settings({ players: ['ana','bo','cy'], groups: { party: ['ana','bo'] } }));
const S = (...xs: string[]) => new Set(xs);
it.each([
  [undefined, [], null], ['dm', [], null], ['everyone', ['ana','bo','cy','public'], null],
  [['party','cy'], ['ana','bo','cy'], null], [['ana','zed'], [], 'visibility.unknown-id'],
  [[], [], 'visibility.malformed-value'], [42, [], 'visibility.malformed-value'], ['party', [], 'visibility.malformed-value'],
])('normaliseVisibility(%j)', (raw, aud, code) => {
  const r = normaliseVisibility(raw, reg);
  expect([...r.audience].sort()).toEqual(aud); expect(r.problem?.code ?? null).toBe(code);
});
it('group viewers need every member', () => {
  const party = viewerPrincipals({ kind: 'group', id: 'party' }, reg)!;
  expect(isVisibleTo(S('ana','bo','cy'), party)).toBe(true);
  expect(isVisibleTo(S('ana'), party)).toBe(false);
  expect(isVisibleTo(S('ana','bo','cy'), S())).toBe(false);
  expect(viewerPrincipals({ kind: 'everyone' }, reg)).toEqual(S('public'));
});

// regions.test.ts — SPEC_BODY is the §9.4 example verbatim; entry audience = everyone
it('applies nested markers by intersection', () => {
  const { regions, problems } = parseVisibilityRegions(SPEC_BODY, everyone, reg);
  expect(problems).toEqual([]);
  expect(audAt(regions, SPEC_BODY, 'greets everyone')).toEqual(everyoneList);
  expect(audAt(regions, SPEC_BODY, 'secretly paying')).toEqual(['ana','bo']);
  expect(audAt(regions, SPEC_BODY, 'her brothers')).toEqual([]);
  expect(regions.filter(r => r.isMarker).every(r => r.audience.size === 0)).toBe(true);
  expect(coverage(regions)).toEqual([0, SPEC_BODY.length]); // contiguous, no gaps
});
it('block cannot widen the entry', () => expect(audAt(parse('%% purana:visible everyone %%\nx\n%% /purana:visible %%\n', S('ana')), 'x')).toEqual(['ana']));
it('malformed marker makes the rest DM-only', () => {
  const body = 'a\n%% purana:visble party %%\nb\n';
  const r = parseVisibilityRegions(body, everyone, reg);
  expect(audAt(r.regions, body, 'a')).toEqual(everyoneList); expect(audAt(r.regions, body, 'b')).toEqual([]);
  expect(r.problems[0]).toMatchObject({ code: 'visibility.malformed-marker', severity: 'error' });
});
it('unclosed open → rest DM-only + error', () => { /* code visibility.unclosed-marker */ });
it('unmatched close → rest DM-only + error', () => { /* code visibility.unmatched-close */ });
it('unknown id in marker → block DM-only + error', () => { /* code visibility.unknown-id */ });
it('applies markers inside fenced code too', () => { /* ```\n%% purana:visible dm %%\nx\n%% /purana:visible %%\n``` → x DM-only */ });
it('warns on likely typos', () => expect(codes(parse('%% visible: party %%\n'))).toEqual(['visibility.possible-typo']));
it('quoted marker fails closed', () => { // Review Focus 4
  const body = 'a\n> %% purana:visible dm %%\nsecret\n';
  const r = parseVisibilityRegions(body, everyone, reg);
  expect(audAt(r.regions, body, 'secret')).toEqual([]); expect(codes(r)).toContain('visibility.malformed-marker');
});
it('indented marker in a list item is valid', () => { /* '- item\n  %% purana:visible dm %%\n  s\n  %% /purana:visible %%\n' → 's' DM-only, no problems */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/{audience,regions}.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** both modules. Regions: line scan with a stack of audiences; on any malformed/unclosed/unmatched condition, close all and emit one final region `[markerStart, body.length)` with ∅.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): visibility audiences and fail-closed block regions"`

---

### Task 7: Markdown body parsing and facts

**Files:**
- Create: `packages/core/src/markdown/wikilink.ts`, `packages/core/src/markdown/parse.ts`
- Test: `packages/core/test/markdown.test.ts`

**Interfaces:**
- Produces:
  - `parseBody(body: string): Root` (mdast with positions; CommonMark + GFM + wikilinks/embeds).
  - Wikilink mdast nodes: `{ type: 'wikiLink'; embed: boolean; target: string; heading: string | null; blockId: string | null; label: string | null }` with `position`.
  - `interface RawLink { kind: 'wikilink' | 'embed' | 'mdlink'; raw: string; target: string; heading: string | null; blockId: string | null; label: string | null; start: number }` — for `mdlink`, `target` is the URL-decoded relative path with `.md`; only relative `.md` links are reported (http, mailto, anchors ignored).
  - `extractBodyFacts(tree: Root, body: string): { links: RawLink[]; tags: string[]; text: { start: number; value: string }[]; headings: { depth: number; text: string; start: number }[] }`. Inline tags follow Obsidian rules: `#` at start or after whitespace, then `[\p{L}\p{N}_/-]+` containing at least one non-digit; not inside code; returned without `#`, deduplicated, original case. `text` contains text-node values (incl. link labels, code excluded) for FTS.

- [ ] **Step 1: Write failing tests.**

```ts
it.each([
  ['[[Saltmere]]', { kind:'wikilink', target:'Saltmere', heading:null, blockId:null, label:null }],
  ['[[Saltmere|the port]]', { target:'Saltmere', label:'the port' }],
  ['[[Saltmere#Harbour]]', { target:'Saltmere', heading:'Harbour' }],
  ['[[Saltmere#^ab12]]', { target:'Saltmere', blockId:'ab12' }],
  ['[[Places/Saltmere]]', { target:'Places/Saltmere' }],
  ['![[Saltmere#Harbour]]', { kind:'embed', target:'Saltmere', heading:'Harbour' }],
  ['![[maren-vos.webp]]', { kind:'embed', target:'maren-vos.webp' }],
  ['[x](../Places/Salt%20mere.md)', { kind:'mdlink', target:'../Places/Salt mere.md' }],
])('%s', (src, expected) => expect(extractBodyFacts(parseBody(src), src).links[0]).toMatchObject(expected));
it('reports link offsets', () => expect(facts('ab [[X]]').links[0].start).toBe(3));
it('ignores links in code', () => expect(facts('`[[X]]`\n\n```\n[[Y]]\n```').links).toEqual([]));
it('extracts tags', () => expect(facts('#saltmere and #npc/merchant but not #123 or `#code` or a#b').tags).toEqual(['saltmere','npc/merchant']));
it('ignores external links', () => expect(facts('[a](https://x.y/z.md) [b](#h)').links).toEqual([]));
it('collects text for search', () => expect(facts('Hello *salt* [[X|port]]').text.map(t => t.value).join('')).toContain('salt'));
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/markdown.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** a micromark syntax extension (text construct starting at `[[` / `![[`, ending at `]]`, no line breaks) plus its `mdast-util-from-markdown` extension, then `parseBody` and `extractBodyFacts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): markdown body parsing with wikilinks, embeds and tags"`

---

### Task 8: Link resolution

**Files:**
- Create: `packages/core/src/links/resolve.ts`
- Test: `packages/core/test/resolve.test.ts`

**Interfaces:**
- Consumes: `RawLink` (Task 7).
- Produces:
  - `normaliseKey(s: string): string` = `s.normalize('NFC').toLowerCase()`.
  - `interface CatalogEntry { id: string; path: string; title: string; aliases: string[] }`; `type LinkCatalog` (opaque); `buildLinkCatalog(entries: Iterable<CatalogEntry>, assets: Iterable<string>): LinkCatalog`.
  - `type Resolution = { status: 'resolved'; id: string } | { status: 'resolved-asset'; path: string } | { status: 'unresolved' } | { status: 'ambiguous'; candidates: string[] }`.
  - `resolveLink(link: Pick<RawLink, 'kind' | 'target'>, fromPath: string, cat: LinkCatalog): Resolution` — order (§4.3): path match (target containing `/`, compared without `.md`; for `mdlink`, resolved relative to `fromPath`'s folder first) → title → alias; first step with ≥1 match decides; >1 match → ambiguous. Embeds whose target has a non-`.md` extension resolve against asset paths: exact path, else unique filename match.
  - `linkKeys(e: CatalogEntry): string[]` — every normalised key an entry answers to (path-without-ext, title, aliases); used by incremental re-resolution in Task 12.

- [ ] **Step 1: Write failing tests.**

```ts
const cat = buildLinkCatalog([
  { id:'M', path:'People/Maren Vos.md', title:'Maren Vos', aliases:['The Salt Widow'] },
  { id:'S1', path:'Places/Saltmere.md', title:'Saltmere', aliases:[] },
  { id:'S2', path:'Old/Saltmere.md', title:'Saltmere', aliases:[] },
  { id:'C', path:'Places/Café.md'.normalize('NFD'), title:'Café'.normalize('NFD'), aliases:[] },
], ['assets/maren-vos.webp']);
it('title, case-insensitive', () => expect(resolveLink(wl('maren vos'), 'x.md', cat)).toEqual({ status:'resolved', id:'M' }));
it('alias', () => expect(resolveLink(wl('the salt widow'), 'x.md', cat)).toEqual({ status:'resolved', id:'M' }));
it('ambiguous title', () => expect(resolveLink(wl('Saltmere'), 'x.md', cat)).toEqual({ status:'ambiguous', candidates:['S1','S2'] }));
it('path disambiguates', () => expect(resolveLink(wl('Places/Saltmere'), 'x.md', cat)).toEqual({ status:'resolved', id:'S1' }));
it('relative md link', () => expect(resolveLink(md('../Places/Saltmere.md'), 'People/Maren Vos.md', cat)).toEqual({ status:'resolved', id:'S1' }));
it('NFC link finds NFD file', () => expect(resolveLink(wl('Café'.normalize('NFC')), 'x.md', cat)).toEqual({ status:'resolved', id:'C' })); // Review Focus 2
it('asset embed by filename', () => expect(resolveLink(embed('maren-vos.webp'), 'x.md', cat)).toEqual({ status:'resolved-asset', path:'assets/maren-vos.webp' }));
it('unresolved', () => expect(resolveLink(wl('Nowhere'), 'x.md', cat)).toEqual({ status:'unresolved' }));
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/resolve.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** with three `Map<string, string[]>` keyed by `normaliseKey`, candidates sorted.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): wikilink and markdown link resolution"`

---

### Task 9: Templates (parse, validate, check field values)

Read-only in this plan; migration writes come in Plan 2.

**Files:**
- Create: `packages/core/src/templates/template.ts`
- Test: `packages/core/test/template.test.ts`

**Interfaces:**
- Produces:
  - Types mirroring §5.1–5.2: `type FieldKind = 'text' | 'entry' | 'enum' | 'number' | 'date' | 'image' | 'list'`; `interface FieldDef { key: string; kind: FieldKind; label: string; help?: string; default?: unknown; required: boolean; visibility: 'inherit' | unknown /* raw, normalised by caller */; multiline?: boolean; maxLength?: number; targets?: string[]; relation?: { label: string; inverse: string }; options?: string[]; min?: number; max?: number; integer?: boolean; of?: Omit<FieldDef, 'key' | 'label' | 'required' | 'visibility' | 'relation'> }`; `interface Template { id: string; name: string; version: number; folder: string | null; icon: string | null; portrait: string | null; nameFrom: string[]; fields: FieldDef[]; groups: { label: string; fields: string[] }[]; body: string | null; migrations: unknown[] /* validated shape, executed in Plan 2 */ }`.
  - `RESERVED_KEYS: ReadonlySet<string>` = the §4.1 keys: `id, template, template_version, visibility, aliases, tags, generators, source, _orphaned, cssclasses, publish, permalink`.
  - `parseTemplate(id: string, yamlText: string, previous?: Template): { template: Template | null; problems: Problem[] }` — `null` plus `template.invalid` on any structural error; `template.reserved-key` for a reserved field key; `template.version-not-raised` (error, and the returned template is `previous`) when `previous` has the same `version` but different `fields` (compared by kind, key, `of`).
  - `checkFieldValues(t: Template, fm: Record<string, unknown>, passthrough: ReadonlySet<string>): { values: Record<string, unknown>; mismatched: string[]; missingRequired: string[]; unknownKeys: string[] }` — `values` holds every template key present in `fm` (raw, as written); `mismatched` lists keys whose value does not fit the kind (§5.2: `entry` must be a ULID; `date` must be a map with string `text` and optional integer-or-null `day` and `precision` in `year|month|day|null`; `list` items checked against `of`); `unknownKeys` = keys not reserved, not in `t`, not in `passthrough`.
  - `relationRefs(t: Template, values: Record<string, unknown>, mismatched: readonly string[]): { field: string; dstId: string; label: string; inverseLabel: string; ord: number }[]`.

- [ ] **Step 1: Write failing tests** using the §5.1 `npc.yaml` example verbatim as `NPC_YAML`:

```ts
it('parses the spec example', () => {
  const { template, problems } = parseTemplate('npc', NPC_YAML);
  expect(problems).toEqual([]); expect(template).toMatchObject({ id:'npc', version:2, portrait:'portrait', nameFrom:['culture'] });
  expect(template!.fields.find(f => f.key === 'secret_goal')).toMatchObject({ kind:'text', multiline:true, visibility:'dm' });
});
it('rejects reserved field keys', () => expect(codes(parseTemplate('x', 'name: X\nversion: 1\nfields:\n  - { key: tags, kind: text }'))).toContain('template.reserved-key'));
it('rejects enum without options', () => expect(parseTemplate('x', 'name: X\nversion: 1\nfields:\n  - { key: s, kind: enum }').template).toBeNull());
it('detects changed fields without a version bump', () => { /* previous v2; same v2 with age kind text → template.version-not-raised, returns previous */ });
it('checks values', () => {
  const t = parseTemplate('npc', NPC_YAML).template!;
  const r = checkFieldValues(t, { id:'01JC9X4ZQ6M5B8T2R7W3N0KDYA', status:'alive', age:'old', culture:'not-an-id', born:{ text:'12 Brinemonth 1043 AC', day:null, precision:null }, mood:'grim' }, new Set());
  expect(r.mismatched.sort()).toEqual(['age','culture']); expect(r.unknownKeys).toEqual(['mood']);
});
it('extracts relations from entry and list fields', () => { /* culture: ULID A; allies: [B, C] → 3 refs with labels Culture/People and Allies/Allied with, ord 0,0,1 */ });
it('skips mismatched relation values', () => { /* culture mismatched → no ref */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/template.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `template.ts` (validate ids/keys/options against `/^[a-z0-9_-]+$/`; `of` may not be `list`; `relation` only on `entry` or `list` of `entry`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): template parsing, validation and field value checks"`

---

### Task 10: Entry facts and world scan

Turns files into everything the index stores. Pure: no database.

**Files:**
- Create: `packages/core/src/world/entry-facts.ts`, `packages/core/src/world/load.ts`
- Modify: `packages/core/src/testing/index.ts` (add `sampleWorld()`)
- Test: `packages/core/test/entry-facts.test.ts`, `packages/core/test/scan.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 5–9.
- Produces:
  - `interface FileMeta { path: string; size: number; mtimeMs: number; sha256: string }`.
  - `interface EntryContext { settings: WorldSettings; registry: ViewerRegistry; templates: ReadonlyMap<string, Template> }`.
  - `interface EntryFacts { file: FileMeta; id: string; hasId: boolean; title: string; template: string | null; templateVersion: number | null; isGenerator: boolean; generatorKey: string | null; audience: Audience; fields: Record<string, unknown>; aliases: string[]; tags: string[]; source: string | null; generators: string[]; bodySha256: string; regions: Region[]; links: (RawLink & { regionOrd: number })[]; relations: ReturnType<typeof relationRefs>; fts: { part: string; blockOrd: number | null; title: string; aliases: string; body: string; fields: string }[]; invalidYaml: boolean; problems: Problem[] }`.
  - `extractEntryFacts(file: FileMeta, text: string, ctx: EntryContext, sha256: (s: string) => Promise<string>): Promise<EntryFacts>`.
  - `interface WorldScan { settings: WorldSettings; registry: ViewerRegistry; templates: Map<string, Template>; entries: EntryFacts[] /* canonical only */; quarantined: { facts: EntryFacts; reason: 'duplicate-id'; canonicalPath: string }[]; generators: EntryFacts[]; assets: FileMeta[]; files: (FileMeta & { kind: PathKind })[]; problems: Problem[] }`.
  - `scanWorld(fs: FileStore, platform: Platform, opts?: { knownPathForId?: (id: string) => string | undefined; previousTemplates?: ReadonlyMap<string, Template> }): Promise<WorldScan>`; throws `NotAWorldError` (exported) when `purana.yaml` is missing.
  - `sampleWorld(): Record<string, string>` — *The Shattered Coast*: `purana.yaml` (§3.1 example), `templates/npc.yaml` (§5.1 example), `templates/culture.yaml` (fields: `region` entry), `People/Maren Vos.md` (the §4.1 example verbatim), `Cultures/Saltmere Folk.md` (`template: culture`, `visibility: everyone`, id `01JC9X7B1VQ3H8E2D5K4M9TNPR` so Maren's `culture` resolves), `Places/Saltmere.md` (`visibility: everyone`, id `01JC9XA0000000000000000S7T`, body = the §9.4 example followed by a final paragraph `See [[Maren Vos]].`), `generators/coastal-names.md` (§11.1 example), `assets/maren-vos.webp` (12 arbitrary bytes).

Rules: title = filename stem (NFC). `id` valid ULID → `hasId: true`; missing → temporary id `'~' + sha256(path).slice(0, 25)` (26 chars, never a valid ULID), `hasId: false`, audience forced ∅, problem `id.missing` (info); present but not a ULID → same as missing plus `id.invalid` (error). Invalid YAML → `invalidYaml: true`, audience ∅, regions = one DM region over the whole text, no fields/links/tags, problem with line/column in `data`. Unknown `template` → problem `template.unknown`, fields `{}`. `fcg-generator` present and non-empty → `isGenerator: true` (still produces facts; the index stores it in `generators`, not `entries`). Field visibility does not change `audience`. FTS rows: one `head` (title, aliases joined by a space), one `body` per non-marker region with that region's text-run values joined, one `field:<key>` per non-empty, non-mismatched field (text rendering: strings as-is, numbers via `String`, `date.text`, lists joined by `, `, entry ids left as ids). Problems from regions, visibility, fields (`field.kind-mismatch` warning, `field.required-missing` warning) get `path` set.

Scan rules: `purana.yaml` first; templates next (`previousTemplates` passed to `parseTemplate`); then markdown and assets. Duplicate ids: canonical = `knownPathForId(id)` if it is one of the candidates, else the path that sorts first by code point; others go to `quarantined` with problem `id.duplicate`. Every markdown path matching `syncConflictPattern` gets `file.sync-conflict` (warning). A file whose `read` rejects with `FileNotFoundError` is skipped silently; any other read error → `file.unreadable`.

- [ ] **Step 1: Write failing tests.**

```ts
it('extracts Maren', async () => {
  const scan = await scanWorld(memoryFileStore(sampleWorld()), testPlatform());
  const m = scan.entries.find(e => e.title === 'Maren Vos')!;
  expect(m).toMatchObject({ id:'01JC9X4ZQ6M5B8T2R7W3N0KDYA', hasId:true, template:'npc', templateVersion:2, aliases:['The Salt Widow'], tags:['saltmere','merchant'] });
  expect([...m.audience].sort()).toEqual(['ana','bo']);
  expect(m.relations).toEqual([expect.objectContaining({ field:'culture', label:'Culture', inverseLabel:'People' })]);
  expect(m.fts.map(r => r.part)).toEqual(expect.arrayContaining(['head','body','field:status','field:secret_goal']));
});
it('generator files are not entries', async () => { /* coastal-names in scan.generators, not scan.entries; generatorKey 'coastal-names' */ });
it('missing id → temporary id and DM-only', async () => { /* 'Notes/Loose.md' without id: hasId false, id starts with '~', length 26, audience empty, problem id.missing */ });
it('invalid YAML → DM-only raw entry', async () => { /* invalidYaml true, problem frontmatter.invalid-yaml with data.line */ });
it('duplicate ids: first path wins on fresh scan', async () => { /* copy Maren to 'People/Maren Vos (Ana\'s conflicted copy 2026-11-06).md' → canonical 'People/Maren Vos.md'; quarantined has the copy; problems include id.duplicate and file.sync-conflict */ });
it('duplicate ids: known path wins', async () => { /* same, knownPathForId returns the conflicted path → that one is canonical */ });
it('missing purana.yaml', async () => await expect(scanWorld(memoryFileStore({ 'a.md': 'x' }), testPlatform())).rejects.toBeInstanceOf(NotAWorldError));
it('file deleted mid-scan is skipped', async () => { /* FileStore wrapper: list returns 'Gone.md', read rejects FileNotFoundError → no throw, no entry, no problem */ }); // Review Focus 5
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/{entry-facts,scan}.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `entry-facts.ts`, `load.ts`, `sampleWorld()`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): entry facts extraction and world scan"`

---

### Task 11: Index schema and full build

**Files:**
- Create: `packages/core/src/index/schema.ts`, `packages/core/src/index/writer.ts`, `packages/core/src/index/world-index.ts`
- Test: `packages/core/test/index-build.test.ts` (uses `createNodeDatabase` from `@purana/adapter-node` with `':memory:'`)

**Interfaces:**
- Consumes: `WorldScan`, `EntryFacts` (Task 10), `buildLinkCatalog`/`resolveLink`/`linkKeys` (Task 8), `Database` (Task 3).
- Produces:
  - `SCHEMA_VERSION = '1'`; `applySchema(c: DbConnection): Promise<void>` — the §6.2 DDL exactly (with the `part` column in both FTS tables), plus the listed indexes, plus public views: `q_entries(id, title, path, template, template_version, visibility, fields, tags, aliases)` (tags/aliases as JSON arrays), `q_links(src_id, target_id, kind, raw, status)`, `q_tags(entry_id, tag)`, `q_aliases(entry_id, alias)`, `q_relations` = `relations_all`.
  - `interface IndexDeps { fs: FileStore; db: Database; platform: Platform; indexPath: string /* e.g. '.purana/index.sqlite' or ':memory:' */ }`.
  - `openIndex(deps: IndexDeps): Promise<WorldIndex>`; `interface WorldIndex { rebuild(): Promise<SyncReport>; sync(): Promise<SyncReport>; updatePaths(paths: string[]): Promise<SyncReport>; problems(): Promise<Problem[]>; connection(): DbConnection; close(): Promise<void> }`; `interface SyncReport { rebuilt: boolean; added: string[]; changed: string[]; removed: string[]; renamed: { from: string; to: string; id: string }[]; problemCount: number }`.
  - In this task `sync()` and `updatePaths()` call `rebuild()`; Task 12 makes them incremental.

Storage rules: `files` gets every non-ignored file with its kind (`entry` for canonical entries, `generator`, `template`, `asset`, `settings`, `other`; quarantined files kind `entry` with `entry_id` NULL). `entries.visibility` = `audienceToJson`. `blocks` stores non-marker regions only, with `ord` = region ord. Links: one row per `RawLink`, `block_ord` = its region ord, `status`/`target_id` from `resolveLink` (asset resolutions store `target_id` NULL and `status 'resolved'`); unresolved/ambiguous links also add `link.unresolved` (info) / `link.ambiguous` (warning, `data.candidates`) to `problems`. Relations only where `dst_id` is a canonical entry id. `generators` table: `id`, `key`, `path`, `def = '{}'` (Plan 4 fills `def`). `templates.def` = JSON of the `Template`. All writes in one transaction; `meta` rows `schema_version`, `built_at` (ISO), `world_format`.

- [ ] **Step 1: Write failing tests** on `sampleWorld()`:

```ts
const idx = await openIndex({ fs: memoryFileStore(sampleWorld()), db: createNodeDatabase(), platform: testPlatform(), indexPath: ':memory:' });
await idx.rebuild(); const c = idx.connection();
it('stores entries and visibility', async () => expect(await c.all(`SELECT title, visibility FROM q_entries ORDER BY title`)).toEqual([
  { title:'Maren Vos', visibility:'["ana","bo"]' }, { title:'Saltmere', visibility:'["ana","bo","cy","public"]' }, { title:'Saltmere Folk', visibility:'["ana","bo","cy","public"]' } ]));
it('resolves links with regions', async () => expect(await c.all(`SELECT raw, status FROM q_links WHERE src_id = (SELECT id FROM entries WHERE title='Saltmere')`)).toEqual([{ raw:'[[Maren Vos]]', status:'resolved' }]));
it('computes inverse relations', async () => expect(await c.all(`SELECT label FROM q_relations WHERE from_id = (SELECT id FROM entries WHERE title='Saltmere Folk')`)).toEqual([{ label:'People' }]));
it('searches words with diacritics folded', async () => expect(await c.all(`SELECT DISTINCT entry_id FROM fts_words WHERE fts_words MATCH 'harbourmaster'`)).toHaveLength(1));
it('searches CJK by trigram', async () => { /* add 'Places/潮見の港町.md' with body '潮見の港町は霧が深い' → fts_trigram MATCH '港町は' finds it */ });
it('stores body FTS per region with part', async () => { /* Saltmere: rows part='body' count = non-marker regions; the 'brothers' text is in a row whose block_ord region has visibility '[]' in blocks */ });
it('keeps generators out of entries', async () => expect(await c.all(`SELECT key FROM generators`)).toEqual([{ key:'coastal-names' }]));
it('records schema version', async () => expect(await c.all(`SELECT value FROM meta WHERE key='schema_version'`)).toEqual([{ value:'1' }]));
it('exposes problems', async () => { /* world with ambiguous link → idx.problems() contains link.ambiguous with data.candidates length 2 */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/index-build.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** schema, writer and `openIndex` (opening an existing file index whose `schema_version` ≠ `'1'` drops all objects and rebuilds).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): SQLite index schema, public views and full build"`

---

### Task 12: Incremental sync and rename detection

**Files:**
- Modify: `packages/core/src/index/world-index.ts`, `packages/core/src/index/writer.ts`
- Test: `packages/core/test/index-sync.test.ts`

**Interfaces:**
- Consumes/extends: `WorldIndex` (Task 11) — signatures unchanged.

Behaviour (§6.1, §4.2):
- `sync()`: list files; compare with `files` by `size` + `mtime_ms`; hash only those that differ; a hash equal to the stored one updates `mtime_ms` only. Then process the changed set like `updatePaths`.
- `updatePaths(paths)`: for each path, stat + read (missing → treat as removed). Full `rebuild()` instead if any path is `purana.yaml`. If a template file changed, also reprocess every entry whose `template` is that id. Removed + added files in the same batch whose ids match are recorded in `renamed` (entry row keeps its id; `path`/`title` updated) — including case-only renames.
- Link re-resolution: collect `linkKeys` of every added/removed/changed/renamed entry *before and after*; re-resolve every stored link whose normalised target is in that key set, plus all links of changed files; update `link.*` problems accordingly.
- Duplicate-id handling uses `knownPathForId` from the `entries` table so the indexed file stays canonical.
- Problems for a path are replaced whenever that path is reprocessed.

- [ ] **Step 1: Write failing tests** (memory FileStore; `fs.setMtime` to simulate edits):

```ts
it('re-parses only changed files', async () => { /* edit Saltmere body → report.changed = ['Places/Saltmere.md'], added/removed empty, rebuilt false */ });
it('mtime-only change is not a change', async () => { /* setMtime without content change → changed = [] */ });
it('detects renames by id', async () => { /* move 'People/Maren Vos.md' → 'People/Maren Vos the Elder.md' → renamed [{from,to,id}], entries title updated, relations intact */ });
it('detects case-only renames', async () => { /* 'People/maren vos.md' → 'People/Maren Vos.md' (same id) → renamed, not removed+added */ }); // Review Focus 3
it('re-resolves links when a second entry takes the same title', async () => { /* add 'Old/Saltmere.md' → Maren-side [[Saltmere]] links become ambiguous; delete it → resolved again */ });
it('rebuilds on settings change', async () => { /* edit purana.yaml → rebuilt true; visibility of [party] entries recomputed after removing bo from party */ });
it('reprocesses entries when their template changes', async () => { /* change npc.yaml relation inverse label (no field kind change) → q_relations label updated for Maren */ });
it('keeps the indexed file canonical on duplicate id', async () => { /* add conflicted copy of Maren → 'People/Maren Vos.md' stays in entries, copy quarantined */ });
it('survives a file vanishing between list and read', async () => { /* list includes a path whose read rejects FileNotFoundError → no throw; next sync after it reappears adds it */ }); // Review Focus 5
it('rebuilds on schema mismatch', async () => { /* UPDATE meta SET value='0' ... reopen → sync().rebuilt true */ });
```

- [ ] **Step 2: Run** `pnpm vitest run packages/core/test/index-sync.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** incremental `sync`/`updatePaths`.
- [ ] **Step 4: Run** the whole core suite `pnpm --filter @purana/core test` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -s -m "feat(core): incremental index sync with rename detection and link re-resolution"`

---

### Task 13: CLI, synthetic world generator and performance bench

**Files:**
- Create: `packages/cli/src/{main.ts,bin.ts,commands/check.ts,commands/index.ts}`
- Modify: `packages/core/src/testing/index.ts` (add `generateWorld`)
- Create: `bench/index-10k.bench.ts`; root script `"bench": "vitest bench --run bench"`
- Test: `packages/cli/test/cli.test.ts`, `packages/core/test/generate-world.test.ts`

**Interfaces:**
- Consumes: `openIndex` (Task 11/12), Node adapters (Tasks 3–4).
- Produces:
  - `main(argv: string[], io: { stdout: (s: string) => void; stderr: (s: string) => void; cwd: string }): Promise<number>` (exit code). `bin.ts` calls it with `process.argv.slice(2)`. `package.json` `"bin": { "purana": "./dist/bin.js" }`.
  - `purana check --world <path> [--json]`: opens the index at `<world>/.purana/index.sqlite` (creating `.purana/` if needed), `sync()`, prints one line per problem `<severity> <code> <path>[:<line>] <message>` sorted by path then offset (or a JSON array with `--json`), then a summary line `N errors, M warnings`. Exit 1 if any `error`, else 0. `NotAWorldError` → stderr `Not a Purana world: <path> (no purana.yaml)`, exit 2.
  - `purana index --world <path> [--rebuild]`: runs `sync()` or `rebuild()`, prints the `SyncReport` counts, exit 0.
  - `generateWorld(opts: { seed: number; entries: number; players?: number; groups?: number }): Record<string, string>` — deterministic synthetic world using the sample templates: entries across ≥3 nested folders, ~5 wikilinks each (1% unresolved, 1% ambiguous by duplicate titles), relations, aliases, tags, visibility values cycling through `dm`/`everyone`/single player/group, 20% of entries with nested visibility blocks, 0.5% invalid YAML, 0.5% missing ids. Names are built from neutral syllable lists, never real-world data.

- [ ] **Step 1: Write failing tests.**

```ts
// cli.test.ts — writes sampleWorld() plus 'Broken.md' ('---\nid: [\n---\n') into a tmp dir
it('check reports problems and exits 1 on errors', async () => {
  const out: string[] = []; const code = await main(['check','--world',dir], io(out));
  expect(code).toBe(1); expect(out.join('\n')).toMatch(/^error frontmatter\.invalid-yaml Broken\.md:2 /m);
  expect(out.at(-1)).toMatch(/^\d+ errors?, \d+ warnings?$/);
});
it('check --json is valid JSON', async () => { /* JSON.parse succeeds; entries have code/path/severity */ });
it('exits 2 outside a world', async () => { /* empty tmp dir → 2, stderr starts 'Not a Purana world' */ });
it('index creates .purana/index.sqlite', async () => { /* exit 0, file exists */ });

// generate-world.test.ts
it('is deterministic', () => expect(generateWorld({ seed: 7, entries: 200 })).toEqual(generateWorld({ seed: 7, entries: 200 })));
it('produces the requested features', async () => {
  const scan = await scanWorld(memoryFileStore(generateWorld({ seed: 7, entries: 1000 })), testPlatform());
  expect(scan.entries.length).toBeGreaterThan(980);
  expect(scan.problems.some(p => p.code === 'link.ambiguous' || p.code === 'frontmatter.invalid-yaml')).toBe(true);
});
```

Bench (`bench/index-10k.bench.ts`, Node adapters on a tmp dir with `generateWorld({ seed: 1, entries: 10_000 })`): cold `rebuild()` and single-file `updatePaths()` after an edit; prints timings and fails the bench job if cold build > 30 s or single update > 200 ms (§14 targets). CI runs it non-blocking (Task 1).

- [ ] **Step 2: Run** `pnpm vitest run packages/cli packages/core/test/generate-world.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the CLI (`node:util` `parseArgs`), `generateWorld`, and the bench.
- [ ] **Step 4: Run** the tests — Expected: PASS. Then `pnpm bench` — Expected: timings printed; record them in `docs/decisions/0001-sqlite-engine.md` under "Index performance".
- [ ] **Step 5: Final verification.** `pnpm lint && pnpm typecheck && pnpm test && pnpm licenses:check` — Expected: all exit 0. `node packages/cli/dist/bin.js check --world <tmp sample world>` prints problems and a summary.
- [ ] **Step 6: Commit** `git commit -s -m "feat(cli): purana check and index; synthetic world generator; index bench"`

---

## Spec coverage of this plan

| Spec | Covered here | Later plan |
|---|---|---|
| §2 architecture, adapters, no-native rule, SQLite gate | Tasks 1–4 | Electron security settings → 6 |
| §3 folder layout, `purana.yaml` | Task 5, 10 | creating worlds / `.gitignore` → 2 |
| §4 entries, ids, duplicates, links | Tasks 2, 7, 8, 10, 12 | id auto-assign, duplicate resolution UI → 2 |
| §5 templates | Task 9 (read/validate) | migration, `_orphaned`, Migrate all → 2 |
| §6 index | Tasks 11, 12 | — |
| §7 change API | — | 2 |
| §8 editor, read view, query blocks | — | 6, 7 (query blocks → 3) |
| §9 visibility | Task 6 | badges → 6 |
| §10 project/export | primitives only (Task 6, FTS per part) | 3 |
| §11 generators | classification only (Task 10) | 4 |
| §12 MCP | read-only timeout primitive (Task 3) | 5 |
| §13 Obsidian | syntax parsing (Tasks 5, 7, 8) | `docs/syntax.md` → 7 |
| §14 errors | problem model + codes (Task 2) | rest → 2, 3, 6 |
| §15 testing | headless core, in-memory adapters, synthetic generator | corpus → 7, canaries → 3, Playwright → 6/7 |
| §16 license/DCO | Task 1 (CI, CONTRIBUTING) | — |
| §17 a11y/i18n | CJK search (Task 11) | UI → 6, 7 |
| §18 UI changeability | — | 6 |
