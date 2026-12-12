# Purana — Milestone 1 (Core) Design Spec

- **Date:** 2026-11-06
- **Status:** Draft, awaiting review
- **Scope:** Milestone 1 only. Later milestones are sketched in [the roadmap](../roadmap.md) and each gets its own spec.
- **Desktop shell:** the shell is Tauri 2 ([ADR 0002](../decisions/0002-desktop-shell.md)). The Electron parts of this spec are superseded by [the Tauri desktop-shell spec](2026-12-03-tauri-desktop-shell-design.md) (its §2.2 and §7 list them): §2.1, the `apps/desktop` row of §2.2, the "No native Node modules" paragraph of §2.2, the SQLite selection and Watcher choices of §2.3 for the desktop app, the bundled CLI path in §12.1, §15.4, the Playwright/IME line in §17, and the "without building Electron" wording in §18.2 item 6 and the §15.4 reference in item 8. Where they disagree, the Tauri spec wins.
- **Core in Rust:** [ADR 0004](../decisions/0004-core-in-rust.md) moves core into a Rust crate, `purana-core`, with the interface staying TypeScript and React; the CLI and MCP become Rust binaries. Sections it amends carry an "*Amended (ADR 0004, 2026-12-11)*" note: §2.2, §2.3, §8.2, §10.1, §12.1, §12.3, §15.1 and §18.2 item 2. The Rust core's details are in the Tauri desktop-shell spec, D-16. The world format, ids, visibility model, leak checklist, `date` shape (§5.3), index schema (§6.2) and MCP tools (§12.3) are unchanged.

All examples in this document use a made-up sample world, *The Shattered Coast*. None of it comes from a real campaign.

---

## 1. Goals and non-goals

### 1.1 Goals

M1 delivers a usable, local-first worldbuilding wiki for one DM or writer on one machine:

1. **Open a world folder** of markdown + YAML frontmatter files, index it, and keep the index in step with changes made inside or outside the app.
2. **Wiki:** create, edit, rename, move and delete entries; wikilinks, backlinks, tags, aliases, full-text search.
3. **Templates:** typed fields edited in a side panel and saved to frontmatter; versioned templates with lazy migration.
4. **Editor:** a hybrid editor (typed fields panel + TipTap rich body) that saves clean markdown and touches only the blocks the user changed.
5. **Article read view:** World Anvil-style article (portrait, infobox, body, "Mentioned in", "Related").
6. **Visibility:** per entry, per template field and per body block; fail closed.
7. **`project(world, viewer)`** and a **static player export** built only from its output, with a confirmation step and canary leak tests.
8. **Effective-visibility badge** and **"View as player…"** preview.
9. **Name generators and random tables**, compatible with the DM's existing generator format.
10. **Read-only MCP server**, off by default, with a players-only mode.
11. **Obsidian compatibility:** readable and editable in Obsidian, fully rendered in Purana.
12. **Safety of user data:** atomic writes, external-edit conflict handling, sync-conflict detection, journalled multi-file transactions with undo.

### 1.2 Non-goals for M1

- No maps, calendars or timelines (M2, M3). The `date` field kind exists, but calendar display does not (see §5.3).
- No campaign module, sessions, quests or decisions log (M3).
- No LLM features in the app and no proposals (M3). MCP is read-only.
- No plugin loading and no published plugin API (M4).
- No content packs beyond generator packs, no stat blocks, no initiative tracker (M4).
- No character builder (M5), no PDF import (M6).
- No host mode, no player accounts, no networking other than the local MCP stdio server.
- No mobile or browser builds. Only the Node adapter set ships. Core stays free of Node imports so they can come later.
- No real-time collaboration and no built-in git or sync UI.
- No manuscript or novel-writing tools (never in scope).

---

## 2. Architecture and packages

### 2.1 Process model

> Superseded for the desktop shell by [the Tauri desktop-shell spec](2026-12-03-tauri-desktop-shell-design.md) (D-1, D-2). D-1 and D-2 replace the Electron process model and security settings below. The separate MCP/CLI process still applies.

```
┌──────────────────────── Electron app ────────────────────────┐
│ main process          window, menus, dialogs, IPC broker,     │
│                       custom protocol for assets & previews   │
│                                                               │
│ utility process       @purana/core + @purana/adapter-node:    │
│  ("core host")        index, watcher, change API, project(),  │
│                       generators, export                      │
│                                                               │
│ renderer              @purana/ui (React). No Node access.     │
│                       Talks to core host over a MessagePort   │
│                       through a typed preload bridge.         │
└───────────────────────────────────────────────────────────────┘

Separate process, started by an MCP client:
  purana mcp --world <path> [--viewer <viewer>]   (@purana/cli + @purana/mcp)
```

Electron security settings are mandatory: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, a strict Content-Security-Policy, navigation and `window.open` blocked (external links open in the system browser), and assets served through a custom `purana-asset://` protocol that only serves files inside the open world folder.

### 2.2 Packages (pnpm monorepo)

| Package | Contents | May import |
|---|---|---|
| `crates/core` (`purana-core`) | Domain model, markdown/frontmatter parsing, link resolution, index builder, change API, visibility, `project()`, generator engine, query runner, problem reporting. **Rust, no I/O of its own:** it reaches the outside only through its traits (§2.3). | `core-ports` (its traits); pure Rust crates that pass `cargo deny`; never `rusqlite` or `tauri` |
| `crates/core-api` | `CoreApi`: commands, events, DTOs, error codes, the session; generates the TypeScript types (§18.2 item 2). | `purana-core`, `world-fs`, `index-db`, `watch` |
| `packages/ui` | React components: shell, editor, fields panel, article view, badges, generator panel, problems panel, export dialog. Article components are pure (no IPC) so `export` can render them to static HTML. | generated `CoreApi` types, React, TipTap |
| `packages/export` | Static player site generator. Consumes only a `ProjectedWorld`. How it runs with a Rust core is open (desktop-shell spec Q-16). | `ui` (article components), generated types |
| `crates/mcp` | MCP server library (read-only tools). | `core-api` |
| `crates/cli` | Headless `purana` binary: `check`, `index`, `export`, `mcp`. Used by tests, CI and MCP clients. | `core-api`, `mcp` |
| `packages/core`, `packages/adapter-node`, `packages/cli` | The TypeScript core, its Node adapters and the Node CLI. **Temporary:** frozen at parity start, removed once the Rust core and CLI reach parity (desktop-shell spec D-9, D-16). | as before |
| `apps/desktop` | Tauri app (`src-tauri`, a member of the root Cargo workspace) and the web view bootstrap. | `core-api`, `ui` |

*Amended (ADR 0004, 2026-12-11): core, CLI and MCP became Rust crates; `core-api` is new; `packages/core`, `adapter-node` and `packages/cli` are temporary. The `apps/desktop` row was already superseded by the Tauri spec.*

`packages/plugin-api` (MIT) is created in M4. M1 only reserves the name and keeps core's public types in a shape that can be re-exported there.

Build: Vite for the renderer and the export site's client script; `tsc` project references for libraries. TypeScript `strict`. Supported desktop platforms: macOS, Windows, Linux.

**No native Node modules in M1.** The TypeScript workspace must install and run without a C/C++ or Rust toolchain. This rules out `better-sqlite3`, `sharp` and native file watchers. Native code lives only in the Rust crates.

### 2.3 Core adapter interfaces

Core depends only on these interfaces. With core in Rust they are **Rust traits** in `core-ports`, used by `purana-core` (desktop-shell spec D-16 item 2): synchronous, each method returning `Result`; `list` returns a `Vec`; `Database` opens only the world's index or an in-memory database. Each has an in-memory implementation (the in-memory `Database` is the real SQLite engine against `:memory:`) and a real adapter in `world-fs`, `index-db` and `watch`. The TypeScript interfaces below describe the frozen TypeScript core and `adapter-node` until they are removed.

```ts
interface FileStore {
  list(dir: string, opts: { recursive: true }): AsyncIterable<FileInfo>; // path, size, mtimeMs
  read(path: string): Promise<Uint8Array>;
  writeAtomic(path: string, data: Uint8Array): Promise<void>; // see §7.2
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdirp(path: string): Promise<void>;
  stat(path: string): Promise<FileInfo | null>; // stat and read are case-exact, also on case-insensitive file systems
}

interface Watcher {
  watch(root: string, onEvent: (e: FsEvent) => void): Disposable; // add | change | unlink, with path
}

interface Database {
  open(path: string | ':memory:', mode: 'readwrite' | 'readonly'): Promise<DbConnection>;
}
interface DbConnection {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: unknown[], opts?: { timeoutMs?: number; maxRows?: number }): Promise<T[]>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

interface Platform {
  sha256(data: Uint8Array): Promise<string>;
  hmacSha256(key: Uint8Array, data: Uint8Array): Promise<string>;
  randomBytes(n: number): Uint8Array;
  now(): number;
}

interface ImageCodec { // used by export only
  reencode(data: Uint8Array, type: 'png' | 'jpeg' | 'webp'): Promise<Uint8Array>; // drops all metadata
}
```

**SQLite selection.** The Node `Database` adapter uses the built-in `node:sqlite` module as shipped in the Electron version we target. The first task of the M1 plan is a short spike that confirms it meets these acceptance criteria inside Electron's utility process and in plain Node: FTS5 (including the `trigram` tokenizer), JSON1, WAL mode, read-only connections, and a working query timeout (§12.3). If any criterion fails, the adapter uses the official SQLite WebAssembly build instead, with the same interface. Core does not change either way.

**Watcher:** `chokidar` (pure JS) in `adapter-node`; `notify` in Rust (`watch`). **Image codec:** a Rust image crate (licence to verify with `cargo deny`) that re-encodes and drops all metadata, so export runs headless and in CI.

*Amended (ADR 0004, 2026-12-11): the adapter interfaces became Rust traits with in-memory implementations; the jSquash WebAssembly `ImageCodec` became a Rust image crate.*

---

## 3. World folder layout

```
The Shattered Coast/
├── purana.yaml                 world settings (required; its presence makes a folder a world)
├── People/
│   └── Maren Vos.md            entries live in any folders the user likes
├── Places/
│   └── Saltmere.md
├── templates/
│   ├── npc.yaml
│   └── settlement.yaml
├── generators/
│   ├── coastal-names.md
│   ├── tavern.md
│   ├── favourites.yaml         pinned generator results
│   └── packs/
│       └── <pack-id>/          imported generator packs (pack.yaml + generator files)
├── assets/
│   └── maren-vos.webp
└── .purana/                    app state; normally gitignored
    ├── index.sqlite            derived; safe to delete
    ├── journal/                transaction journal (§7.5)
    ├── trash/                  deleted files, restorable via undo
    ├── recovery/               unsaved editor buffers after a crash
    ├── exports/                last-export manifests per export target (§10.6)
    └── export.key              secret for slug hashing (§10.4)
```

Rules:

- **Entries** are all `.md` files outside `templates/`, `assets/`, `.purana/`, and any path matched by `ignore` in `purana.yaml`, except generator files. Dot-folders (e.g. `.obsidian/`, `.git/`, `.trash/`) are always ignored.
- **Generators** are `.md` files with an `fcg-generator` frontmatter key, wherever they are (so existing generator files work in place). `generators/` is where the app creates new ones and imports packs. A `.md` file inside `generators/` without that key is an ordinary entry.
- `maps/` and `calendars/` are reserved for M2/M3. In M1 they are ignored, and M1 never writes there.
- Creating a world writes `purana.yaml`, `templates/`, `generators/`, `assets/`, and a `.gitignore` containing `.purana/` (only if no `.gitignore` exists; an existing one is never changed without asking).
- Opening an existing Obsidian vault as a world adds `purana.yaml` only after the user confirms.

### 3.1 `purana.yaml`

```yaml
purana: 1                       # world format version (integer)
name: The Shattered Coast
language: en                    # BCP 47; sets the default text direction and export lang attribute
modules: {}                     # reserved: per-world module switches (first used by the M3 campaign module)
viewers:
  players:
    - id: ana                   # lowercase letters, digits, '-'; unique
      name: Ana
    - id: bo
      name: Bo
  groups:
    - id: party
      name: The Party
      members: [ana, bo]
ids:
  auto_assign: ask              # ask | always | never   (§4.2)
ignore:
  - "Scratch/**"
export:
  targets:
    - id: public
      viewer: everyone
      out: ../shattered-coast-site
    - id: ana
      viewer: ana
      out: ../shattered-coast-ana
  site_title: The Shattered Coast
  custom_css: assets/export.css # optional
passthrough_keys: []            # extra frontmatter keys never moved to _orphaned (§5.5)
```

Unknown top-level keys are kept on write and reported as a warning. The reserved viewer names `dm`, `everyone`, `public` and `inherit` cannot be used as player or group ids. A group may not contain another group in M1.

---

## 4. Entries

### 4.1 Entry file and frontmatter schema

```markdown
---
id: 01JC9X4ZQ6M5B8T2R7W3N0KDYA
template: npc
template_version: 2
visibility: [party]
aliases: [The Salt Widow]
tags: [saltmere, merchant]
portrait: assets/maren-vos.webp
culture: 01JC9X7B1VQ3H8E2D5K4M9TNPR
status: alive
secret_goal: Wants the lighthouse keys.
---

Maren runs the salt exchange in [[Saltmere]] ...
```

**Title** = the filename without `.md` (Obsidian-compatible). Renaming the title renames the file. Characters that are illegal in filenames on any supported OS (`\ / : * ? " < > |`) cannot be used in titles.

**Reserved keys** (never template field keys):

| Key | Type | Meaning |
|---|---|---|
| `id` | ULID string | Mandatory identity (§4.2). |
| `template` | string | Template id. Absent = a free-form article with no typed fields. |
| `template_version` | integer | The template version the entry's fields conform to. |
| `visibility` | viewer value (§9.1) | Who may see the entry. **Absent or invalid = `dm`.** |
| `aliases` | list of strings | Extra names for wikilink resolution and search. |
| `tags` | list of strings | Same rules as Obsidian tags. |
| `generators` | list of generator ids | Name generators linked to this entry, e.g. on a culture (§11.5). |
| `source` | string | Origin marker. M1 knows `user-import` (excluded from export unless allowed). Other values are kept. |
| `_orphaned` | map | Values from fields that a template migration removed (§5.5). Always DM-only. |
| `cssclasses`, `publish`, `permalink` | — | Obsidian keys; passed through untouched. |

All other keys are template fields (if the template defines them) or unknown keys (§5.5).

### 4.2 Identity

- `id` is a ULID (26 characters, Crockford base32, uppercase), generated monotonically by core.
- Every machine reference uses the id: entry-link fields, relations, `generators`, generator favourites, export manifests, and (later) pins, events and proposals. Wikilinks are for prose.
- **Files with no `id`** (e.g. created in Obsidian) are indexed with a temporary in-memory id. They can be read, searched and linked to by wikilink, but cannot be the target of an entry-link field, and their visibility is forced to `dm` until they have a real id. On world open, if such files exist, the app follows `ids.auto_assign`: `ask` shows "N files have no id. Add ids?" and, on yes, adds them in one journalled transaction; `always` does that without asking; `never` leaves them and shows a problem per file.
- **Duplicate ids** (two files with the same `id`) are a problem. The file already known to the index at that id stays canonical, including across full index rebuilds (a rebuild reads the current canonical paths from a valid index first); on a fresh index build, a file whose name matches a sync-conflict pattern (§7.4) never wins over one that doesn't, and otherwise the path that sorts first (by code point) does. The other is quarantined: it is shown in the Problems panel, is not indexed as an entry, and is never exported. Resolution choices: compare, keep one (the other goes to `.purana/trash/`), or keep both (the quarantined one gets a new id).
- **Rename detection:** when the watcher reports an `unlink` and an `add` and the added file's `id` matches the removed one, the index records a rename, not a delete + create. Id-based references keep working. Wikilinks by old title become unresolved; the app offers to rewrite them (§7.6).

### 4.3 Links

- Wikilink forms: `[[Title]]`, `[[Title|label]]`, `[[Title#Heading]]`, `[[Title#^block-id]]`, `[[folder/Title]]`, and embeds `![[Title]]`, `![[Title#Heading]]`, `![[image.webp]]`. Standard markdown links to relative `.md` paths also resolve.
- Resolution (case-insensitive, Unicode NFC): exact path match → title match → alias match. If more than one entry matches at the first successful step, the link is **ambiguous**: it is not resolved, it renders as plain text, and a problem is raised with a quick fix that rewrites it as a path-qualified link.
- Unresolved links render as "missing" links in the DM view (click to create the entry) and as plain text in exports.

---

## 5. Templates

### 5.1 File format

Templates are YAML files in `templates/`. The filename stem is the template id.

```yaml
# templates/npc.yaml
name: NPC
version: 2
folder: People                  # default folder for new entries
icon: user                      # icon name from the app's icon set
portrait: portrait              # key of the image field shown as the article portrait
name_from: [culture]            # fields whose targets' generators are offered for titles (§11.5)
fields:
  - key: portrait
    kind: image
    label: Portrait
  - key: culture
    kind: entry
    label: Culture
    targets: [culture]          # allowed target templates; omit = any entry
    relation: { label: Culture, inverse: People }
  - key: status
    kind: enum
    label: Status
    options: [alive, dead, missing]
    default: alive
  - key: age
    kind: number
    label: Age
    min: 0
    integer: true
  - key: born
    kind: date
    label: Born
  - key: allies
    kind: list
    label: Allies
    of: { kind: entry, targets: [npc, faction] }
    relation: { label: Allies, inverse: Allied with }
  - key: secret_goal
    kind: text
    label: Secret goal
    multiline: true
    visibility: dm
groups:                         # optional infobox grouping, in order
  - label: Basics
    fields: [status, age, born, culture]
body: |                         # optional starting body for new entries
  ## Appearance

  ## Personality
migrations:
  - from: 1
    to: 2
    rename: { faction: allies }
    convert: { allies: to_list }
```

Template ids, field keys and enum options use lowercase letters, digits, `_` and `-`. Field keys must not be reserved keys (§4.1). A template that fails validation is shown in the Problems panel and entries using it open with the raw frontmatter editor only, not the fields panel; no migration runs against an invalid template.

### 5.2 Field kinds

| Kind | Stored in frontmatter as | Options |
|---|---|---|
| `text` | string | `multiline` (bool), `max_length` |
| `entry` | ULID string | `targets` (template ids), `relation` |
| `enum` | string from `options` | `options` (required), `default` |
| `number` | number | `min`, `max`, `integer` |
| `date` | map (§5.3) | — |
| `image` | world-relative path string | — |
| `list` | YAML sequence of the inner kind | `of` (any kind above except `list`), `relation` when `of.kind` is `entry` |

Every field also accepts `label`, `help`, `default`, `required` (bool) and `visibility` (§9.3). `default` fills the field when an entry is created (and in migrations via `default`). `required` only marks an empty field as missing in the fields panel and the Problems panel (warning); it never blocks a save. A field value that does not match its kind (e.g. text in a number field) is kept exactly as written, flagged in the fields panel, and treated as absent for queries and export.

`entry` values are ids, so in Obsidian these fields show ULIDs. The read view and fields panel show titles. This is a documented trade-off of id-based references.

### 5.3 The `date` field in M1

Calendars arrive in M3. M1 stores dates in the M3-compatible shape:

```yaml
born: { text: "12 Brinemonth 1043 AC", day: null, precision: null }
```

- `text` is what the user typed and is always displayed.
- `day` (integer day number from the world epoch) and `precision` (`year` | `month` | `day`) may be entered by hand in M1 as an optional "sort key"; sorting and queries use `day` when present.
- M3 adds calendar-aware entry and display and fills `day`/`precision` from `text` through an explicit command. M1 never derives them itself.

### 5.4 Relations

- An `entry` or `list of entry` field with `relation` declares a relation. The entry holding the field is the **owning side**; only it stores the reference.
- The index computes the inverse. The target's article shows it under "Related" with the `inverse` label (e.g. Saltmere's culture page lists Maren under "People").
- Editing an inverse from the target side writes to the owning entry through the change API (a multi-file transaction if several owners change).

### 5.5 Versioning, lazy migration and `_orphaned`

- `version` is a positive integer. Every change that renames, removes or changes the kind of a field must raise it and add a `migrations` step. The template editor does this automatically; a hand-edited template that changes fields without raising `version` is reported as a problem and treated as its old version until fixed.
- Migration steps support: `rename: {old: new}`, `convert: {key: to_list | to_text | to_number}`, `default: {key: value}` (set only if absent), and `remove: [key]`.
- **Lazy migration:** an entry with `template_version` below the current version is shown and edited using the current template (migration is applied in memory). The migrated frontmatter is written only when the entry is next saved for a real change. Opening or viewing an entry never writes.
- **Unknown keys** (not reserved, not passthrough, not a field of the current template) are shown in an "Unknown fields" section of the fields panel and left where they are on normal saves. **When an entry is migrated**, every unknown key and every key removed by `remove` moves into `_orphaned`, keyed by its original name (`name~2`, `name~3` … if the name is taken). A value that fails `convert` also moves to `_orphaned`.
- **`_orphaned` is never deleted by the app.** The fields panel shows it with "restore into field…" and "delete" actions; delete requires an explicit click and is journalled (undoable). `_orphaned` is always DM-only and never leaves the world (§10.3).
- **"Migrate all"** is an explicit command per template. It shows the number of affected entries and a sample diff, then runs one journalled transaction (undoable as a whole).

---

## 6. SQLite index

### 6.1 Principles

- Location `.purana/index.sqlite`, WAL mode. **It is derived**: deleting it loses nothing and triggers a rebuild.
- One writer (the core host). Everyone else (UI queries, query blocks, MCP, plugins later) reads through `readonly` connections. **No SQL ever writes to the world.** All writes go through the change API.
- Incremental: on start, files are compared to the `files` table by size and mtime; files that differ are hashed (SHA-256); only changed hashes are re-parsed. A schema version mismatch triggers a full rebuild.

### 6.2 Schema

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema_version, built_at, world_format
CREATE TABLE files (
  path TEXT PRIMARY KEY, kind TEXT NOT NULL,      -- entry | template | generator | asset | settings | other
  size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, sha256 TEXT NOT NULL,
  entry_id TEXT                                   -- for kind = entry (null if no id yet)
);
CREATE TABLE entries (
  id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  template TEXT, template_version INTEGER,
  visibility TEXT NOT NULL,                       -- audience as a sorted JSON array of principals (§9.1); '[]' = DM only (also when absent/invalid)
  fields TEXT NOT NULL,                           -- JSON object of template field values (raw, as written)
  source TEXT, body_sha256 TEXT NOT NULL,
  has_id INTEGER NOT NULL,                        -- 0 = temporary in-memory id (§4.2)
  ctime_ms INTEGER, mtime_ms INTEGER
);
CREATE TABLE aliases   (entry_id TEXT NOT NULL, alias TEXT NOT NULL);
CREATE TABLE tags      (entry_id TEXT NOT NULL, tag TEXT NOT NULL);
CREATE TABLE blocks (                              -- visibility regions of the body
  entry_id TEXT NOT NULL, ord INTEGER NOT NULL,
  start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL,
  visibility TEXT NOT NULL,                       -- effective, already intersected with the entry
  PRIMARY KEY (entry_id, ord)
);
CREATE TABLE links (
  src_id TEXT NOT NULL, block_ord INTEGER,        -- which visibility region the link sits in
  kind TEXT NOT NULL,                             -- wikilink | embed | mdlink
  raw TEXT NOT NULL, target_id TEXT,              -- null when unresolved or ambiguous
  target_key TEXT NOT NULL,                       -- normalised lookup key, used to re-resolve only affected links
  status TEXT NOT NULL,                           -- resolved | unresolved | ambiguous
  start_offset INTEGER NOT NULL
);
CREATE TABLE relations (                          -- owning side only, as stored
  src_id TEXT NOT NULL, field TEXT NOT NULL, dst_id TEXT NOT NULL,
  label TEXT NOT NULL, inverse_label TEXT NOT NULL, ord INTEGER NOT NULL
);
CREATE VIEW relations_all AS                      -- both directions, for reading
  SELECT src_id AS from_id, dst_id AS to_id, label, field, 0 AS inverse FROM relations
  UNION ALL
  SELECT dst_id, src_id, inverse_label, field, 1 FROM relations;
CREATE TABLE templates  (id TEXT PRIMARY KEY, path TEXT NOT NULL, version INTEGER, valid INTEGER NOT NULL, def TEXT NOT NULL);
CREATE TABLE generators (id TEXT PRIMARY KEY, key TEXT NOT NULL, path TEXT NOT NULL, def TEXT NOT NULL);
CREATE TABLE assets     (path TEXT PRIMARY KEY, media_type TEXT, sha256 TEXT NOT NULL);
CREATE TABLE problems   (path TEXT NOT NULL, code TEXT NOT NULL, severity TEXT NOT NULL,
                         message TEXT NOT NULL, start_offset INTEGER, data TEXT);
CREATE VIRTUAL TABLE fts_words   USING fts5(entry_id UNINDEXED, part UNINDEXED, block_ord UNINDEXED, title, aliases, body, fields,
                                            tokenize = 'unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE fts_trigram USING fts5(entry_id UNINDEXED, part UNINDEXED, block_ord UNINDEXED, title, aliases, body, fields,
                                            tokenize = 'trigram');
-- plus indexes on links(target_id), links(src_id), links(target_key), relations(dst_id), relations(src_id), tags(tag), tags(entry_id),
--   aliases(alias), aliases(entry_id), entries(template), problems(path)
```

- Full-text rows are stored **per visibility unit**, so a projected index (§10) can drop hidden parts without re-tokenising. `part` is `head` (one row per entry: `title` + `aliases`), `body` (one row per body visibility region, `block_ord` = region, text in `body`) or `field:<key>` (one row per non-empty template field, text in `fields`).
- Obsidian comments (`%% … %%`, inline or multi-line) are DM notes: their content is never indexed as body text, tags or links (it is blanked before parsing, keeping offsets).
- Body text and inline tags are extracted **per visibility region**, by parsing each region's text on its own, so markdown that would join lines across a marker (a paragraph with no blank line around the marker) can never carry hidden text into a wider region. Inline tags count as entry tags (the `tags` table) only when they sit in a region whose audience equals the entry's; tags in narrower regions are not indexed as entry tags.
- `fts_trigram` serves queries containing CJK characters and substring searches; `fts_words` serves everything else.
- **Public query surface:** query blocks, MCP and (later) plugins may read the views `q_entries`, `q_links`, `q_tags`, `q_aliases`, `q_relations` (= `relations_all`) and the FTS tables. These view names and columns are a documented, versioned interface. Internal tables may change between versions.

---

## 7. Change API

### 7.1 Shape

Every write to the world goes through one core entry point:

```ts
applyChange(change: ChangeSet, opts: { origin: 'user' | 'migration' | 'import' | 'system'; label: string }): Promise<ChangeResult>

type ChangeOp =
  | { op: 'create'; path: string; content: Uint8Array }
  | { op: 'update'; path: string; baseSha256: string; content: Uint8Array }
  | { op: 'move'; from: string; to: string; baseSha256: string }
  | { op: 'delete'; path: string; baseSha256: string };   // moves to .purana/trash/
interface ChangeSet { ops: ChangeOp[] }
```

Higher-level helpers (set field, edit body blocks, rename entry with link rewrite, migrate) build `ChangeSet`s. Frontmatter is edited with a CST-preserving YAML library: only changed keys are rewritten; key order, comments and quoting of untouched keys stay byte-identical.

### 7.2 Atomic writes

For each written file: write to `<dir>/.<name>.purana-tmp-<random>`, `fsync` the file, `rename` over the target, then `fsync` the directory (where the OS supports it). Line endings and a leading BOM of an existing file are preserved. New files use LF and no BOM.

### 7.3 Self-write suppression

Before a write, the change API records `path → expected sha256` in a self-write map. When the watcher reports a change, the core host hashes the file; if the hash equals the recorded one, the event is consumed and ignored (entry removed from the map). The index is updated from the change API directly, not from the echo. Matching is by content hash, never by timing, so a real external edit that lands right after our write is still seen.

### 7.4 External edits and conflicts

- Each open editor holds the `sha256` of the file as loaded (`baseSha256`). Every `update` carries it.
- **External change, no unsaved edits:** the editor silently reloads.
- **External change, unsaved edits present** (or the change API rejects an `update` because the disk hash ≠ `baseSha256`): the editor shows a conflict bar with:
  - **Keep both** — the user's version is saved as `<Title> (conflict YYYY-MM-DD HHmm).md` next to the original, with a **new id** and `visibility: dm`; the disk version stays as it is.
  - **Merge** — a three-way merge (base = loaded version, mine, theirs). Frontmatter merges per key; the body merges per top-level block. Non-overlapping changes merge automatically; overlapping ones are shown side by side for the user to pick. The result is saved as a normal `update` against the current disk hash.
  - **Discard mine** — reload from disk (the user's text is kept in `.purana/recovery/` for 7 days).
- **Sync-service conflict files** are detected by name patterns — Dropbox `… (… conflicted copy …).md`, Syncthing `….sync-conflict-YYYYMMDD-HHMMSS-XXXXXXX.md`, generic `… (conflict …).md` — and by duplicate id (which also catches iCloud's `Name 2.md`). A file is **quarantined** (like a duplicate id, §4.2) only when its id duplicates another file's; a name-pattern match alone raises a `file.sync-conflict` warning. (So the app's own "Keep both" copies, which get a new id, are never quarantined.) Both cases are offered in a compare-and-resolve view.

### 7.5 Transaction journal and undo

Every `applyChange` call is one transaction:

1. Write `.purana/journal/<ulid>.json` with state `pending`, the label, origin, every op, the before-image of every touched file (its content and sha256, or "absent") and the expected after-sha256. `fsync` it.
2. Apply the ops in order using atomic writes. Deletes move the file to `.purana/trash/<txn-ulid>/<path>`.
3. Mark the journal entry `committed` and `fsync`.

- **Crash recovery:** on start, any `pending` transaction is rolled back. For each file: if the disk sha256 equals the after-sha256, restore the before-image; if it equals the before-sha256, leave it; otherwise (changed by something else since) leave it and report a problem with both versions available.
- **Undo** (app menu, Ctrl/Cmd+Z when focus is not in a text editor) reverts the latest committed transaction as a new transaction. It is all-or-nothing: if any touched file's current sha256 ≠ its after-sha256, undo is refused and the dialog lists the files that changed since. **Redo** re-applies an undone transaction under the same rule.
- **Coalescing:** consecutive body/field autosaves of the same entry by the same editor within 60 seconds join one transaction (keeping the earliest before-image), so undo reverts an editing burst, not a keystroke. In-editor undo while typing is TipTap's own history.
- **Retention:** the newest 500 transactions or 30 days, whichever keeps more. Trash content is kept as long as its transaction is kept.

### 7.6 Renames and link rewriting

Renaming an entry in the app is one transaction: move the file and, if the user accepts (default on), rewrite wikilinks that pointed to the old title in every affected file. Only the link text changes; each affected file is otherwise byte-identical.

---

## 8. Editor and read view

### 8.1 Layout

An entry has two modes, toggled per tab:

- **Read view** (default when opening): the article (§8.4).
- **Edit view:** the **fields panel** (typed fields from the template, plus "Unknown fields" and `_orphaned`) on the side and the **body editor** in the main column. A **raw markdown toggle** replaces the body editor with a plain text editor (CodeMirror) over the whole file, frontmatter included.

### 8.2 Body editor: TipTap with minimal saves

The body round-trips through mdast:

1. **Load:** core parses the body and sends each top-level block's range (desktop-shell spec D-16 item 7). Each top-level block becomes a TipTap node carrying that `sourceRange` and the original source slice. The editor parses a block's contents with micromark/mdast (CommonMark + GFM + Purana/Obsidian extensions) only to render it.
2. **Edit:** TipTap marks a block dirty only when its content actually changes. Undoing back to the original content makes it clean again (compared by serialised content).
3. **Save:** for each top-level block, a clean block emits its original source slice byte for byte; a dirty block is serialised with remark-stringify using the documented house style (`-` bullets, `*` emphasis, `**` strong, ATX headings, fenced code with backticks). The whitespace between blocks is kept from the original. New blocks use one blank line as separator.
4. **Write only on a real change:** if the produced file bytes equal the bytes on disk, nothing is written.

**Block boundaries have one authority: core.** Core sends each block's range through `CoreApi` as UTF-16 offsets (converted in core from its parser's byte offsets). The editor never decides where a block starts or ends. On save it sends only the dirty blocks; core splices them in and keeps clean blocks and the whitespace between blocks byte for byte. Shared fixtures in `fixtures/parity/markdown/` cover block boundaries (visibility markers, callouts, raw nodes, CJK and non-BMP text), and both test suites read them.

*Amended (ADR 0004, 2026-12-11): step 1 and the block-boundary rule: core, not the editor, decides top-level block boundaries.*

Saving happens 1 second after typing stops, on blur, and on tab close.

**Known syntax** (rendered and editable as rich nodes): paragraphs, ATX/setext headings, bullet/ordered/task lists, block quotes, Obsidian callouts, fenced and indented code, GFM tables, thematic breaks, emphasis, strong, strikethrough, inline code, markdown links, autolinks, images, wikilinks, embeds, tags, visibility blocks (§9.4) and `purana-query` blocks (§8.5).

**Everything else** — HTML, footnotes, math, `%% comments %%`, Dataview and other plugin blocks, reference-style link definitions, unknown extensions — becomes an **opaque raw node**: a block (or inline atom) that shows its source in a monospace chip, is preserved byte for byte, and can be edited only as text (click opens an inline source editor). Raw nodes are never reinterpreted or reformatted.

### 8.3 Fields panel

One input per template field kind: text (single/multi-line), entry picker (search by title/alias, filtered by `targets`; shows title, stores id), enum select, number, date (text + optional day/precision), image picker (from `assets/` or import a file into `assets/`), list (reorderable). Each field shows its effective-visibility badge (§10.7). Changing a field writes only that key.

### 8.4 Article read view

Top to bottom:

1. **Header:** title, aliases, template name, tags, effective-visibility badge.
2. **Portrait** (the template's `portrait` field) and **infobox**: template fields in `groups` order (ungrouped fields after), labels from the template, entry links shown as titles. Empty fields are omitted.
3. **Body**, rendered; headings feed an "On this page" outline.
4. **Auto sections:** **Mentioned in** (entries linking here, with a snippet of the linking paragraph) and **Related** (relations in both directions, grouped by label).

In the DM view, hidden fields and blocks are shown with a subtle marker and their badge. Layout supports RTL and is keyboard-navigable.

### 8.5 Query blocks

````markdown
```purana-query
SELECT id, title FROM q_entries WHERE template = 'npc' ORDER BY title
```
````

Rendered as a list of links when the result has an `id` column, otherwise as a table. Runs on a read-only connection with a 2-second timeout and a 1,000-row cap; errors render inline in the DM view. The query text is DM-only (never exported); results in exports come from the projected database (§10.3).

---

## 9. Visibility model

### 9.1 Viewer values

A **visibility value** is one of:

- `dm` — only the DM.
- `everyone` — every player and the public.
- A list of player ids and/or group ids, e.g. `[ana, party]`.

Normalisation: the **audience** of a value is a set of principals drawn from the registered players plus a special `public` principal:

- `dm` → ∅ (the DM always sees everything and is not a principal)
- `everyone` → all players ∪ {public}
- a list → the union of the named players and the members of the named groups

**Fail closed:** a missing value is `dm`. A malformed value (wrong YAML type, empty list) is `dm`. A list containing any unknown id is `dm` as a whole (not "the known names"), and raises a problem.

### 9.2 Viewers and the visibility test

A **viewer** (the target of a projection) is `everyone` (the public), a player id, or a group id. Its principal set `V` is `{public}`, `{player}`, or the group's members. An item is visible to a viewer if and only if `V` is non-empty and `V ⊆ audience(item)`.

So a group's export contains only what *every* member of the group may see. A public export contains only `everyone` items. An empty group is an error.

### 9.3 Levels and inheritance

Effective audience = the intersection down the chain; a lower level can only narrow, never widen.

| Level | Where set | Default |
|---|---|---|
| Entry | `visibility` in frontmatter | `dm` (new entries are created with `visibility: dm` written explicitly) |
| Field | `visibility` on the field in the template | `inherit` (= the entry's audience) |
| Body block | visibility markers (§9.4) | the entry's audience (or the enclosing block's) |

Example: an entry for `[party]` with a field marked `everyone` is still only visible to the party. `_orphaned` and unknown keys are always `dm`.

### 9.4 Block visibility syntax

One syntax, with explicit open and close markers, each on its own line. The markers are Obsidian comments, so Obsidian's reading view hides the markers (not the content):

```markdown
The harbourmaster greets everyone warmly.

%% purana:visible party %%
She is secretly paying the smugglers.

%% purana:visible dm %%
The smugglers are her brothers.
%% /purana:visible %%

%% /purana:visible %%
```

Grammar (whole line, surrounding whitespace allowed):

```
open  := "%%" WS? "purana:visible" WS VALUE WS? "%%"
close := "%%" WS? "/purana:visible" WS? "%%"
VALUE := "dm" | "everyone" | id ( WS? "," WS? id )*      ; id := [a-z0-9-]+
```

Rules:

- Blocks nest. Each block's audience is intersected with its parent's.
- Markers apply on every line, **including inside fenced code blocks**. Purana does not try to decide what is code, because any disagreement with the renderer (unusual fences, fences ended by their list item, unusual line endings) would let a real marker be ignored and hidden text leak. The cost: marker syntax cannot be shown literally in an entry; written out, it either hides that part or (if unbalanced) stops exports until fixed. Line endings `\r\n`, `\n` and a lone `\r` all end a line.
- **Malformed** = any line containing `%%` followed (after optional whitespace and `/`) by `purana:` that does not match the grammar; an unmatched close; or an open with no close before end of file. On a malformed marker: everything from that marker to the end of the file is `dm`, a problem is raised, and **every export stops with an error** until it is fixed (§10.5).
- A visibility value with unknown ids makes that block `dm` and also stops exports.
- Lint (warning only, does not stop export): `%%` comments that contain the word "visible" but no `purana:` prefix (likely typos).
- Visibility is block-level only. There is no inline secret syntax in M1.

---

## 10. `project(world, viewer)` and the static player export

### 10.1 The one exit

```rust
pub fn project(world: &WorldSnapshot, viewer: &Viewer, opts: &ProjectOptions) -> Result<ProjectedWorld, ProjectionError>
```

`project` is a **pure Rust function** in `purana-core`. It is the **only** path by which world content may leave the DM's view: the static export (M1), the "View as player…" preview (M1, convenience only), MCP players-only mode (M1), and host mode (later). No exporter, preview or server may read the world, the index or files directly. This is enforced by package boundaries: `export` and the MCP players mode accept only a `ProjectedWorld`, and a lint rule forbids `export` from importing index or file APIs.

`WorldSnapshot` is the parsed world (settings, templates, entries with frontmatter, parsed bodies and visibility regions, asset metadata, link resolution). `ProjectedWorld` is a new, filtered world: entries, fields, body trees, links, backlinks, relations, tags, assets, search documents and a projected SQLite database, **built before any rendering**. Renderers never see hidden content, so they cannot leak it.

`ProjectOptions` includes `allowUserImport` (default `false`) and the slug key (§10.4).

*Amended (ADR 0004, 2026-12-11): `project` is a Rust function in `purana-core`; its rules and its place as the only exit are unchanged. The canary leak tests are rewritten in Rust with the same cases.*

### 10.2 Steps

1. Validate: unknown viewer, empty group, malformed visibility anywhere, unknown ids in any visibility value → `ProjectionError` listing every problem. No partial output.
2. Keep entries visible to the viewer, excluding entries with no real id, quarantined files, unreadable files, and `source: user-import` entries unless allowed.
3. For each kept entry: drop hidden fields, `_orphaned`, unknown keys and reserved internals; remove hidden body regions; strip `%% comments %%` and HTML comments; drop opaque raw nodes except those on the safe list (fenced code blocks; nothing else in M1).
4. Rewrite links against the projected world (§10.3).
5. Recompute backlinks, "Mentioned in", inverse relations, tags and counts from projected content only.
6. Build the projected search documents and the projected SQLite database from projected content; run `purana-query` blocks against that database.
7. Collect the asset list: only assets referenced by projected content.

### 10.3 Leak checklist

Each item below is removed or neutralised by `project()` (or, for bytes, by the exporter), and each has a canary test (§15.3).

| # | What could leak | Rule |
|---|---|---|
| 1 | Hidden entries | Not present. No page, no title, no id, no path. |
| 2 | Hidden fields | Removed with their labels. Infobox groups that become empty are removed. |
| 3 | Hidden body blocks | Removed, including their markers. No placeholder text, no gap marker. |
| 4 | Backlinks / "Mentioned in" | Recomputed from projected content only. A hidden entry or hidden block linking to a visible entry creates no backlink. |
| 5 | Links to hidden, unresolved or ambiguous targets | Rendered as plain text. The visible label stays as written (it is the author's visible prose); no href, title attribute, tooltip or data attribute. |
| 6 | Embeds of hidden entries/sections | Removed. Embeds of visible targets embed the *projected* content. |
| 7 | Relations and inverses | A relation is kept only if the field holding it is visible and both ends are visible. Inverses are computed after filtering. |
| 8 | Tags and aliases | Only from visible entries. Tag pages and counts list only visible entries. |
| 9 | Search index | Built only from projected content. Contains no hidden titles, aliases, fields or blocks. |
| 10 | Query results | Queries run on the projected database. Query source text is not exported. |
| 11 | Pins and events (M2/M3) | Dropped when the pin/event or its target entry is hidden. Defined now so later milestones inherit it. |
| 12 | Slugs and filenames | Hashed (§10.4). No titles, ids or original paths in URLs or filenames. |
| 13 | Images | Re-encoded to strip EXIF/XMP/ICC text and comments. Only PNG, JPEG and WebP are exported; GIF, SVG and other files are left out with a notice. Alt text comes from projected content. |
| 14 | Comments | `%% … %%` and `<!-- … -->` removed. |
| 15 | Opaque raw nodes | Removed except fenced code. Raw HTML is never emitted. |
| 16 | `_orphaned`, unknown keys, template internals | Never exported. Templates and generators are never exported. |
| 17 | User-imported content | `source: user-import` entries left out unless the export target sets `allow_user_import: true`. |
| 18 | Metadata | No file mtimes, ctimes, git info, absolute paths, world folder names, generator data or DM display names in the output. Output is deterministic: no build timestamps. |
| 19 | Navigation and counts | Previous/next, folder trees, "N entries" counts, sitemap and page titles are computed from the projected world. Folder names appear only if the folder contains a visible entry. |
| 20 | Client bundle | The site's JavaScript contains no world data except the projected search index and the page it renders. No source maps. |

### 10.4 Slugs

`slug = base32(hmacSha256(exportKey, viewerId + ":" + entryId))[0..16]`. `exportKey` is 32 random bytes in `.purana/export.key`, created on first export. Slugs are stable across exports of the same target and differ between viewers, so a player cannot compare URLs with another player's site. Deleting the key changes every URL (stated in the export dialog). Asset filenames are `base32(sha256(re-encoded bytes))[0..16].<ext>`.

### 10.5 Export pipeline

1. Run `project(world, viewer)`. On `ProjectionError`, stop and show every problem with a link to fix it.
2. Compute the **diff against the last export manifest** for this target (§10.6) and show the confirmation dialog.
3. On confirm, render the site into a temporary folder next to the output, then replace the output folder in one rename. A failed export never leaves a half-written site.
4. Write the new manifest.

Output:

```
index.html                    world home: site title, list of visible entries, search box
e/<slug>.html                 one page per projected entry (server-side rendered article components)
t/<slug>.html                 one page per visible tag
a/<hash>.<ext>                re-encoded images
search.json                   projected search index (words + trigrams)
site.js, site.css             client search and theme; optional custom CSS appended
```

The site works from `file://` and any static host. One default theme with light and dark modes; `export.custom_css` is appended.

### 10.6 "What's newly visible" confirmation

`.purana/exports/<target>.json` stores, for the last confirmed export: the projected entry ids and, per entry, the visible field keys, the hashes of each visible body region, and the asset hashes. Before each export the dialog lists:

- **Newly visible:** entries, fields, body regions and images not in the previous manifest (each shown with its content and why it is visible).
- **Changed:** already-visible items whose content changed (collapsed by default).
- **No longer visible:** items that will disappear.
- **Warnings:** files left out because they could not be read; visible prose containing the title of a hidden entry (a plain-text mention of something secret is the author's choice, but they should see it).

The user must press **Export** to continue. With no previous manifest, everything is "newly visible".

### 10.7 Effective-visibility badge and reset

Every entry, field and body block in the DM view has a badge showing its effective audience ("DM only", "Everyone", "Ana, Bo") and, on hover/focus, *why*: the chain of levels that produced it (e.g. "Entry: The Party → Block: Ana only → Ana"). Badges are text with icons, not colour alone.

**Reset** returns an item to its inherited audience: for a block it removes the markers (content kept); for an entry it sets `visibility: dm`. Template-level field visibility is changed in the template editor, which the field badge links to.

### 10.8 "View as player…"

A toolbar menu picks a viewer (everyone, a player, a group). The app then renders the read view from `project(world, viewer)` with a persistent banner ("Viewing as Ana — preview only"). Navigation, search and "Mentioned in" all use the projected world. The preview is a convenience for checking content; **it is not a security boundary** — the export and its canary tests are.

---

## 11. Name generators and random tables

### 11.1 File format

Generators are markdown files marked by `fcg-generator` in their frontmatter, anywhere in the world (§3); new ones are created in `generators/`. The format is compatible with the DM's existing generator files:

````markdown
---
fcg-generator: true
fcg-key: coastal-names
id: 01JC9XB2M4F6H8K0N2Q4S6V8XZ
---

```pattern
{Given} {Family}
{Given} of {Place}
```

## Given
- Maren
- Tobin | 2
- {Prefix}{Suffix}

## Family
- Vos
- Hallard

## Prefix
- Sal
- Bri

## Suffix
- wen
- dric

## Place
- {@harbour-towns}

## Coastal given (learn)
- Ysolde
- Corwen
- Maelis
````

- **Generator marker:** the presence of `fcg-generator` with any non-empty value marks the file as a generator. Existing values are kept as written; new generators get `true`.
- **Key:** `fcg-key` is the generator's key, used for calls from other generators. Unique per world; duplicates are a problem.
- **Id:** generators get a ULID `id` like entries (§4.2), used by the `generators` key on entries and by favourites. Files without one follow `ids.auto_assign`.
- **Pattern:** a fenced code block with the info string `pattern`. Each non-empty line is one alternative; one is picked uniformly, or by weight with a trailing `| n`. If a file has no pattern block, its first list is the pattern.
- **Lists:** each `## Heading` starts a list named by the heading text. Each bullet line (`-`, `*` or `+`) is a row. Text between lists that is not a bullet is ignored (free notes).
- **Weights:** a row ending in `| n` (n a positive integer, spaces around `|` optional) has weight n; default 1. A literal `|` at the end of a row is written `\|`.
- **References** inside rows and patterns:
  - `{List Name}` — roll on a list in the same file.
  - `{@key}` — run another generator's pattern.
  - `{@key/List Name}` — roll on a list in another generator.
  - `{NdM}`, `{NdM+K}`, `{NdM-K}` — dice; result is the number. A list may not be named like a dice expression.
  - `\{` and `\}` are literal braces.
- **Learn lists:** a list whose heading ends with `(learn)` is a learning list (§11.3). The suffix is not part of the list name (`{Coastal given}`).
- Optional Purana keys in frontmatter: `purana-template` (template id for "create entry", §11.4), `purana-fields` (map of field key → pattern string), `source` and `license` (for packs, §11.6).

### 11.2 Engine

- Pure core code with a seedable RNG (tests use fixed seeds).
- Recursion depth limit 50; a reference cycle is detected at load time and reported as a problem, and at roll time hitting the limit returns an error result rather than hanging.
- A missing list or unknown key is a load-time problem and rolls as `⟨missing: Name⟩` in the DM view.
- The same engine handles **random tables** (a tavern, loot, encounters): a table is just a generator whose rows are longer text. Rows may contain inline markdown, which is rendered in results.

### 11.3 Learning lists

A learn list produces new names that resemble its rows:

- Character-level Markov chain of order 3 (falling back to 2 and 1 when a context has no continuation), trained on the list's rows, lower-cased for training with the casing pattern of the source reapplied (first letter capitalised).
- Output length is bounded by the shortest and longest training rows.
- Outputs that equal a training row are rejected; after 50 rejected tries, a training row is returned.
- A learn list needs at least 10 rows. With fewer, it rolls like a normal list and a warning is shown.
- References in learn-list rows are not allowed (problem).

### 11.4 Generator panel and drafts

- The generator panel lists generators (with search) and shows N results (default 10) per roll. Each result can be **copied**, **inserted** at the editor cursor, **pinned** (favourite), or turned into an entry with **Create entry**.
- **Create entry** opens an unsaved **draft** in the editor: title from the result (or from `purana-fields.title`), template from `purana-template` (or the template the user chose), fields pre-filled from `purana-fields` (text, enum and number fields only), and, when started from a culture/species/region page, the link field back to that entry. Nothing is written until the user saves the draft.
- **Favourites** are stored in `generators/favourites.yaml` (world data, syncs with the folder): `- { generator: <id>, text: "Tobin Vos", pinned_at: <ISO date> }`.

### 11.5 Generators linked to entries

- Any entry (typically a culture, species or region) may list generator ids in its `generators` key. The fields panel offers a picker for it.
- A template's `name_from: [field keys]` says where to look when titling a new entry: in that order, for the first of those fields that is set on the draft, the linked entry's `generators` are offered first in the "Generate name" button next to the title. Example: creating an NPC whose `culture` is the Saltmere Folk culture offers the Saltmere Folk name generators.
- On a culture/species/region article, a **Generate** action rolls its linked generators directly and creates drafts pre-linked to that entry.

### 11.6 Packs

- A pack is a folder with `pack.yaml` and generator files:

  ```yaml
  id: coastal-starter
  name: Coastal Starter Names
  version: 1.0.0
  license: CC-BY-4.0
  authors: [Example Author]
  real_world_data: false
  sources: []        # required and non-empty when real_world_data is true: title, url, license per source
  ```

- **Import** (folder or `.zip`) copies the pack into `generators/packs/<id>/`, assigning new ids where they collide. **Share** writes the pack folder as a `.zip`.
- A pack with `real_world_data: true` and no `sources` cannot be shared or imported; Purana shows why. Every name list Purana ships that is based on real-world data cites its source in its `pack.yaml`.
- Pack generators are DM-only like all generators and are never exported.

---

## 12. Read-only MCP server

### 12.1 Running it

- Off by default. Settings → "AI tools (MCP)" enables it and shows a ready-to-paste client config with the command `purana mcp --world "<path>" [--viewer <viewer>]` (the path to the bundled CLI is filled in).
- Enabling it shows a **privacy warning**: "In DM mode, any AI tool you connect can read every secret in this world. If that tool uses a cloud model, your world's text is sent to that provider." The user must tick "I understand" to enable DM mode. Players-only mode shows a shorter notice.
- The server uses stdio transport only. It runs headless: the Rust `purana` binary (`crates/cli`, `crates/mcp`) on `purana-core`, with no Node at runtime. How the binary ships is open (desktop-shell spec Q-20). It reads `.purana/index.sqlite` read-only if present and current, otherwise builds its own in-memory index, and keeps it current with its own watcher. It never writes any file, including the index.

*Amended (ADR 0004, 2026-12-11): the CLI path is the Rust binary, not the Node package. The privacy warning and modes are unchanged.*

### 12.2 Modes

- **DM mode** (no `--viewer`): sees the whole world.
- **Players-only mode** (`--viewer everyone|<player>|<group>`): the server builds `project(world, viewer)` and serves **only** the projected world and projected database. Generators are not available in this mode. If projection fails (§10.2), the server refuses to start and prints the problems.

### 12.3 Tools

| Tool | Input | Output |
|---|---|---|
| `search` | `query`, `limit` (≤ 50) | ranked entries: id, title, template, snippet |
| `read_entry` | `id` or `title` | title, fields (labels + values, entry links as titles and ids), body markdown, backlinks, relations |
| `list_entries` | optional `template`, `tag`, `limit`, `cursor` | entries: id, title, template, tags |
| `get_links` | `id` | outgoing links, backlinks, relations in both directions |
| `query_sql` | `sql` | rows from the public views (§6.2) |
| `roll_generator` | `key`, `count` (≤ 20), optional `seed` | results (DM mode only; rolling writes nothing) |

`query_sql` runs on a read-only connection. It accepts a single `SELECT`/`WITH` statement over the public views only; the query is stopped with `sqlite3_interrupt` after **2 seconds**; results are capped at **1,000 rows** and 1 MB. In players-only mode it runs on the projected database.

*Amended (ADR 0004, 2026-12-11): `sqlite3_interrupt` after 2 s replaces the terminated worker thread. The tools and their limits are unchanged.*

---

## 13. Obsidian compatibility

**Promise: readable and editable in Obsidian, fully rendered in Purana.**

- Files are plain markdown with YAML frontmatter. Obsidian syntax supported by Purana: frontmatter properties, wikilinks (all forms in §4.3), embeds, callouts, tags (inline `#tag` and frontmatter), aliases, `%% comments %%`, block ids (`^id`), task lists.
- Obsidian syntax Purana does not render (Dataview, Templater, math, canvas files, plugin blocks) is preserved byte for byte as opaque raw nodes (§8.2) and never exported.
- Purana never rewrites a file just because it opened or indexed it. The only automatic write is adding missing ids, and only after the user agrees (or chose `always`).
- `.obsidian/` is ignored and never modified.
- **Purana-owned syntax** is documented in `docs/syntax.md`, written during M1: the reserved frontmatter keys (§4.1), template files (§5), visibility markers (§9.4), `purana-query` blocks (§8.5), generator extensions (`{@key}`, `{@key/List}`, dice, `(learn)`, `purana-template`, `purana-fields`), `generators/favourites.yaml`, `pack.yaml` and `purana.yaml`. Each is versioned with the world format version (`purana: 1`).
- In Obsidian, entry-link fields show ULIDs (§5.2) and visibility markers are hidden comments (content inside them stays visible in Obsidian, which is the DM's own tool).

---

## 14. Error handling

General rule: **never lose user text, never write a partial file, never let a failure widen visibility.**

| Situation | Behaviour |
|---|---|
| Invalid YAML frontmatter | The file is indexed as a raw entry: title from filename, body searchable in the DM view, visibility `dm`, not exported, never rewritten by the app (only the raw editor can save it). Problem shown with line/column. |
| Invalid template or generator | Problem with location. Entries using an invalid template open in raw/frontmatter mode; generator rolls return an error result. |
| Duplicate id, sync-conflict file | Quarantine and resolve flow (§4.2, §7.4). |
| Ambiguous / unresolved link | Problem + quick fix; plain text in exports. |
| Malformed visibility, unknown viewer ids | Affected item is `dm`; every export stops until fixed (§9.4). |
| Write failure (disk full, permission) | Transaction rolled back; editor keeps the unsaved text, shows the error and retries on the next save; buffer is kept in `.purana/recovery/`. |
| Crash or power loss | Pending transactions rolled back on start (§7.5); unsaved editor buffers (snapshotted every 5 seconds while dirty) offered for recovery. |
| Index missing, corrupt or wrong schema | Rebuilt from files; the app stays usable (read-only file view) during the rebuild with a progress bar. |
| Watcher overflow or error | Full incremental rescan (size/mtime/hash). |
| Export failure (codec error, disk error) | Nothing replaces the old output folder; the error is shown. |
| Query block error or timeout | Shown inline in the DM view; in an export, the block renders as nothing and the export dialog lists it as a warning. |

All problems appear in one **Problems panel** (filterable by severity and kind, each with a jump-to-location and, where possible, a quick fix). Problem codes are stable strings (e.g. `visibility.malformed-marker`) documented in `docs/syntax.md`.

Performance targets (on a 10,000-entry synthetic world, mid-range laptop): cold index build < 30 s; incremental update of one file < 200 ms; search < 100 ms; opening an entry < 100 ms; full public export < 60 s.

---

## 15. Testing

### 15.1 Headless core with fixture worlds

- Core runs fully headless in Rust (`cargo test`) with in-memory `FileStore`, `Watcher`, `Database` (the same SQLite engine against `:memory:`) and `Platform` implementations. Until `packages/core` is removed, its Vitest suite also runs, and a differential test checks that both cores build identical indexes (desktop-shell spec D-16 item 9).
- A **seeded synthetic world generator** (test utility) produces worlds of any size with templates, entries in nested folders, links (including ambiguous and unresolved), relations, aliases, tags, nested visibility blocks, invalid files, duplicate ids and sync-conflict files. All content is synthetic.
- Unit and integration tests cover: parsing, link resolution, index incremental updates (add/change/rename/delete/external edit), change API (atomicity, self-write suppression, conflict detection, journal rollback after simulated crashes at every step, undo/redo refusal rules), template migration, visibility normalisation, `project()`, generators (seeded output snapshots, cycle detection, learn lists), MCP tools.
- Property-based tests (proptest in Rust; fast-check for the TypeScript UI): `project()` output never contains a node whose audience excludes the viewer; undo after any sequence of transactions restores byte-identical files.

*Amended (ADR 0004, 2026-12-11): headless tests run in Rust; the TypeScript tests are translated one to one, and the seeded generator is ported first with a byte-identical output test.*

### 15.2 Round-trip corpus

`tests/corpus/` holds markdown files covering CommonMark and GFM spec examples, Obsidian syntax, every opaque construct, CRLF and LF files, BOM, trailing whitespace, unusual frontmatter (comments, flow style, anchors, odd quoting), RTL and CJK text. Required properties:

1. Load → save with no edits → **no write** (bytes unchanged).
2. Edit one block → the diff touches only that block's bytes.
3. Set one field → the diff touches only that key's lines.
4. Opaque nodes are byte-identical after any edit elsewhere in the file.

### 15.3 Canary leak tests

- The world generator plants a unique canary string (e.g. `CANARY-7f3a…`) in **every leak location** from §10.3 for each audience: hidden entry titles, aliases, tags, bodies; hidden fields and their labels; hidden blocks (including nested and malformed ones); comments; `_orphaned`; unknown keys; query source text; links and embeds to hidden entries; image EXIF/XMP; asset filenames; `source: user-import` entries; folder names that contain only hidden entries.
- For every viewer (public, each player, each group) the test runs the full export and scans **every output byte** (HTML, JS, CSS, JSON, image bytes, filenames), case-insensitively and also after URL-decoding and JSON-unescaping, for canaries that viewer must not see. **CI fails on any hit.**
- The same test asserts that canaries the viewer *should* see do appear, so the test cannot pass by exporting nothing.
- The same canary suite runs against MCP players-only mode (every tool's output) and the "View as player" render model.

### 15.4 Playwright (Electron)

End-to-end flows on macOS, Windows and Linux CI: create world; create entry from template; edit body and fields; external edit with and without unsaved changes (keep both, merge); rename with link rewrite; undo; template migration; generator roll → draft → save; set block visibility via UI; view as player; export with the newly-visible dialog. Each flow also runs an axe accessibility scan. Tests locate elements by accessible role and label only (§18.2).

---

## 16. License and contribution policy

- **License:** AGPL-3.0-or-later (SPDX `AGPL-3.0-or-later`) for the project, with this additional permission under GPLv3 section 7, included in `LICENSE`:

  > As an additional permission, a plugin that interacts with Purana only through the published plugin API (the `@purana/plugin-api` package and the runtime interfaces it describes) is not required to be licensed under the AGPL and may be distributed under any license of its author's choosing.

- `@purana/plugin-api` (from M4) is MIT, so plugins never import AGPL code.
- Contributed art is CC-BY-SA-4.0 (§18.4).
- Every source file starts with an SPDX header: `// SPDX-License-Identifier: AGPL-3.0-or-later`, or `MIT` in `@purana/plugin-api`.
- Repository guidance: `AGENTS.md` (rules for AI coding tools), `REVIEW.md` (PR checklist), `CONTRIBUTING.md` (human contributors).
- **DCO** from the first commit: every commit carries `Signed-off-by:` (`git commit -s`). A CI check rejects pull requests with unsigned commits. No CLA.
- `CONTRIBUTING.md`: DCO, code style, test requirements (new features need tests; anything touching `project()` needs canary coverage), synthetic-content-only fixtures, and the content rules: no copyrighted game content, no names of commercial books in fixtures, real-world name data must cite its source.
- Dependencies must be compatible with AGPL-3.0 and installable without native builds. A license check runs in CI.

---

## 17. Accessibility and i18n

- **Keyboard:** every action reachable by keyboard; a command palette (Ctrl/Cmd+K); visible focus; no keyboard traps in the editor (Esc leaves the editor to the surrounding UI).
- **Screen readers:** semantic landmarks; labelled controls; visibility badges have text alternatives; live regions for save status, conflicts and export progress.
- **Visual:** WCAG 2.1 AA contrast in light and dark themes; information never by colour alone; respects reduced-motion and OS text scaling.
- **The export site** meets the same AA bar: semantic HTML, skip link, accessible search.
- **UI strings** are externalised as ICU MessageFormat in `packages/ui/locales/<lang>.json`; no string concatenation for sentences; plurals via ICU. M1 ships English only.
- **RTL:** layouts use CSS logical properties; the app mirrors for RTL UI languages; user content gets `dir="auto"` per block so mixed-direction worlds render correctly.
- **CJK:** trigram search (§6.2), IME composition handled correctly in TipTap (tested in Playwright), no word-boundary assumptions in title truncation or slugs (slugs are hashed anyway).
- **Unicode:** titles and link resolution use NFC normalisation and case folding.

---

## 18. UI changeability and design contributions

The UI in this spec is a **first version, expected to be redesigned**. A UI/UX researcher may run research, make mockups and review everything, and artists may contribute icons, illustrations and themes. The architecture must let all of that happen without touching core, the file format or the leak guarantees.

### 18.1 What is fixed and what is not

- **Fixed (changes need a spec change):** the world file format, the change API, `project()` and the leak checklist (§10.3), and the *behavioural* UI requirements: every item shows its effective audience and why (§10.7); export requires the "newly visible" confirmation (§10.6); conflicts offer keep both and merge (§7.4); nothing is lost (§14); keyboard access, screen-reader support and contrast (§17).
- **Not fixed:** every layout, screen arrangement, panel placement, navigation pattern, visual style, wording and icon in §8, §10.7, §10.8, §11.4 and §12.1. The descriptions there ("side panel", "toolbar menu", "conflict bar", "badge") say *what the user must be able to do and see*, not how it must look. A redesign may move, merge, rename or restyle any of them, as long as the behavioural requirements still hold.

### 18.2 Architecture rules that keep the UI replaceable

1. **No logic in the UI.** Everything that decides anything (visibility, link resolution, migration, generation, conflict detection, projection) lives in core. `packages/ui` only displays state and sends commands over the typed core API. A full UI rewrite reuses core unchanged.
2. **Typed UI–core contract.** The renderer talks to core only through one documented, versioned interface (`CoreApi`: queries, commands, events). `CoreApi` is defined in Rust (`crates/core-api`) and its TypeScript types are generated into `packages/ui/src/generated/core-api.ts`. It is carried over Tauri IPC. This is the boundary a redesign works against.
   *Amended (ADR 0004, 2026-12-11): `CoreApi` is defined in Rust and generated for TypeScript, instead of being a hand-written TypeScript interface.*
3. **Two layers inside `packages/ui`:**
   - *Behaviour:* hooks and state (e.g. `useEntry`, `useEffectiveVisibility`, `useGeneratorRoll`) with no markup or styling.
   - *Views:* React components that render behaviour output. Views can be replaced one by one without touching behaviour.
4. **Design tokens.** All colours, type scale, spacing, radii, shadows and motion come from a token file (`packages/ui/tokens/`, exported as CSS custom properties). Components never hard-code these values. Light and dark themes are token sets. The export site uses the same tokens, so one visual language covers app and site.
5. **Icons by name.** Components ask for icons by semantic name (`entry.npc`, `visibility.dm`, `action.generate`) through one icon registry. The initial set uses an open-source icon library under a permissive license (e.g. Lucide, ISC). Contributed art can replace any icon by registering the same name.
6. **Component workbench.** Storybook (or an equivalent workbench) runs every view with fixture data from the synthetic world generator (§15.1), in light, dark, RTL and CJK variants. Designers can review and compare components in a browser without building Electron or opening a real world.
7. **Strings outside code.** All wording lives in the locale files (§17), so copy changes never touch components.
8. **Tests that survive redesign.** Playwright tests (§15.4) find elements by accessible role and label, never by CSS class, DOM structure or position. Visual regression snapshots are informational and are not used to block merges. A redesign changes snapshots and locale strings, not test logic.
9. **Export themes as data.** The export site's look is a theme (tokens + CSS + optional art assets) that does not change the HTML structure (generated by the same article components). Artists can make export themes without touching code. M1 ships one default theme; more themes are a community contribution (§19).

### 18.3 Where design work lives

- `docs/design/` holds research notes, personas, flows and links to mockups, with one short decision record per accepted redesign (what changed, why, which behavioural requirements it was checked against).
- `art/` holds contributed art sources (e.g. SVG, layered files) and their exported assets, with `art/CREDITS.md` listing each file, its author and its license.

### 18.4 Art license

- **Contributed art (icons, illustrations, theme art, export site visuals) is licensed CC-BY-SA-4.0**, not AGPL. `art/LICENSE` holds the license text; each file's author is credited in `art/CREDITS.md`.
- Art contributions need the DCO sign-off like code. An artist may only contribute work they made themselves or that is already under a compatible license (CC-BY-SA-4.0, CC-BY-4.0 or CC0), with the source recorded in `CREDITS.md`.
- **Exported sites credit the art automatically:** when an export theme includes CC-BY-SA art, the site footer and a `credits.html` page list the artists and the license. The credit covers only the art; the user's own world content in the site stays theirs under whatever terms they choose.
- No AI-generated art is accepted unless the contributor states it and the art is clearly marked in `CREDITS.md` (the audience includes people who dislike AI; the project must be transparent about it).

---

## 19. Deferred to later milestones

| Item | Milestone |
|---|---|
| Maps (tiled import, nested maps, pins with entry ids) | M2 |
| Calendar display, `date` field calendar entry, timeline, Fantasy Calendar import | M3 |
| Campaign module (sessions, quests/threads, decisions log, prep page); per-world module switches in use | M3 |
| Proposals, LLM session capture, MCP write tools (as proposals) | M3 |
| Plugin API (`@purana/plugin-api`, MIT), sandboxed plugins with capability manifests | M4 |
| SRD and content packs with license manifests; stat blocks; initiative tracker; Fantasy Statblocks / Fight Club 5e / JSON import | M4 |
| Character builder and tracker; character JSON schema; Pathbuilder import | M5 (= 1.0) |
| PDF import | M6 |
| Host mode (live per-player serving with invite tokens) | after 1.0, own spec |
| Mobile (Capacitor) and browser adapters | after 1.0, own spec |
| Additional UI languages, export themes beyond the default | community, any time after M1 |
| Code signing, notarisation, auto-update | before the first public release (see roadmap) |
