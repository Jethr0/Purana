# REVIEW.md: PR checklist

Use this for every pull request, whether a human or an AI tool wrote it. Tick what applies. Explain every "no" in the PR. Background is in `CONTRIBUTING.md` and the milestone specs in `docs/specs/`.

## Leaks (visibility and `project()`)

- [ ] Does this add **any new way for content to leave the world** (export output, preview, MCP tool, server, log, error message, telemetry, clipboard, file name, URL)? If so, it goes through `project(world, viewer)` and nothing else.
- [ ] Does every **new field kind, block kind, node type or data file** carry visibility, and default to DM-only when visibility is missing or malformed?
- [ ] Is the projection rule for the new content added to the spec's leak checklist (§10.3 in M1)?
- [ ] Do the **canary leak tests** plant a canary in the new location and check every viewer's output, including that visible canaries *do* appear?
- [ ] Are backlinks, counts, search entries and query results for the new content computed from projected data only?
- [ ] Do error messages and logs avoid printing hidden content in player-facing contexts?

## Files and data safety

- [ ] All writes go through the **change API**: atomic (temp + fsync + rename), journalled, and undoable when the change spans several files.
- [ ] **Round-trip unchanged:** opening, viewing or indexing writes nothing, and an edit changes only the bytes it must (round-trip corpus tests pass).
- [ ] **Unknown syntax is preserved** byte for byte (opaque nodes, unknown frontmatter keys, `_orphaned` never deleted automatically).
- [ ] Machine references use **ids (ULIDs)**, not filenames or titles.
- [ ] Nothing is stored only in the SQLite index or in `.purana/` that should live in the world files.
- [ ] External edits, sync-conflict files and crashes are handled (no lost text, no half-written files).

## Architecture

- [ ] `purana-core` does no I/O of its own: no `std::fs`, `std::net`, `std::process`, environment or clock calls, and no `rusqlite` or `tauri` dependency. It reaches the outside only through its traits (`FileStore`, `Watcher`, `Database`, `Platform`, `ImageCodec`).
- [ ] No native Node modules were added. Native code lives only in the Rust crates.
- [ ] No decision logic was added to the UI. It lives in core behind the generated `CoreApi`.
- [ ] The web view gets only `CoreApi` commands. A new command is in `core-api`'s command table, `build.rs` and the capability file, and the parity test passes.
- [ ] While `packages/core` exists, it gets fixes only, and each fix is mirrored in Rust with a parity fixture or test.
- [ ] SQL stays read-only. No SQL path writes to the world.

## Plugins and MCP

- [ ] Plugins and MCP tools stay within their **declared permissions** (capability manifest).
- [ ] **No network access** unless a declared capability allows it.
- [ ] **No writes outside proposals:** MCP and plugins never write files directly.
- [ ] MCP players-only mode serves projected data only. DM mode shows the privacy warning.

## Licensing and content

- [ ] **Where did new data come from?** Synthetic fixtures only. Game content only from SRD/ORC/CC packs with a license manifest. Real-world name data cites its source. No commercial book is named anywhere.
- [ ] Is every **new dependency** AGPL-compatible? JS dependencies are on the license allowlist and free of native builds; Rust crates pass `cargo deny`.
- [ ] New source files have the SPDX header (`AGPL-3.0-or-later`, or `MIT` in `@purana/plugin-api`). Art is CC-BY-SA-4.0 and credited in `art/CREDITS.md`.
- [ ] Every commit has a DCO `Signed-off-by:` line.

## Accessibility and translation

- [ ] All user-facing **strings are externalised** in locale files (ICU MessageFormat, no concatenated sentences).
- [ ] Every new action works with the **keyboard** alone, with visible focus.
- [ ] Controls have accessible names. Information is not conveyed by colour alone. Contrast meets WCAG 2.1 AA.
- [ ] Layout uses CSS logical properties (RTL). User text gets `dir="auto"`. CJK input (IME) and search work.
- [ ] Tests find elements by role and label, not by CSS class or DOM structure.

## Tests and docs

- [ ] Tests were written first and cover the change, including failure and fail-closed paths.
- [ ] `pnpm lint && pnpm typecheck && pnpm test` pass on all three OSes in CI. For changes under `crates/**`, `apps/desktop/src-tauri/**` or the root Cargo files, the Rust checks pass too (`cargo fmt`, `clippy`, `cargo test`, `cargo deny`).
- [ ] Any change to file formats or Purana-owned syntax is reflected in the spec and `docs/syntax.md`.
