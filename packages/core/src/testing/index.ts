// SPDX-License-Identifier: AGPL-3.0-or-later
import type {
  Disposable,
  FileInfo,
  FileStore,
  FsEvent,
  Platform,
  Watcher,
} from '../adapters.js';
import { FileNotFoundError } from '../adapters.js';
import { hmacSha256Bytes, sha256Bytes, toHex } from './sha256.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function testPlatform(opts: { seed?: number; now?: number } = {}): Platform & {
  advance(ms: number): void;
} {
  let state = (opts.seed ?? 1) >>> 0;
  let now = opts.now ?? 0;
  const nextByte = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) & 0xff;
  };
  return {
    sha256: (data) => Promise.resolve(toHex(sha256Bytes(data))),
    hmacSha256: (key, data) => Promise.resolve(toHex(hmacSha256Bytes(key, data))),
    randomBytes(n) {
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) out[i] = nextByte();
      return out;
    },
    now: () => now,
    advance(ms) {
      now += ms;
    },
  };
}

export function memoryFileStore(files: Record<string, string | Uint8Array> = {}): FileStore & {
  snapshot(): Record<string, string>;
  setMtime(path: string, ms: number): void;
} {
  const store = new Map<string, { data: Uint8Array; mtimeMs: number }>();
  let clock = 0;
  const put = (path: string, data: Uint8Array) => store.set(path, { data, mtimeMs: ++clock });
  for (const [p, v] of Object.entries(files)) put(p, typeof v === 'string' ? encoder.encode(v) : v.slice());
  const info = (path: string, f: { data: Uint8Array; mtimeMs: number }): FileInfo => ({
    path,
    size: f.data.length,
    mtimeMs: f.mtimeMs,
  });
  return {
    async *list(dir) {
      const prefix = dir === '' ? '' : dir.replace(/\/+$/, '') + '/';
      for (const [path, f] of [...store]) if (path.startsWith(prefix)) yield info(path, f);
    },
    read(path) {
      const f = store.get(path);
      return f ? Promise.resolve(f.data.slice()) : Promise.reject(new FileNotFoundError(path));
    },
    writeAtomic(path, data) {
      put(path, data.slice());
      return Promise.resolve();
    },
    rename(from, to) {
      const f = store.get(from);
      if (!f) return Promise.reject(new FileNotFoundError(from));
      store.delete(from);
      put(to, f.data);
      return Promise.resolve();
    },
    remove(path) {
      if (!store.delete(path)) return Promise.reject(new FileNotFoundError(path));
      return Promise.resolve();
    },
    mkdirp: () => Promise.resolve(),
    stat(path) {
      const f = store.get(path);
      return Promise.resolve(f ? info(path, f) : null);
    },
    snapshot() {
      return Object.fromEntries([...store].map(([p, f]) => [p, decoder.decode(f.data)]));
    },
    setMtime(path, ms) {
      const f = store.get(path);
      if (!f) throw new FileNotFoundError(path);
      f.mtimeMs = ms;
    },
  };
}

export function memoryWatcher(): Watcher & { emit(e: FsEvent): void } {
  const subs = new Set<{ root: string; cb: (e: FsEvent) => void }>();
  return {
    watch(root, cb): Disposable {
      const sub = { root, cb };
      subs.add(sub);
      return { dispose: () => void subs.delete(sub) };
    },
    emit(e) {
      for (const s of [...subs]) {
        if (s.root === '' || e.path === s.root || e.path.startsWith(s.root + '/')) s.cb(e);
      }
    },
  };
}

/** "The Shattered Coast": a small world exercising settings, templates, visibility, links and generators. */
export function sampleWorld(): Record<string, string | Uint8Array> {
  const fence = '```';
  return {
    'purana.yaml': `purana: 1
name: The Shattered Coast
language: en
modules: {}
viewers:
  players:
    - id: ana
      name: Ana
    - id: bo
      name: Bo
  groups:
    - id: party
      name: The Party
      members: [ana, bo]
ids:
  auto_assign: ask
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
  custom_css: assets/export.css
passthrough_keys: []
`,
    'templates/npc.yaml': `name: NPC
version: 2
folder: People
icon: user
portrait: portrait
name_from: [culture]
fields:
  - key: portrait
    kind: image
    label: Portrait
  - key: culture
    kind: entry
    label: Culture
    targets: [culture]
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
groups:
  - label: Basics
    fields: [status, age, born, culture]
body: |
  ## Appearance

  ## Personality
migrations:
  - from: 1
    to: 2
    rename: { faction: allies }
    convert: { allies: to_list }
`,
    'templates/culture.yaml': `name: Culture
version: 1
folder: Cultures
fields:
  - key: region
    kind: entry
    label: Region
`,
    'People/Maren Vos.md': `---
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
`,
    'Cultures/Saltmere Folk.md': `---
id: 01JC9X7B1VQ3H8E2D5K4M9TNPR
template: culture
template_version: 1
visibility: everyone
---

Salt-traders of the coast.
`,
    'Places/Saltmere.md': `---
id: 01JC9XA0000000000000000S7T
visibility: everyone
---

The harbourmaster greets everyone warmly.

%% purana:visible party %%
She is secretly paying the smugglers.

%% purana:visible dm %%
The smugglers are her brothers.
%% /purana:visible %%

%% /purana:visible %%

See [[Maren Vos]].
`,
    'generators/coastal-names.md': `---
fcg-generator: true
fcg-key: coastal-names
id: 01JC9XB2M4F6H8K0N2Q4S6V8XZ
---

${fence}pattern
{Given} {Family}
{Given} of {Place}
${fence}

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
`,
    'assets/maren-vos.webp': new Uint8Array([82, 73, 70, 70, 0, 1, 2, 3, 87, 69, 66, 80]),
  };
}
