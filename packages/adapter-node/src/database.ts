// SPDX-License-Identifier: AGPL-3.0-or-later
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { isAbsolute, resolve } from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
const WORKER_PATH = fileURLToPath(
  new URL(`./query-worker${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url),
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
  async runMany(sql: string, rows: unknown[][]): Promise<{ changes: number }> {
    if (rows.length === 0) return { changes: 0 };
    const stmt = this.#db.prepare(sql);
    // A savepoint (not BEGIN) so this nests inside an outer transaction and rolls back only its own rows.
    this.#db.exec('SAVEPOINT run_many');
    try {
      let changes = 0;
      for (const row of rows) changes += Number(stmt.run(...(row as SQLInputValue[])).changes);
      this.#db.exec('RELEASE run_many');
      return { changes };
    } catch (e) {
      // If the savepoint is already gone (e.g. RAISE(ROLLBACK) ended the transaction), the cleanup throws;
      // the caller must still see the original error.
      try {
        this.#db.exec('ROLLBACK TO run_many');
        this.#db.exec('RELEASE run_many');
      } catch {
        // ignore: the original error below is the one that matters
      }
      throw e;
    }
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

type Reply = { id?: number; ready?: true; rows?: unknown[]; error?: string };

/**
 * node:sqlite exposes no interrupt/progress-handler API and worker.terminate() cannot stop a native
 * sqlite3_step loop, so read-only queries run in a child process that is SIGKILLed on timeout.
 * ELECTRON_RUN_AS_NODE makes process.execPath behave as plain Node when the host is Electron.
 */
class ReadOnlyConnection implements DbConnection {
  #path: string;
  #child: ChildProcess | null = null;
  #ready: Promise<ChildProcess> | null = null;
  #nextId = 0;
  #queue: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(path: string) {
    this.#path = path;
  }

  /** Spawns the child and resolves once it has opened the file; rejects if it cannot. */
  #spawn(): Promise<ChildProcess> {
    const child = fork(WORKER_PATH, [this.#path], {
      execPath: process.execPath,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const ready = new Promise<ChildProcess>((resolvePromise, reject) => {
      const fail = (err: Error) => {
        child.off('message', onMessage);
        reject(err);
      };
      const onMessage = (m: Reply) => {
        if (m.ready) {
          child.off('message', onMessage);
          resolvePromise(child);
        } else if (m.error !== undefined) {
          child.off('message', onMessage);
          child.kill('SIGKILL');
          reject(new Error(m.error));
        }
      };
      child.on('message', onMessage);
      child.once('error', fail);
      child.once('exit', () => fail(new Error('Query process exited before opening the database')));
    });
    // A child that dies at any time (idle included) is forgotten so the next call respawns.
    const forget = () => {
      if (this.#child === child) {
        this.#child = null;
        this.#ready = null;
      }
    };
    child.once('exit', forget);
    child.on('error', () => {});
    this.#child = child;
    ready.catch(forget);
    return ready;
  }

  /** Test hook: pid of the live query process. */
  __pid(): number | undefined {
    return this.#child?.pid;
  }

  async init(): Promise<void> {
    this.#ready = this.#spawn();
    await this.#ready;
  }

  async exec(): Promise<void> {
    throw new Error('Cannot exec on a read-only connection');
  }
  async run(): Promise<{ changes: number }> {
    throw new Error('Cannot run write statements on a read-only connection');
  }
  async runMany(): Promise<{ changes: number }> {
    throw new Error('Cannot run write statements on a read-only connection');
  }
  all<T>(sql: string, params: unknown[] = [], opts: AllOpts = {}): Promise<T[]> {
    // One request in flight at a time, so a timeout kill cannot take down a neighbour.
    const job = this.#queue.then(() => this.#request<T>(sql, params, opts));
    this.#queue = job.catch(() => {});
    return job;
  }
  async #request<T>(sql: string, params: unknown[], opts: AllOpts): Promise<T[]> {
    if (this.#closed) throw new Error('Connection is closed');
    const child = await (this.#ready ??= this.#spawn());
    const id = this.#nextId++;
    return new Promise<T[]>((resolvePromise, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
      };
      const onMessage = (m: Reply) => {
        if (m.id !== id) return;
        cleanup();
        if (m.error !== undefined) reject(new Error(m.error));
        else resolvePromise(m.rows as T[]);
      };
      const onExit = () => {
        cleanup();
        reject(new Error('Query process exited unexpectedly'));
      };
      child.on('message', onMessage);
      child.on('exit', onExit);
      if (opts.timeoutMs !== undefined) {
        const timeoutMs = opts.timeoutMs;
        timer = setTimeout(() => {
          cleanup();
          if (this.#child === child) {
            this.#child = null;
            this.#ready = null; // next call respawns
          }
          child.kill('SIGKILL');
          reject(new QueryTimeoutError(timeoutMs));
        }, timeoutMs);
      }
      child.send({ id, sql, params, maxRows: opts.maxRows });
    });
  }
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn(); // read-only: nothing to commit or roll back
  }
  async close(): Promise<void> {
    this.#closed = true;
    const c = this.#child;
    this.#child = null;
    this.#ready = null;
    if (c && c.exitCode === null && c.signalCode === null) {
      const exited = new Promise((r) => c.once('exit', r));
      c.kill('SIGKILL');
      await exited;
    }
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
        const conn = new ReadOnlyConnection(resolved);
        await conn.init(); // rejects if the file cannot be opened
        return conn;
      }
      return new ReadWriteConnection(resolved);
    },
  };
}
