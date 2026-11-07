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

export interface MemoryFileStoreOptions {
  /**
   * Emulates a case-insensitive, case-preserving file system (APFS, NTFS): one file per case-folded
   * path, and rename/remove/writeAtomic find an existing file by any case. stat and read stay
   * case-exact, as the FileStore contract requires.
   */
  caseInsensitive?: boolean;
}

export function memoryFileStore(
  files: Record<string, string | Uint8Array> = {},
  opts: MemoryFileStoreOptions = {},
): FileStore & {
  snapshot(): Record<string, string>;
  setMtime(path: string, ms: number): void;
} {
  const fold = opts.caseInsensitive ? (p: string) => p.toLowerCase() : (p: string) => p;
  // Keyed by the folded path; `path` keeps the stored (case-preserved) name.
  const store = new Map<string, { path: string; data: Uint8Array; mtimeMs: number }>();
  let clock = 0;
  // Replacing a file under another case gives it the new name (as an atomic rename onto it does).
  const put = (path: string, data: Uint8Array) => store.set(fold(path), { path, data, mtimeMs: ++clock });
  /** Case-exact lookup (stat, read, setMtime). */
  const exact = (path: string) => {
    const f = store.get(fold(path));
    return f && f.path === path ? f : undefined;
  };
  for (const [p, v] of Object.entries(files)) put(p, typeof v === 'string' ? encoder.encode(v) : v.slice());
  const info = (f: { path: string; data: Uint8Array; mtimeMs: number }): FileInfo => ({
    path: f.path,
    size: f.data.length,
    mtimeMs: f.mtimeMs,
  });
  return {
    async *list(dir) {
      const prefix = dir === '' ? '' : fold(dir.replace(/\/+$/, '') + '/');
      for (const [key, f] of [...store]) if (key.startsWith(prefix)) yield info(f);
    },
    read(path) {
      const f = exact(path);
      return f ? Promise.resolve(f.data.slice()) : Promise.reject(new FileNotFoundError(path));
    },
    writeAtomic(path, data) {
      put(path, data.slice());
      return Promise.resolve();
    },
    rename(from, to) {
      const f = store.get(fold(from));
      if (!f) return Promise.reject(new FileNotFoundError(from));
      store.delete(fold(from));
      put(to, f.data);
      return Promise.resolve();
    },
    remove(path) {
      if (!store.delete(fold(path))) return Promise.reject(new FileNotFoundError(path));
      return Promise.resolve();
    },
    mkdirp: () => Promise.resolve(),
    stat(path) {
      const f = exact(path);
      return Promise.resolve(f ? info(f) : null);
    },
    snapshot() {
      return Object.fromEntries([...store.values()].map((f) => [f.path, decoder.decode(f.data)]));
    },
    setMtime(path, ms) {
      const f = exact(path);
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

const SYLLABLES = ['ba', 'ke', 'li', 'mo', 'nu', 'ra', 'se', 'ti', 'vo', 'za', 'du', 'fe', 'ga', 'hi', 'jo', 'ku'];
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Unique pronounceable word for n: fixed-width base-16 syllables (at least three). */
function syllableWord(n: number, minDigits = 3): string {
  let out = '';
  let rest = n;
  let digits = 0;
  while (digits < minDigits || rest > 0) {
    out = SYLLABLES[rest % 16] + out;
    rest = Math.floor(rest / 16);
    digits++;
  }
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/**
 * Deterministic synthetic world for tests and benchmarks. Reuses the sample world's settings and templates;
 * names come from neutral invented syllables. About 5 wikilinks per entry (1% unresolved, 1% ambiguous via
 * duplicate titles), relations, aliases, tags, cycling visibility, 20% nested visibility blocks,
 * 0.5% invalid YAML and 0.5% missing ids.
 */
export function generateWorld(opts: { seed: number; entries: number; players?: number; groups?: number }): Record<string, string> {
  const rng = mulberry32(opts.seed);
  const int = (n: number) => Math.floor(rng() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)] as T;
  const sample = sampleWorld();

  let settings = sample['purana.yaml'] as string;
  let players = ['ana', 'bo'];
  let groups = ['party'];
  if (opts.players !== undefined || opts.groups !== undefined) {
    const np = Math.max(1, opts.players ?? 2);
    const ng = Math.max(0, opts.groups ?? 1);
    players = Array.from({ length: np }, (_, i) => `p${i + 1}`);
    groups = Array.from({ length: ng }, (_, i) => `g${i + 1}`);
    const viewers =
      'viewers:\n  players:\n' +
      players.map((p) => `    - id: ${p}\n      name: Player ${p}\n`).join('') +
      (ng > 0
        ? '  groups:\n' + groups.map((g) => `    - id: ${g}\n      name: Group ${g}\n      members: [${players.join(', ')}]\n`).join('')
        : '');
    settings = settings.replace(/viewers:\n[\s\S]*?(?=^ids:)/m, viewers);
  }
  const visibilities: string[] = ['dm', 'everyone', `[${players[0]}]`];
  if (groups[0]) visibilities.push(`[${groups[0]}]`);

  const n = opts.entries;
  const regions = Array.from({ length: Math.max(4, Math.ceil(n / 250)) }, (_, i) => syllableWord(i * 7 + 1, 2));
  const ulid = (i: number) => {
    let tail = '';
    let rest = i;
    for (let k = 0; k < 8; k++) {
      tail = CROCKFORD[rest % 32] + tail;
      rest = Math.floor(rest / 32);
    }
    let rnd = '';
    for (let k = 0; k < 8; k++) rnd += CROCKFORD[int(32)];
    return `01JC9X4ZQ6${tail}${rnd}`;
  };

  // Kinds: 0 npc, 1 culture, 2 plain place/lore. Titles are unique except the deliberate twins.
  const kind: number[] = [];
  const title: string[] = [];
  const dir: string[] = [];
  const ids: string[] = [];
  const cultures: number[] = [];
  const npcs: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rng();
    kind.push(r < 0.4 ? 0 : r < 0.5 ? 1 : 2);
    ids.push(ulid(i));
    title.push(`${syllableWord(int(4096), 2)} ${syllableWord(i)}`);
    const region = pick(regions);
    const k = kind[i];
    dir.push(k === 0 ? `People/${region}/${pick(['North', 'South'])}` : k === 1 ? `Cultures/${region}` : `Places/${region}/${pick(['Coast', 'Inland', 'Hills'])}`);
    if (k === 1) cultures.push(i);
    if (k === 0) npcs.push(i);
  }
  // 1% twins: same title as the previous entry, different folder, so links to it are ambiguous.
  const twins: number[] = [];
  for (let i = 1; i < n; i += 100) {
    title[i] = title[i - 1] as string;
    dir[i] = `Twins/${regions[i % regions.length]}/${i % 2 === 0 ? 'East' : 'West'}`;
    twins.push(i);
  }

  const files: Record<string, string> = { 'purana.yaml': settings };
  for (const p of ['templates/npc.yaml', 'templates/culture.yaml']) files[p] = sample[p] as string;

  for (let i = 0; i < n; i++) {
    const roll = rng();
    const invalid = roll < 0.005;
    const missingId = !invalid && roll < 0.01;
    const fm: string[] = [];
    if (invalid) fm.push('id: [');
    else if (!missingId) fm.push(`id: ${ids[i]}`);
    if (!invalid) {
      if (kind[i] === 0) {
        fm.push('template: npc', 'template_version: 2');
      } else if (kind[i] === 1) {
        fm.push('template: culture', 'template_version: 1');
      }
      fm.push(`visibility: ${visibilities[i % visibilities.length]}`);
      fm.push(`aliases: [Called ${syllableWord(i, 4)}]`);
      fm.push(`tags: [${pick(regions).toLowerCase()}, ${pick(['trade', 'war', 'faith', 'craft'])}]`);
      if (kind[i] === 0) {
        if (cultures.length > 0) fm.push(`culture: ${ids[pick(cultures)] as string}`);
        fm.push(`status: ${pick(['alive', 'dead', 'missing'])}`, `age: ${int(90)}`);
        const allies = [pick(npcs), pick(npcs)].filter((j) => j !== i);
        if (allies.length > 0) fm.push(`allies: [${[...new Set(allies)].map((j) => ids[j]).join(', ')}]`);
      }
    }

    const links: string[] = [];
    for (let k = 0; k < 5; k++) {
      const r = rng();
      if (r < 0.01) links.push(`[[Nowhere ${syllableWord(int(4096), 2)}]]`);
      else if (r < 0.02 && twins.length > 0) links.push(`[[${title[pick(twins)] as string}]]`);
      else links.push(`[[${title[int(n)] as string}]]`);
    }
    const body = [`# ${title[i] as string}`, '', `Notes on ${title[i] as string}. See ${links.slice(0, 3).join(', ')}.`, '', `Also ${links.slice(3).join(' and ')}.`];
    if (rng() < 0.2) {
      const inner = groups[0] ?? players[0];
      body.push('', `%% purana:visible ${inner} %%`, 'A secret known to few.', '', `%% purana:visible dm %%`, 'Known only to the narrator.', '%% /purana:visible %%', '', '%% /purana:visible %%');
    }
    files[`${dir[i]}/${title[i]}.md`] = `---\n${fm.join('\n')}\n---\n\n${body.join('\n')}\n`;
  }
  return files;
}
