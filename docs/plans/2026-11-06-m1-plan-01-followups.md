# M1 Plan 1 — Follow-ups carried into later plans

Findings from the Plan 1 task reviews and final review that were deliberately deferred. Each later plan must pick up the items addressed to it. Items marked **MUST** are privacy- or correctness-critical.

## Plan 2 (change API and live world)

- Watcher loop: run a full incremental `sync()` after the watcher reports ready (chokidar `ready` does not guarantee the native watcher is armed); add a chokidar `error` handler (EMFILE/ENOSPC) that triggers a rescan; `dispose` should await close; `WorldIndex.close()` must be queued behind pending writes.
- Node `FileStore.rename`: ENOENT from a missing destination directory is reported as `FileNotFoundError(from)`; temp files get the default mode (replaced files lose their permissions); no symlink-escape protection.
- Round-trip writes must detect the BOM from raw bytes: the scan decodes with `TextDecoder`, which strips it, so `FrontmatterSplit.bom` is always false on the scan path. `EntryFacts` offsets are into BOM-stripped text — document this on the type.
- Template validation before migrations run: malformed optional constraints (`max_length: "5"`, `required: "true"`, scalar `targets`) are silently dropped instead of reported; `min > max` is unchecked; migration `rename`/`default` keys are not checked against the key regex or reserved keys; migration `to` ≤ `version` is unchecked; a lowered `version` passes; empty relation `label`/`inverse` are accepted. Missing tests for "previous exists but new file invalid" and for raw list visibility preservation.
- ULID factory: an 80-bit overflow throw leaves `lastRandom` zeroed (retry could repeat ids); add fixed Crockford/carry/clock-regression/first-char tests; add empty/55/56/64-byte and long-key HMAC vectors for the test SHA-256.
- Link resolution: wikilink path forms (`//`, `./`, leading `/`, trailing `/`) are not normalised; asset and path maps silently drop one of two keys that collide after case folding; an ambiguous asset match short-circuits a dotted title of the same basename.
- Incremental sync test oracle: add steps for a new alias, a title collision becoming ambiguous, NFD/case keys during sync, and dotted titles vs assets (a reviewer probe showed all correct; they are just not pinned by tests).
- Settings: an `ignore` entry starting with `!` inverts the match and ignores almost the whole world — warn on it; the picomatch matcher is recompiled per call; an empty group (e.g. `members` written as a scalar) is accepted without a problem, but spec §3.1 says it is an error.
- Node `FileStore` case-exact checks only the last path segment, and compare NFC/NFD exactly. A `readdir` per `stat`/`read` is O(n) per file in large folders.

## Plan 3 (projection and export)

- **MUST:** a `%% … %%` comment that wraps a visibility marker pair is split by region slicing, so text inside an explicit `everyone` block within a comment is indexed under that block's audience. Projection must treat a marker line inside an open `%%` comment as malformed (fail closed), or blank comments across the whole body before region parsing. Do not reuse index FTS rows for projection until this is settled.
- **MUST:** field FTS rows (`part = field:<key>`) carry no field visibility; projected search must apply template field visibility.
- **MUST:** quarantined and generator facts still carry tags and FTS rows computed before their audience was cleared. The index never writes them, but any consumer of `WorldScan` must filter them.
- **MUST:** export target `viewer` values in `purana.yaml` are not validated against the viewer registry; export must fail closed on unknown viewers.
- **MUST (spec owner decision):** zero-width or lookalike markers (e.g. `%%​purana:visible …`) only raise a typo warning. The reviewers recommend blocking export when a line otherwise matches the marker shape.
- Obsidian's table form `[[A\|B]]` yields target `A\|B` with no label, so links in tables are unresolved. Treat `\|` as the label separator.
- Read-only query connections: the "rejects writes" test never reaches the engine (the engine does refuse writes — confirmed by probe); `postMessage` failure leaves timer/listeners; worker startup counts against `timeoutMs`; an orphaned child keeps running if the parent is hard-killed mid-query; the IPC channel keeps the host alive without `close()`.
- **MUST:** the Node adapter's read-only query connections (used by query blocks and MCP) accept `ATTACH DATABASE` (confirmed in a probe: a read-only handle read an outside database). Add an authorizer and `SQLITE_LIMIT_ATTACHED = 0` before query blocks or MCP ship.
- FTS trigram needs ≥ 3 characters: search must use `LIKE` for 1–2 character CJK terms.

## Desktop shell plan (6)

- Packaged Electron disables the `RunAsNode` fuse, so the host must inject a `utilityProcess.fork`-based spawner for read-only query processes (see ADR 0001).
- The Electron spike needs a prior build and a manual `electron/install.js` fetch; script it before relying on it.

## Any plan (small)

- CI: push and pull-request triggers both run on every branch (double runs); the root `vitest.config.ts` is not typechecked; the first CI run on all three OSes has not happened yet — watch it before relying on the matrix.
- CLI: `--json`/`--rebuild` are silently accepted on the wrong command; no `--help`; no exit-3 test; in-memory indexes now also require `purana.yaml`; a directory named `purana.yaml` passes the existence check.
- Index: `dropSchema` drops every non-`sqlite_` table in a mismatched file; `mkdirp` parent detection ignores `\`; `q_entries` tag/alias order relies on a rowid subquery; the schema-mismatch test's "exactly once" assertion is tautological; tests don't close the index on failure paths; per-asset `LIKE` scan and `instr()` relation scan on large changes.
- Markdown: no committed tests for astral/CRLF offsets or Unicode tags; `\#esc` and `&#35;tag` count as tags; recursive tree walks could overflow on pathological nesting; a marker split across two lines gets no lint.
- Bench: add and rename timings are printed but not asserted; `sync()` at 10k is not timed. ADR 0001's performance table predates the final fixes (latest: cold 4.7 s, body edit 69 ms, add 43 ms, rename 50 ms).
- `generateWorld` links to overwritten twin titles add about 1% extra unresolved links.
- Spike packages (`spikes/tauri-shell`, `spikes/electron-baseline`, `spikes/measure`) must not be merged into the main workspace as they stand: they bring prebuilt native Node modules via `@tauri-apps/cli` and `node-gyp` (through electron-builder), against AGENTS invariant 2.
