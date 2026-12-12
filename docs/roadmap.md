# Purana Roadmap

Purana is built in six milestones. **1.0 = Milestone 5.** Each milestone gets its own design spec in `docs/specs/` before any implementation plan is written. The open questions listed here are the ones that milestone's spec must settle; everything already decided (storage model, ids, visibility, `project()`, licensing) carries forward unchanged.

Principles that hold for every milestone:

- Markdown + YAML files are the only real copy of the world. Anything else (index, caches, tiles) is derived or app state.
- All writes go through the change API. SQL is read-only for everyone.
- Everything that leaves the DM's world goes through `project(world, viewer)`, and every new kind of content gets canary leak tests.
- Optional features are modules that can be switched off per world, so writers never see TTRPG features they do not use.
- Synthetic fixtures only. No copyrighted game content in the repository.

---

## M1 — Core

**Spec:** [2026-11-06-milestone-1-core-design.md](specs/2026-11-06-milestone-1-core-design.md)

**Scope:** world folder and `purana.yaml`; entries with ULID ids; templates with typed fields, versioning and lazy migration; SQLite index (links, tags, relations, FTS5); change API with atomic writes, conflict handling and an undo journal; hybrid editor (fields panel + TipTap body saving only changed blocks); article read view; visibility per entry, field and block (fail closed); `project()` and the static player export with the "newly visible" confirmation; effective-visibility badge and "View as player"; name generators and random tables compatible with the DM's existing format; read-only MCP; Obsidian compatibility.

**Dependencies:** none.

**Open questions:** Settled in the M1 spec. The desktop shell is settled separately: it is Tauri 2 ([ADR 0002](decisions/0002-desktop-shell.md)), and the [Tauri desktop-shell spec](specs/2026-12-03-tauri-desktop-shell-design.md) replaces the M1 spec's Electron parts. Core moves to Rust, with the interface staying TypeScript and React ([ADR 0004](decisions/0004-core-in-rust.md)); the CLI and MCP become Rust binaries. The app's SQLite is rusqlite (bundled) in Rust (ADR 0003); `adapter-node` with `node:sqlite` stays for the Node CLI, tests and bench until the Rust core and CLI reach parity. Next: the workspace move to the repo root, then the core-port plan (one task per module group, parity fixtures and the differential test first), with the shell plans alongside in `docs/plans/`. Benchmarks B1 to B5 confirm the move before `packages/core` is removed. Windows and Linux measurements set the memory budget (D-13).

---

## M2 — Maps

**Scope:**
- Import a large map image and tile it on import (DZI or XYZ tiles) into `maps/`; display with Leaflet using a simple (non-geographic) CRS.
- Unlimited nested maps: a pin can open a child map (world → region → city → building).
- Pins store entry ids. When a new pin's name matches an entry title or alias, offer to link it.
- Pins must be selected before they can be dragged (no accidental moves).
- Map and pin visibility using the M1 model; projected maps in the static export (hidden pins removed, per the M1 leak checklist item 11).

**Dependencies:** M1 (ids, change API, visibility, `project()`, export).

**Open questions for the M2 spec:**
- Map file format in `maps/` (YAML/JSON schema for map metadata, pins, layers) and whether tiles are committed to the world or regenerated into `.purana/`.
- Tiling implementation without native modules (WebAssembly image pipeline) and the size limits it can handle.
- Pin visibility semantics when a pin is visible but its entry is not (drop the pin, or show an unlinked label).
- Layers, regions/polygons and distance measuring: in or out of M2.
- How hidden parts of the map image itself are handled (e.g. a secret island) — separate layers, or out of scope.

---

## M3 — Calendar, timeline and campaign module

**Scope:**
- **Calendar:** dates are a day number from an epoch plus a precision (already stored this way by M1's `date` field). The calendar is a display layer: months, weeks, eras, moons, seasons, intercalary days. Calendars live in `calendars/`. Fantasy Calendar import.
- **Timeline:** events attached to entries, filtered and projected like everything else.
- **Campaign module** (switchable per world): sessions, quests/threads, a decisions log, and the prep page.
- **Proposals:** structured diffs with an origin, stored in `.purana/proposals/`, never auto-applied; reviewed and applied through the change API. MCP gains proposal-creating tools.
- **LLM session capture** (optional, off by default): turns session notes or a transcript into proposals.

**Dependencies:** M1. Benefits from M2 (map pins on timeline events) but does not require it.

**Open questions for the M3 spec:**
- Calendar file schema; how `text` dates from M1 are parsed into day numbers (the explicit command promised in M1).
- Multiple calendars per world and conversion between them.
- Campaign data model: are sessions, quests and decisions ordinary entries with built-in templates, or a separate structure?
- Proposal format (diff granularity, conflict handling when the target changed since the proposal was made).
- Which LLM providers are supported, how keys are stored, and the consent/warning flow (the audience includes people who dislike AI; nothing is on by default).
- Event visibility and how the decisions log handles player-visible vs DM-only choices.
- Semantic search (search by meaning, not only words), if it belongs here at all:
  - where the vectors live: a table in `.purana/index.sqlite`, or a separate file, which the desktop spec's fixed database open targets (D-5) do not allow today;
  - which local model is used: its memory cost (in the web view, ADR 0002, or in the Rust process with core, ADR 0004), its download or installer size, the licence of both the runtime (AGPL-compatible; pure JavaScript or WebAssembly, or a Rust crate that passes `cargo deny`) and the weights, and its quality on CJK text;
  - whether a cloud model is offered at all: M1 allows no networking besides local MCP, so it would need a Rust command and a CSP change, and it follows the LLM consent flow above;
  - how each viewer gets its own projected vectors, so DM-only text never reaches a players-only search, and whether the static export gets semantic search;
  - whether results merge into the MCP `search` tool (M1 §12.3) or come from a new tool, and whether vectors join the public SQL views, which are a versioned interface (M1 §6.2);
  - how quality is measured on a synthetic world.

---

## M4 — Plugin API and content packs

**Scope:**
- `@purana/plugin-api` (MIT) and sandboxed plugins: each runs in a Worker or iframe with a capability manifest and a permission prompt. Plugins read through the read-only SQL views and write only through the change API.
- Packaging the TTRPG systems as plugins: `dnd5e`, `pf2e`.
- **Content packs** with a license manifest and automatic attribution: D&D SRD 5.2.1 and 5.1 (CC-BY-4.0), Black Flag (CC-BY / ORC), PF2e Remaster ORC content.
- **Stat blocks** as entries, and an **initiative tracker** that pulls from stat block entries.
- **Structured imports:** Fantasy Statblocks YAML, Fight Club 5e XML, JSON.

**Dependencies:** M1. M3's module switching is reused for plugins.

**Open questions for the M4 spec:**
- Sandbox technology and the exact capability list (read world, read projected world, propose changes, UI panels, network).
- Plugin distribution: a curated index, plain git URLs, or both; update and signing policy.
- Plugin API versioning and stability guarantees.
- Plugin API over IPC: with core in Rust (ADR 0004), JavaScript plugins reach core through a capability-filtered subset of `CoreApi`; which commands, and how the TypeScript `@purana/plugin-api` wraps the generated types.
- Licenses of Foundry pf2e packs are **unverified**, and OGL-era PF2e content is **pending** review. The spec must decide what (if anything) to include from each after a license check. Archives of Nethys must not be scraped.
- Stat block schema per system and how system plugins extend templates.
- How pack content is tagged for attribution in exports.

---

## M5 — Character builder and tracker (= 1.0)

**Scope:**
- A rules-aware character builder and tracker for **one game system first**.
- A documented, versioned character JSON schema.
- Pathbuilder import.
- 1.0 release: stable world format, stable plugin API, signed builds.

**Dependencies:** M4 (system plugins and content packs provide the rules data).

**Open questions for the M5 spec:**
- Which system comes first (D&D 5e on SRD 5.2.1, or PF2e Remaster).
- Where characters live (entries with a JSON sidecar, or a JSON file type) and how players see their own sheets in the export (and later host mode).
- Level-up and rules automation depth vs. "manual override always possible".
- **Release questions to settle before the first public release** (could be earlier than 1.0): code signing and notarisation, auto-update mechanism, crash reporting (opt-in only, if at all), world format stability promise.

---

## M6 — PDF import

**Scope:**
- A generic parser: pdf.js positioned text, column detection, ligature fixes, header/footer stripping.
- A review UI, with an optional LLM cleanup pass.
- No per-book scripts; commercial books are never named; synthetic test fixtures only.
- Imported content is tagged `source: user-import` and left out of exports by default (already enforced by M1's `project()`).
- The user must own the content; nothing is hosted.

**Dependencies:** M1 (change API, `source: user-import` handling). Uses M4 stat block schemas when importing stat blocks; uses M3 proposals for the review flow.

**Open questions for the M6 spec:**
- Which structures are recognised (headings, tables, stat blocks, spell lists) and how they map to entries.
- Review UI design: page-by-page vs. entry-by-entry.
- How to generate realistic synthetic PDF fixtures (multi-column, ligatures, headers/footers).
- Scanned PDFs (OCR): in or out of scope.

---

## Beyond 1.0 (each needs its own spec)

- **Host mode:** the DM's app serves `project()` per player per request; players join with invite tokens; no central accounts. Stated limits: anything the DM shares directly (their folder or repo), plugins the DM installs, and cloud LLMs are outside Purana's protection.
- **Mobile and browser builds:** mobile moves to Tauri mobile targets, with its own spec for phone file access; browser builds need core as WebAssembly or a server.
- More UI languages and export themes (community contributions).
