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
