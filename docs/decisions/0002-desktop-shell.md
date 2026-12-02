# 0002 — Desktop shell: Tauri 2 spike results

Status: **Accepted by maintainer decision: Tauri** (2026-12-01). The spike's own gate outcome below stays "not accepted"; the maintainer chose Tauri anyway.

## Decision (2026-12-01)

The maintainer chose **"Accept the Tauri result"** from the choices below, overriding the failed macOS idle-memory gate (231.9 MB against a 64.5 MB limit; Electron 128.9 MB). The gate results and evidence in this record are unchanged.

What follows from it:

- **Purana's desktop shell is Tauri 2.** Electron is no longer planned. The Electron baseline spike is removed after this decision; its measurements stay in `0002-desktop-shell-data/`.
- **Every item under "If a migration is ever planned: MUSTs" is now required** before a Tauri build ships.
- **The M1 core design spec and ADR 0001 (SQLite engine) assume Electron.** That covers the architecture diagram, the mandatory Electron security settings, `node:sqlite` in Electron's utility process, and Playwright against Electron. A Tauri desktop-shell spec replaces those parts. It must be approved before any Tauri app code is written, and it states the Tauri equivalent of the renderer-isolation rule: the web view gets no file-system or shell capabilities, all file, SQLite and watcher access goes through typed Rust commands, the content security policy is strict, and `withGlobalTauri` is off.
- **Windows and Linux measurements** (see "Next measurements") are still worth running. They inform the memory follow-up but don't reopen the decision.

## Outcome

The Tauri 2 spike passed the speed, installer-size, contract and image gates on macOS. It **failed the idle-memory gate on macOS**: 231.9 MB against a limit of 64.5 MB (Electron: 128.9 MB; Tauri used 1.80x as much, the gate allowed 0.5x). Even Tauri's best launch (163.9 MB) fails.
Per the spec (section 7), memory failures are not iterated on. The outcome is therefore "not accepted", whatever the Windows and Linux runs show. Windows and Linux have not been measured yet (see "Not yet run").
No migration starts from this record. The maintainer decides what happens next (see "Choices for the maintainer").

## Context

Purana is currently planned on Electron. The side spec `docs/superpowers/specs/2026-11-19-desktop-shell-alternatives-design.md` asked whether Tauri 2 (a Rust shell that uses the operating system's web view) would give a much smaller and lighter app. Section 7 of that spec defines a throwaway spike with pass/fail gates on macOS, Windows and Linux. This record holds the spike's results.

## Method

- **App under test.** A minimal React page. The core runs in a Web Worker inside the web view. A host adapter talks to Rust commands for files, SQLite and watching. One image is served through `purana-asset://`.
- **Baseline.** The same page with the core in Electron's utility process, using `adapter-node`, packaged with electron-builder.
- **Scenario.** A synthetic 10 000-entry world made by `generateWorld`. Each run uses a fresh copy of the same pristine world. Measured: cold index rebuild, single-file edit, whether the image loaded, installer size, and idle memory.
- **Release builds.** Both shells were measured as release builds. Earlier debug-build numbers from Tasks 6 and 7 are not gate evidence and are not used here.
- **Contract suite.** The shared FileStore contract suite ran inside the Tauri app (14 checks).
- **Idle memory.** App open, world indexed, no editing. Each shell was launched three times. Each launch waits 30 s, then takes 3 samples 2 s apart and keeps the median. The median of the three launches is the reported value (all three are listed below). Memory is summed over the whole process tree. For Tauri on macOS that includes the system `com.apple.WebKit.*` helper processes started with the app.
- **Gate metric: `phys_footprint`.** This is the macOS "Memory" number in Activity Monitor (read with `footprint`). RSS (resident set size) is shown beside it for transparency, but it is not used for the gate. RSS counts shared clean pages (for example system libraries and code that other processes also map) and allocator memory the system can reclaim at any time. Both inflate RSS and do not reflect what the app really holds. An earlier RSS-based run gave 650 MB vs 558 MB. Reading that as "the Rust process is heavy" was wrong, as the breakdown below shows.

### Machine and versions (macOS run)

Re-checked on the same machine after the runs (2026-11-20); the "How obtained" column says where each value comes from.

| Item | Version | How obtained |
| --- | --- | --- |
| macOS | 26.6.2 (25G83), Apple silicon (arm64) | `sw_vers` |
| WebKit (system framework, the web view used by Tauri) | CFBundleVersion 21624.5.1.11.3 (short 21624) | `defaults read /System/Library/Frameworks/WebKit.framework/Resources/Info.plist CFBundleVersion` (and `CFBundleShortVersionString`) |
| Tauri | `tauri` crate 2.12.7, `tauri-build` 2.7.6 | `spikes/tauri-shell/src-tauri/Cargo.lock` |
| Tauri JS | CLI 2.12.6, `@tauri-apps/api` 2.12.4 | `spikes/tauri-shell/package.json` |
| Electron | 45.2.3, electron-builder 26.18.0 | `spikes/electron-baseline/package.json` |
| Rust | rustc 1.100.0 (0ef1bc386 2026-11-09) | `rustc --version` |
| Node | v24.22.2 | `node --version` |
| pnpm | 12.18.0 | `pnpm --version` |

Windows (WebView2) and Linux (WebKitGTK) versions are not available because those runs have not happened. The WebKit version is that of the machine now; it is assumed unchanged since the runs, not recorded at run time.

## Results: macOS (arm64)

Output of `spikes/measure/compare.mjs` (raw data in `spikes/measure/out/`, which is git-ignored; a committed copy of `tauri.json`, `electron.json` and `compare.md` is in [`0002-desktop-shell-data/`](0002-desktop-shell-data/), with the home directory in absolute paths replaced by `<home>`):

| Check | Value | Limit | Result |
| --- | --- | --- | --- |
| coldRebuildMs | 9812 | 30000 | PASS |
| editMs | 70 | 200 | PASS |
| installerBytes | 4141928 | 30309077.5 | PASS |
| idleMemoryBytes | 231886112 | 64457740 | FAIL |
| contract.failed | 0 | 0 | PASS |
| imageLoaded | 1 | 1 | PASS |
| comparable | 1 | 1 | PASS |

Overall: **FAIL** (idle memory only).

Side by side:

| Measure | Tauri | Electron | Ratio |
| --- | --- | --- | --- |
| Cold rebuild (10 000 entries) | 9.8 s | 3.3 s | 3.0x slower; gate 30 s |
| Single-file edit | 70 ms | 43 ms | gate 200 ms |
| Installer (.dmg) | 4.1 MB (4 141 928 B) | 121 MB (121 236 310 B) | 3.4 % of Electron; gate 25 % |
| Idle memory, phys_footprint (median launch) | 231.9 MB | 128.9 MB | 1.80x; gate 0.5x |
| Idle memory, RSS (median launch, not gated) | 654.5 MB | 555.6 MB | 1.18x |
| FileStore contract suite | 14 / 14 passed | not run (baseline) | gate: all pass |

The cold rebuild is slower in Tauri because database writes and file reads cross the Rust IPC boundary. Most inserts are batched (`RowBuffer` sends one `runMany` per table), so what remains per entry is the `entries` INSERT (`insertEntry`, still a single `c.run`) plus about 10 000 `fs_read` calls. Buffering `entries` as well is an easy speed-up. Both shells are well inside the 30 s limit.

### Idle memory: all launches

Total idle memory per launch, in MB (footprint is the gate metric):

| Launch | Tauri footprint | Tauri RSS | Electron footprint | Electron RSS |
| --- | --- | --- | --- | --- |
| 0 | 251.0 | 632.9 | 129.8 | 561.2 |
| 1 | 163.9 | 649.0 | 128.9 | 555.6 |
| 2 | 231.9 | 654.5 | 125.3 | 558.7 |
| **Median launch (gate metric)** | **231.9** | | **128.9** | |
| RSS of the median launch (not gated) | | 654.5 | | 555.6 |

The median launch is the one in the middle when launches are ordered by footprint. The RSS row shows that same launch's RSS, not the median of the RSS column.

Per-process breakdown, footprint / RSS in MiB, for each of the three launches:

| Process | Tauri 0 | Tauri 1 | Tauri 2 | Electron 0 | Electron 1 | Electron 2 |
| --- | --- | --- | --- | --- | --- | --- |
| Main app process | 54 / 214 | 52 / 215 | 54 / 216 | 46 / 161 | 45 / 161 | 45 / 161 |
| GPU process (WebKit GPU / Electron helper) | 11 / 29 | 11 / 30 | 11 / 29 | 24 / 76 | 25 / 76 | 20 / 75 |
| Network process (WebKit Networking / Electron helper) | 5 / 15 | 5 / 15 | 5 / 15 | 7 / 47 | 7 / 47 | 7 / 47 |
| WebContent (Tauri) / renderer (Electron) | 168 / 344 | 87 / 360 | 151 / 364 | 19 / 97 | 19 / 96 | 18 / 96 |
| Electron utility process (core host) | n/a | n/a | n/a | 29 / 153 | 27 / 148 | 29 / 153 |

(Tauri's WebKit process figures are in MiB; the MB totals in the previous table are decimal megabytes, so the two tables differ slightly in the last digit.)

**What the breakdown shows.**

- The Rust app process is not the problem. It holds about 53 MB, similar to Electron's main process (about 45 MB). SQLite is not the cost.
- The gap is the **WebKit WebContent process**. In Tauri the core runs in a Web Worker inside the web view, and WebContent held 87 to 168 MiB at idle after the index run, against 18 to 19 MiB for Electron's renderer (whose core lives in a separate utility process of about 28 MiB). **What that memory is, is a hypothesis, not a measurement.** The scenario closes the index before idle, so the retained memory is garbage and allocator high-water mark, not a live JavaScript heap. The likely contributor: `RowBuffer` flushes the whole 10 000-entry rebuild as one unchunked `runMany` payload per table. In Tauri each payload is structured-cloned worker to main thread and then JSON-serialised by `invoke`, so several large copies exist inside WebContent at the peak. Nothing here measured heap or allocator state to confirm it.
- Tauri's total swings from 164 to 251 MB between launches, and the swing comes only from WebContent (it depends on when JavaScript garbage collection happens). Electron stays within 125 to 130 MB. So the Tauri median is a noisy estimate. It does not change the verdict: all three Tauri launches fail the gate, and the best one is 1.27x Electron's median.
- The idle-memory sampling was very stable inside each launch (spread under 0.1 %).

### The macOS floor

Tauri's non-WebContent processes alone already exceed the 64.5 MB limit (0.5 x Electron's 128.9 MB) in every launch. Footprint in decimal MB, from `memoryBreakdown` in `tauri.json`:

| Launch | App | + WebKit GPU | + WebKit Networking | = non-WebContent | Limit | Over by |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 56.85 | 11.90 | 5.75 | 74.50 | 64.46 | 10.0 |
| 1 | 54.95 | 11.96 | 5.52 | 72.44 | 64.46 | 8.0 |
| 2 | 56.89 | 11.14 | 5.57 | 73.60 | 64.46 | 9.1 |

So no change to the core or to WebContent can meet the 0.5x gate on macOS: even with WebContent at zero the total is above the limit. The live question is the threshold, not the retained memory. (Per-launch values are in the order of the launch table above; launch 0 = pid set 11954-11957, 1 = 12147-12150, 2 = 12344-12347 in `tauri.json`.)

### Working memory was not measured

Spec section 7.4 asked for idle **and** working memory. Only idle memory was measured. Peak memory during the rebuild was not, so the hypothesis about unchunked payloads above is also untested at peak.

## Gate outcome per OS

| OS | Speed | Installer | Contract suite | Image | Idle memory | Overall |
| --- | --- | --- | --- | --- | --- | --- |
| macOS (arm64) | pass | pass | pass (14/14) | pass | **fail** (1.80x vs 0.5x allowed) | **fail** |
| Windows | not yet run | not yet run | not yet run | not yet run | not yet run | not yet run |
| Linux | not yet run | not yet run | not yet run | not yet run | not yet run | not yet run |

## Fallback: not used

The spec allows one fallback for a speed failure caused by IPC: a `db_write_scan` Rust command that does the whole rebuild write in one call. It applies only to IPC-bound speed failures. The speed gates passed on macOS (rebuild 9.8 s of 30 s, edit 70 ms of 200 ms), so the fallback was not applied and nothing was re-measured. It remains available if a Windows or Linux run misses a speed gate because of IPC.

## Not yet run: Windows and Linux

These were **not measured**. The repository has no GitHub remote yet, so the workflow `.github/workflows/spike-shell.yml` has not run anywhere. Its matrix is `macos-latest`, `windows-latest` and `ubuntu-22.04`. It builds both shells in release mode, makes the 10 000-entry world, measures both, runs the compare step and uploads the tables. Windows memory uses private working set (Task Manager's Memory column) and Linux memory uses PSS (proportional set size, from `/proc/<pid>/smaps_rollup`). Those two code paths and the Linux Electron discovery and sandbox steps have not been exercised.

To run them:

1. Add the GitHub remote and push the branch `spike/tauri-shell`.
2. Start the "spike-shell" workflow by hand (`workflow_dispatch`) from the Actions tab. Download the artifacts for each OS.
3. Or run the same commands on a Windows and a Linux machine (see `spikes/measure/measure.mjs` and `compare.mjs`).

**Minimum WebKitGTK version: cannot be set yet.** The spec says to take it from the version measured on `ubuntu-22.04`, which needs the Linux run. It stays open until that run exists. The workflow records the `webkit2gtk-4.1` version.
Because the macOS memory gate already failed, these runs are now informational: they would show whether the memory result is specific to WebKit on macOS, and they are needed before any "accept with a smaller win" decision.

## Other findings that matter for any migration

- **World-folder confinement held on macOS for the file commands.** An adversarial review of the Rust shell on macOS tried path traversal (including percent-encoded), absolute and Windows-style paths, backslashes, NUL, Unicode look-alikes, symlinks (file, directory, chains, loops, dangling), case games, rename/write through links and export-grant prefix tricks; none escaped. Windows and Linux were not tested.
- **The SQL command surface was not tested, and as written it is not confined.** It allows `ATTACH DATABASE` and `VACUUM INTO`, which can create, read and write SQLite files anywhere the user can write, and `db_open` can open or create any SQLite file inside the world. That is acceptable for a throwaway spike with a trusted page. It is a MUST fix for any migration (see below).
- **Spike scope.** The spike confines paths with a hand-written `WorldScope`, not with Tauri's capability/scope system. Spec section 5 reason 2 ("confined by configuration") was therefore not validated.
- **Measured build bias.** The measured Tauri build statically bundles the contract suite and `@vitest/expect` (about 430 kB), which biases size and memory slightly against Tauri. Electron's build does not include them.
- **File-store contract passed 14/14** inside the running Tauri app.
- **Installer** is 4.1 MB against 121 MB for Electron (3.4 %).
- **Cold build** is 9.8 s in Tauri against about 3.3 s in Electron, which is the cost of IPC (per-entry `entries` INSERT and `fs_read` calls; the other inserts are batched). Both are well inside the 30 s gate.

## Choices for the maintainer

This record does not recommend one. Each option with its trade-off:

- **Stay on Electron.** Lowest memory in this test and no new risk, but a 121 MB installer.
- **Accept the Tauri result.** About 29x smaller installer, but roughly 100 MB more idle memory than Electron in this run (231.9 vs 128.9 MB) and would need the 0.5x memory threshold relaxed.
- **Follow-up spike on WebContent retention.** Cheapest test first: chunk the `runMany` payloads (and buffer `entries`) and re-measure. Other ideas: run the core outside the web view. This could narrow the gap to Electron, and might bring Tauri near or below Electron's total; it cannot meet 0.5x on macOS (see "The macOS floor"). Terminating the core worker after indexing is not a real option: the core must stay alive for the watcher and queries.
- **Measure Wails.** It uses the same operating-system web view, so I expect the same WebContent behaviour. That is an expectation, not a measurement.

## If a migration is ever planned: MUSTs

Each of these was found in review and left open in the throwaway spike.

- Confinement walk-up only on `NotFound`; any other metadata error (EACCES, ENOTDIR) must fail closed.
- `write_atomic` cleans up its temp file only after a successful create (never delete a pre-existing entry with the temp name).
- Refuse export grants that overlap the world (the root, its ancestors or folders inside it), and grants of non-existent folders.
- Windows path hardening: reject `:` (alternate data streams), trailing dot or space, and device names (CON, NUL, COM1 and so on).
- Address check-then-use races (symlink swap, hard links), for example open with `O_NOFOLLOW` or openat-style resolution.
- The asset scheme refuses dot-segments (including `.purana/index.sqlite`) and sends `Content-Security-Policy: sandbox` for SVG.
- Spike-only commands (`spike_exit`, `spike_report`, `spike_reset_temp_world`, `PURANA_SPIKE_WORLD`) are absent from production builds.
- SQL authorizer denying `ATTACH`/`DETACH`/`VACUUM INTO` and dangerous PRAGMAs, `SQLITE_LIMIT_ATTACHED = 0`, and `db_open` restricted to the `.purana/` index path.
- Bounded IPC payload sizes (chunk `runMany`).
- Chunked `randomBytes` (`getRandomValues` is limited to 65,536 bytes per call).
- Watcher: rescan on directory events (move-in produces no per-file adds) and existence checks on Create/Modify events.
- Navigation lock: block navigation and new windows.
- A policy for integers above 2^53 (lost precision in JS).
- Decide UTF-8 byte order versus UTF-16 unit order for `FileStore` list sorting in the contract (they differ for non-BMP names).

## Next measurements

- Windows and Linux need the "spike-shell" workflow run once a GitHub remote exists.
- Any re-measure should first fix the WebKit start-time filter (use the responsible pid, so other apps' WebKit processes started during a run are not counted) and make `comparable` check architecture and build mode.
- A re-measure should also capture peak working memory during the rebuild (spec 7.4), not only idle.
