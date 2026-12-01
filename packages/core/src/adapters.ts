// SPDX-License-Identifier: AGPL-3.0-or-later
export type FileInfo = { path: string; size: number; mtimeMs: number };
export type FsEvent = { type: 'add' | 'change' | 'unlink'; path: string };
export type Disposable = { dispose(): void };

/** Thrown by FileStore.read (and friends) when a file does not exist. */
export class FileNotFoundError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`File not found: ${path}`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'FileNotFoundError';
    this.path = path;
  }
}

/**
 * Realm/package-safe guard: true for FileNotFoundError even when thrown by another
 * copy of this class (dual-package hazard), where `instanceof` alone would fail.
 */
export function isFileNotFoundError(e: unknown): e is FileNotFoundError {
  return e instanceof FileNotFoundError || (e instanceof Error && e.name === 'FileNotFoundError');
}

/**
 * World-relative POSIX paths. `stat` and `read` are case-exact even on case-insensitive file systems:
 * a path that differs only in case from an existing file is missing (null / FileNotFoundError).
 */
export interface FileStore {
  list(dir: string, opts: { recursive: true }): AsyncIterable<FileInfo>; // path, size, mtimeMs
  read(path: string): Promise<Uint8Array>; // rejects with FileNotFoundError when missing
  writeAtomic(path: string, data: Uint8Array): Promise<void>; // see §7.2
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdirp(path: string): Promise<void>;
  stat(path: string): Promise<FileInfo | null>;
}

export interface Watcher {
  /** `root` is '' for the world root. */
  watch(root: string, onEvent: (e: FsEvent) => void): Disposable; // add | change | unlink, with path
}

export interface Database {
  open(path: string | ':memory:', mode: 'readwrite' | 'readonly'): Promise<DbConnection>;
}
export interface DbConnection {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  /** Runs `sql` once per row of `rows`, atomically (all or nothing; nests inside `transaction`). Returns the summed changes. */
  runMany(sql: string, rows: unknown[][]): Promise<{ changes: number }>;
  all<T>(
    sql: string,
    params?: unknown[],
    opts?: { timeoutMs?: number; maxRows?: number },
  ): Promise<T[]>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface Platform {
  sha256(data: Uint8Array): Promise<string>;
  hmacSha256(key: Uint8Array, data: Uint8Array): Promise<string>;
  randomBytes(n: number): Uint8Array;
  now(): number;
}

export interface ImageCodec {
  // used by export only
  reencode(data: Uint8Array, type: 'png' | 'jpeg' | 'webp'): Promise<Uint8Array>; // drops all metadata
}
