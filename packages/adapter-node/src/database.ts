// SPDX-License-Identifier: AGPL-3.0-or-later
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { isAbsolute, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Database, DbConnection } from '@purana/core';

export class QueryTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Query exceeded ${timeoutMs}ms and was terminated`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'QueryTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

type AllOpts = { timeoutMs?: number; maxRows?: number };

// From dist/ this resolves query-worker.js; under Vitest (src/*.ts) it resolves query-worker.ts,
// which Node 24 runs directly via type stripping. Same relative name, extension follows ours.
const WORKER_URL = new URL(
  `./query-worker${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`,
  import.meta.url,
);

function limitRows<T>(stmt: ReturnType<DatabaseSync['prepare']>, params: unknown[], maxRows?: number): T[] {
  const rows: T[] = [];
  const limit = maxRows ?? Infinity;
  if (limit <= 0) return rows;
  for (const row of stmt.iterate(...(params as SQLInputValue[]))) {
    rows.push({ ...row } as T);
    if (rows.length >= limit) break;
  }
  return rows;
}

class ReadWriteConnection implements DbConnection {
  #db: DatabaseSync;
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    if (path !== ':memory:') this.#db.exec('PRAGMA journal_mode=WAL');
  }
  async exec(sql: string): Promise<void> {
    this.#db.exec(sql);
  }
  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const r = this.#db.prepare(sql).run(...(params as SQLInputValue[]));
    return { changes: Number(r.changes) };
  }
  async all<T>(sql: string, params: unknown[] = [], opts: AllOpts = {}): Promise<T[]> {
    return limitRows<T>(this.#db.prepare(sql), params, opts.maxRows);
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.#db.exec('BEGIN');
    try {
      const result = await fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (e) {
      this.#db.exec('ROLLBACK');
      throw e;
    }
  }
  async close(): Promise<void> {
    this.#db.close();
  }
}

type Reply = { id: number; rows?: unknown[]; error?: string };

class ReadOnlyConnection implements DbConnection {
  #path: string;
  #worker: Worker | null = null;
  #nextId = 0;
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(path: string) {
    this.#path = path;
    this.#worker = this.#spawn(); // fail fast if the file cannot be opened
  }

  #spawn(): Worker {
    const w = new Worker(WORKER_URL, { workerData: { path: this.#path } });
    w.on('error', () => {}); // surfaced per request via 'exit'/'message' handlers
    return w;
  }

  async exec(): Promise<void> {
    throw new Error('Cannot exec on a read-only connection');
  }
  async run(): Promise<{ changes: number }> {
    throw new Error('Cannot run write statements on a read-only connection');
  }
  all<T>(sql: string, params: unknown[] = [], opts: AllOpts = {}): Promise<T[]> {
    // One request in flight at a time, so a timeout kill cannot take down a neighbour.
    const job = this.#queue.then(() => this.#request<T>(sql, params, opts));
    this.#queue = job.catch(() => {});
    return job;
  }
  #request<T>(sql: string, params: unknown[], opts: AllOpts): Promise<T[]> {
    if (this.#closed) return Promise.reject(new Error('Connection is closed'));
    const worker = (this.#worker ??= this.#spawn());
    const id = this.#nextId++;
    return new Promise<T[]>((resolvePromise, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
      };
      const onMessage = (m: Reply) => {
        if (m.id !== id) return;
        cleanup();
        if (m.error !== undefined) reject(new Error(m.error));
        else resolvePromise(m.rows as T[]);
      };
      const onError = (e: Error) => {
        cleanup();
        this.#worker = null;
        reject(e);
      };
      const onExit = () => {
        cleanup();
        this.#worker = null;
        reject(new Error('Query worker exited unexpectedly'));
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      if (opts.timeoutMs !== undefined) {
        const timeoutMs = opts.timeoutMs;
        timer = setTimeout(() => {
          cleanup();
          this.#worker = null; // a fresh worker starts on the next call
          void worker.terminate();
          reject(new QueryTimeoutError(timeoutMs));
        }, timeoutMs);
      }
      worker.postMessage({ id, sql, params, maxRows: opts.maxRows });
    });
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn(); // read-only: nothing to commit or roll back
  }
  async close(): Promise<void> {
    this.#closed = true;
    const w = this.#worker;
    this.#worker = null;
    if (w) await w.terminate();
  }
}

export function createNodeDatabase(opts: { rootDir?: string } = {}): Database {
  const rootDir = opts.rootDir;
  return {
    async open(path, mode): Promise<DbConnection> {
      const resolved =
        path === ':memory:' || isAbsolute(path) || !rootDir ? path : resolve(rootDir, path);
      if (mode === 'readonly') {
        if (resolved === ':memory:') throw new Error('Cannot open :memory: read-only');
        return new ReadOnlyConnection(resolved);
      }
      return new ReadWriteConnection(resolved);
    },
  };
}
